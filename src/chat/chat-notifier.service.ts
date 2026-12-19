import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { MessageSide } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  NotificationRecipient,
  NotificationsService,
} from 'src/notifications/notifications.service';

// Se espera un poco antes de avisar: si la otra persona tiene el chat
// abierto, lo lee en segundos y no hace falta escribirle por correo.
const GRACE_MS = 3 * 60_000;
// No se avisa de mensajes muy viejos (ej. tras un despliegue largo).
const LOOKBACK_MS = 3 * 24 * 60 * 60_000;
const BATCH_LIMIT = 500;

interface Pending {
  conversationId: string;
  previousNotifiedAt: Date | null;
  recipientKey: string;
  recipient: NotificationRecipient;
  from: string;
}

/**
 * Avisa por correo (y WhatsApp si aplica) de mensajes de chat sin leer.
 * Un aviso por "racha": tras avisar, no se repite hasta que el destinatario
 * lea y vuelva a tener mensajes nuevos. Se agrupa por destinatario: un
 * negocio con 3 chats pendientes recibe un solo correo.
 */
@Injectable()
export class ChatNotifierService {
  private readonly logger = new Logger(ChatNotifierService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES, { name: 'chat-unread-notifications' })
  async run() {
    if (this.running) return;
    this.running = true;
    try {
      await this.notifySide('BUSINESS');
      await this.notifySide('CLIENT');
    } catch (err) {
      this.logger.error('Error avisando mensajes sin leer', err);
    } finally {
      this.running = false;
    }
  }

  /** Avisa a `side` (el destinatario) de los mensajes del otro lado. */
  async notifySide(side: MessageSide, now: Date = new Date()) {
    const window = {
      lt: new Date(now.getTime() - GRACE_MS),
      gt: new Date(now.getTime() - LOOKBACK_MS),
    };
    const ownerSelect = {
      id: true,
      name: true,
      email: true,
      phone: true,
      whatsappOptIn: true,
    };

    const candidates = await this.prisma.conversation.findMany({
      where:
        side === 'BUSINESS'
          ? { lastClientMessageAt: window }
          : { lastBusinessMessageAt: window },
      include: {
        business: {
          select: { id: true, name: true, owner: { select: ownerSelect } },
        },
        client: { select: ownerSelect },
      },
      take: BATCH_LIMIT,
    });

    const pending: Pending[] = [];
    for (const c of candidates) {
      const incoming =
        side === 'BUSINESS' ? c.lastClientMessageAt : c.lastBusinessMessageAt;
      const readAt =
        side === 'BUSINESS' ? c.businessLastReadAt : c.clientLastReadAt;
      const notifiedAt =
        side === 'BUSINESS' ? c.businessNotifiedAt : c.clientNotifiedAt;

      const unread = !!incoming && (!readAt || readAt < incoming);
      // Ya se avisó en esta racha (no ha leído desde entonces).
      const alreadyNotified = !!notifiedAt && (!readAt || notifiedAt > readAt);
      if (!unread || alreadyNotified) continue;

      const person = side === 'BUSINESS' ? c.business.owner : c.client;
      pending.push({
        conversationId: c.id,
        previousNotifiedAt: notifiedAt,
        recipientKey: person.id,
        recipient: {
          name: person.name,
          email: person.email,
          phone: person.phone,
          whatsappOptIn: person.whatsappOptIn,
        },
        from: side === 'BUSINESS' ? c.client.name : c.business.name,
      });
    }

    // Un aviso por destinatario, con todos sus remitentes.
    const byRecipient = new Map<string, Pending[]>();
    for (const p of pending) {
      byRecipient.set(p.recipientKey, [
        ...(byRecipient.get(p.recipientKey) ?? []),
        p,
      ]);
    }

    let sent = 0;
    for (const group of byRecipient.values()) {
      // "Reclamo" atómico por hilo: si hay varias instancias, solo una avisa.
      const claimed: Pending[] = [];
      for (const p of group) {
        const { count } = await this.prisma.conversation.updateMany({
          where: {
            id: p.conversationId,
            ...(side === 'BUSINESS'
              ? { businessNotifiedAt: p.previousNotifiedAt }
              : { clientNotifiedAt: p.previousNotifiedAt }),
          },
          data:
            side === 'BUSINESS'
              ? { businessNotifiedAt: now }
              : { clientNotifiedAt: now },
        });
        if (count > 0) claimed.push(p);
      }
      if (claimed.length === 0) continue;

      await this.notifications.notifyUnreadMessages(
        claimed[0].recipient,
        describeSenders(claimed.map((p) => p.from)),
      );
      sent++;
    }

    if (sent > 0) {
      this.logger.log(`Avisos de mensajes sin leer enviados: ${sent}`);
    }
    return sent;
  }
}

/** ["Ana"] → "Ana"; ["Ana","Pedro"] → "Ana y Pedro"; 4 → "Ana y 3 más". */
export function describeSenders(names: string[]): string {
  const unique = [...new Set(names)];
  if (unique.length === 1) return unique[0];
  if (unique.length === 2) return `${unique[0]} y ${unique[1]}`;
  return `${unique[0]} y ${unique.length - 1} más`;
}
