import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MessageSide, Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { AuthUser } from 'src/auth/types/auth-user.type';
import { isBusinessOperational } from 'src/business/business-visibility';
import { GetMessagesQueryDto, MESSAGE_MAX_LENGTH } from './dto/chat.dto';

const LIST_LIMIT = 100;

const CONVERSATION_INCLUDE = {
  business: {
    select: {
      id: true,
      name: true,
      images: {
        select: { url: true },
        orderBy: { position: 'asc' as const },
        take: 1,
      },
    },
  },
  client: { select: { id: true, name: true, avatarUrl: true } },
  messages: {
    select: { body: true, side: true, createdAt: true },
    orderBy: { createdAt: 'desc' as const },
    take: 1,
  },
} satisfies Prisma.ConversationInclude;

type ConversationWithInclude = Prisma.ConversationGetPayload<{
  include: typeof CONVERSATION_INCLUDE;
}>;

/** ¿Hay mensajes del otro lado posteriores a la última lectura de `side`? */
export function hasUnread(
  conversation: {
    lastClientMessageAt: Date | null;
    lastBusinessMessageAt: Date | null;
    clientLastReadAt: Date | null;
    businessLastReadAt: Date | null;
  },
  side: MessageSide,
): boolean {
  const incoming =
    side === 'CLIENT'
      ? conversation.lastBusinessMessageAt
      : conversation.lastClientMessageAt;
  const readAt =
    side === 'CLIENT'
      ? conversation.clientLastReadAt
      : conversation.businessLastReadAt;
  return !!incoming && (!readAt || readAt < incoming);
}

/**
 * Chat cliente ↔ negocio. Un hilo por (negocio, cliente); del lado del
 * negocio escriben el dueño y sus trabajadores. El frontend consulta cada
 * pocos segundos (`after`) en vez de usar WebSockets.
 */
@Injectable()
export class ChatService {
  constructor(private readonly prisma: PrismaService) {}

  // El cliente abre (o retoma) su chat con un negocio desde su página.
  async openConversation(businessId: string, user: AuthUser) {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
    });
    if (!business || !isBusinessOperational(business)) {
      throw new NotFoundException('Negocio no encontrado');
    }
    if ((await this.staffBusinessId(user)) === businessId) {
      throw new BadRequestException('No puedes escribirle a tu propio negocio');
    }

    const conversation = await this.prisma.conversation.upsert({
      where: { businessId_clientId: { businessId, clientId: user.id } },
      create: { businessId, clientId: user.id },
      update: {},
      include: CONVERSATION_INCLUDE,
    });
    return this.toSummary(conversation, 'CLIENT');
  }

  async listConversations(user: AuthUser, as?: 'client' | 'business') {
    const staffBusinessId = await this.staffBusinessId(user);
    const side: MessageSide =
      as === 'client' || (!as && !staffBusinessId) ? 'CLIENT' : 'BUSINESS';

    if (side === 'BUSINESS' && !staffBusinessId) return [];

    const conversations = await this.prisma.conversation.findMany({
      where:
        side === 'CLIENT'
          ? { clientId: user.id }
          : // El negocio solo ve hilos donde el cliente ya escribió algo
            // (abrir el chat sin escribir no le genera ruido).
            {
              businessId: staffBusinessId as string,
              lastClientMessageAt: { not: null },
            },
      include: CONVERSATION_INCLUDE,
      orderBy: { lastMessageAt: 'desc' },
      take: LIST_LIMIT,
    });
    return conversations.map((c) => this.toSummary(c, side));
  }

  async getMessages(
    conversationId: string,
    user: AuthUser,
    query: GetMessagesQueryDto,
  ) {
    const { conversation, side } = await this.access(conversationId, user);
    const limit = query.limit ?? 50;

    const select = {
      id: true,
      side: true,
      body: true,
      createdAt: true,
      sender: { select: { name: true } },
    } satisfies Prisma.MessageSelect;

    const messages = query.after
      ? await this.prisma.message.findMany({
          where: { conversationId, createdAt: { gt: new Date(query.after) } },
          select,
          orderBy: { createdAt: 'asc' },
          take: limit,
        })
      : (
          await this.prisma.message.findMany({
            where: {
              conversationId,
              ...(query.before && {
                createdAt: { lt: new Date(query.before) },
              }),
            },
            select,
            orderBy: { createdAt: 'desc' },
            take: limit,
          })
        ).reverse();

    return {
      side,
      // Hasta cuándo leyó el otro lado: el frontend marca "Visto".
      otherLastReadAt:
        side === 'CLIENT'
          ? conversation.businessLastReadAt
          : conversation.clientLastReadAt,
      messages: messages.map((m) => ({
        id: m.id,
        side: m.side,
        body: m.body,
        createdAt: m.createdAt,
        senderName: m.sender?.name ?? null,
      })),
    };
  }

  async sendMessage(conversationId: string, user: AuthUser, rawBody: string) {
    const { side } = await this.access(conversationId, user);
    const body = rawBody.trim();
    if (!body) throw new BadRequestException('El mensaje está vacío');
    if (body.length > MESSAGE_MAX_LENGTH) {
      throw new BadRequestException(
        `El mensaje puede tener máximo ${MESSAGE_MAX_LENGTH} caracteres`,
      );
    }

    const now = new Date();
    const [message] = await this.prisma.$transaction([
      this.prisma.message.create({
        data: { conversationId, senderId: user.id, side, body, createdAt: now },
        select: {
          id: true,
          side: true,
          body: true,
          createdAt: true,
          sender: { select: { name: true } },
        },
      }),
      this.prisma.conversation.update({
        where: { id: conversationId },
        data: {
          lastMessageAt: now,
          // Quien escribe ya leyó todo lo anterior.
          ...(side === 'CLIENT'
            ? { lastClientMessageAt: now, clientLastReadAt: now }
            : { lastBusinessMessageAt: now, businessLastReadAt: now }),
        },
      }),
    ]);

    return {
      id: message.id,
      side: message.side,
      body: message.body,
      createdAt: message.createdAt,
      senderName: message.sender?.name ?? null,
    };
  }

  async markRead(conversationId: string, user: AuthUser) {
    const { side } = await this.access(conversationId, user);
    const now = new Date();
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data:
        side === 'CLIENT'
          ? { clientLastReadAt: now }
          : { businessLastReadAt: now },
    });
    return { readAt: now };
  }

  // Para el contador del menú: cuántos hilos tienen mensajes sin leer.
  async unreadSummary(user: AuthUser) {
    const staffBusinessId = await this.staffBusinessId(user);

    const [asClient] = await this.prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*)::bigint AS count FROM "Conversation"
      WHERE "clientId" = ${user.id}
        AND "lastBusinessMessageAt" IS NOT NULL
        AND ("clientLastReadAt" IS NULL OR "clientLastReadAt" < "lastBusinessMessageAt")`;

    let asBusiness = 0;
    if (staffBusinessId) {
      const [row] = await this.prisma.$queryRaw<{ count: bigint }[]>`
        SELECT COUNT(*)::bigint AS count FROM "Conversation"
        WHERE "businessId" = ${staffBusinessId}
          AND "lastClientMessageAt" IS NOT NULL
          AND ("businessLastReadAt" IS NULL OR "businessLastReadAt" < "lastClientMessageAt")`;
      asBusiness = Number(row?.count ?? 0);
    }

    return { asClient: Number(asClient?.count ?? 0), asBusiness };
  }

  // ─── Permisos ──────────────────────────────────────────────────────

  /** Negocio del que el usuario es dueño o trabajador (o null). */
  private async staffBusinessId(user: AuthUser): Promise<string | null> {
    if (user.role === 'BUSINESS_OWNER') {
      const business = await this.prisma.business.findUnique({
        where: { ownerId: user.id },
        select: { id: true },
      });
      return business?.id ?? null;
    }
    if (user.role === 'EMPLOYEE') {
      const employee = await this.prisma.employee.findUnique({
        where: { userId: user.id },
        select: { businessId: true },
      });
      return employee?.businessId ?? null;
    }
    return null;
  }

  /** El cliente del hilo, o el dueño/trabajadores del negocio. */
  private async access(conversationId: string, user: AuthUser) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
    });
    if (!conversation)
      throw new NotFoundException('Conversación no encontrada');

    if (conversation.clientId === user.id) {
      return { conversation, side: 'CLIENT' as const };
    }
    if ((await this.staffBusinessId(user)) === conversation.businessId) {
      return { conversation, side: 'BUSINESS' as const };
    }
    throw new ForbiddenException('No tienes acceso a esta conversación');
  }

  private toSummary(c: ConversationWithInclude, side: MessageSide) {
    const last = c.messages[0];
    return {
      id: c.id,
      side,
      business: {
        id: c.business.id,
        name: c.business.name,
        imageUrl: c.business.images[0]?.url ?? null,
      },
      client: c.client,
      lastMessage: last
        ? { body: last.body, side: last.side, createdAt: last.createdAt }
        : null,
      lastMessageAt: c.lastMessageAt,
      hasUnread: hasUnread(c, side),
    };
  }
}
