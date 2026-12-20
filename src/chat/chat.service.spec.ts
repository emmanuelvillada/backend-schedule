import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ChatService, hasUnread } from './chat.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../auth/types/auth-user.type';

const client: AuthUser = { id: 'c1', email: 'c@x.com', role: 'CLIENT' };
const owner: AuthUser = { id: 'o1', email: 'o@x.com', role: 'BUSINESS_OWNER' };
const employee: AuthUser = { id: 'e1', email: 'e@x.com', role: 'EMPLOYEE' };
const stranger: AuthUser = { id: 'x1', email: 'x@x.com', role: 'CLIENT' };

const future = new Date(Date.now() + 30 * 86400000);
const operational = {
  id: 'b1',
  isActive: true,
  approvalStatus: 'APPROVED',
  subscriptionEndsAt: future,
};

const conversationRow = {
  id: 'conv1',
  businessId: 'b1',
  clientId: 'c1',
  lastMessageAt: new Date('2026-12-01T10:00:00Z'),
  lastClientMessageAt: null,
  lastBusinessMessageAt: null,
  clientLastReadAt: null,
  businessLastReadAt: null,
};

function makePrisma() {
  const prisma = {
    business: { findUnique: jest.fn() },
    employee: { findUnique: jest.fn() },
    conversation: {
      upsert: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    message: { findMany: jest.fn(), create: jest.fn() },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    $queryRaw: jest.fn(),
  };
  return prisma;
}

describe('hasUnread', () => {
  const t1 = new Date('2026-12-01T10:00:00Z');
  const t2 = new Date('2026-12-01T11:00:00Z');
  const base = {
    lastClientMessageAt: null,
    lastBusinessMessageAt: null,
    clientLastReadAt: null,
    businessLastReadAt: null,
  };

  it('sin mensajes entrantes no hay pendientes', () => {
    expect(hasUnread(base, 'CLIENT')).toBe(false);
  });

  it('mensaje del negocio nunca leído por el cliente', () => {
    expect(hasUnread({ ...base, lastBusinessMessageAt: t1 }, 'CLIENT')).toBe(
      true,
    );
  });

  it('leído después del último mensaje', () => {
    expect(
      hasUnread(
        { ...base, lastClientMessageAt: t1, businessLastReadAt: t2 },
        'BUSINESS',
      ),
    ).toBe(false);
  });

  it('mensaje nuevo tras la última lectura', () => {
    expect(
      hasUnread(
        { ...base, lastClientMessageAt: t2, businessLastReadAt: t1 },
        'BUSINESS',
      ),
    ).toBe(true);
  });
});

describe('ChatService', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let service: ChatService;

  beforeEach(() => {
    prisma = makePrisma();
    service = new ChatService(prisma as unknown as PrismaService);
  });

  describe('openConversation', () => {
    it('crea o retoma el hilo del cliente con un negocio operativo', async () => {
      prisma.business.findUnique.mockResolvedValue(operational);
      prisma.conversation.upsert.mockResolvedValue({
        ...conversationRow,
        business: { id: 'b1', name: 'Barbería', images: [] },
        client: { id: 'c1', name: 'Ana', avatarUrl: null },
        messages: [],
      });

      const result = await service.openConversation('b1', client);

      const upsertArg = prisma.conversation.upsert.mock.calls[0][0] as {
        where: unknown;
      };
      expect(upsertArg.where).toEqual({
        businessId_clientId: { businessId: 'b1', clientId: 'c1' },
      });
      expect(result).toMatchObject({
        id: 'conv1',
        side: 'CLIENT',
        lastMessage: null,
        hasUnread: false,
      });
    });

    it('rechaza negocios no operativos', async () => {
      prisma.business.findUnique.mockResolvedValue({
        ...operational,
        approvalStatus: 'PENDING',
      });
      await expect(service.openConversation('b1', client)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('el dueño no puede escribirle a su propio negocio', async () => {
      prisma.business.findUnique
        .mockResolvedValueOnce(operational) // negocio destino
        .mockResolvedValueOnce({ id: 'b1' }); // negocio del dueño
      await expect(service.openConversation('b1', owner)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('listConversations', () => {
    it('el negocio solo ve hilos donde el cliente ya escribió', async () => {
      prisma.employee.findUnique.mockResolvedValue({ businessId: 'b1' });
      prisma.conversation.findMany.mockResolvedValue([]);

      await service.listConversations(employee);

      const arg = prisma.conversation.findMany.mock.calls[0][0] as {
        where: unknown;
      };
      expect(arg.where).toEqual({
        businessId: 'b1',
        lastClientMessageAt: { not: null },
      });
    });

    it('as=client lista los hilos propios aunque sea trabajador', async () => {
      prisma.employee.findUnique.mockResolvedValue({ businessId: 'b1' });
      prisma.conversation.findMany.mockResolvedValue([]);

      await service.listConversations(employee, 'client');

      const arg = prisma.conversation.findMany.mock.calls[0][0] as {
        where: unknown;
      };
      expect(arg.where).toEqual({ clientId: 'e1' });
    });

    it('un cliente que pide as=business recibe lista vacía', async () => {
      await expect(
        service.listConversations(client, 'business'),
      ).resolves.toEqual([]);
      expect(prisma.conversation.findMany).not.toHaveBeenCalled();
    });
  });

  describe('permisos', () => {
    it('un tercero no puede leer el hilo', async () => {
      prisma.conversation.findUnique.mockResolvedValue(conversationRow);
      await expect(service.getMessages('conv1', stranger, {})).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('un trabajador de otro negocio no puede leer el hilo', async () => {
      prisma.conversation.findUnique.mockResolvedValue(conversationRow);
      prisma.employee.findUnique.mockResolvedValue({ businessId: 'b2' });
      await expect(service.getMessages('conv1', employee, {})).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('hilo inexistente', async () => {
      prisma.conversation.findUnique.mockResolvedValue(null);
      await expect(service.markRead('nope', client)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('getMessages', () => {
    it('con after trae solo los nuevos en orden ascendente', async () => {
      prisma.conversation.findUnique.mockResolvedValue({
        ...conversationRow,
        businessLastReadAt: new Date('2026-12-01T09:00:00Z'),
      });
      prisma.message.findMany.mockResolvedValue([
        {
          id: 'm2',
          side: 'BUSINESS',
          body: 'Hola',
          createdAt: new Date('2026-12-01T10:00:00Z'),
          sender: { name: 'Pedro' },
        },
      ]);

      const result = await service.getMessages('conv1', client, {
        after: '2026-12-01T09:30:00Z',
      });

      const arg = prisma.message.findMany.mock.calls[0][0] as {
        where: unknown;
        orderBy: unknown;
      };
      expect(arg.where).toEqual({
        conversationId: 'conv1',
        createdAt: { gt: new Date('2026-12-01T09:30:00Z') },
      });
      expect(arg.orderBy).toEqual({ createdAt: 'asc' });
      expect(result.side).toBe('CLIENT');
      expect(result.otherLastReadAt).toEqual(new Date('2026-12-01T09:00:00Z'));
      expect(result.messages[0]).toMatchObject({
        id: 'm2',
        senderName: 'Pedro',
      });
    });

    it('sin after devuelve los últimos en orden cronológico', async () => {
      prisma.conversation.findUnique.mockResolvedValue(conversationRow);
      prisma.message.findMany.mockResolvedValue([
        {
          id: 'm2',
          side: 'CLIENT',
          body: 'b',
          createdAt: new Date(2),
          sender: null,
        },
        {
          id: 'm1',
          side: 'CLIENT',
          body: 'a',
          createdAt: new Date(1),
          sender: null,
        },
      ]);

      const result = await service.getMessages('conv1', client, {});

      expect(result.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
      expect(result.messages[0].senderName).toBeNull();
    });
  });

  describe('sendMessage', () => {
    it('el trabajador escribe del lado del negocio y marca leído', async () => {
      prisma.conversation.findUnique.mockResolvedValue(conversationRow);
      prisma.employee.findUnique.mockResolvedValue({ businessId: 'b1' });
      prisma.message.create.mockImplementation(
        (args: { data: { body: string; side: string; createdAt: Date } }) =>
          Promise.resolve({
            id: 'm1',
            side: args.data.side,
            body: args.data.body,
            createdAt: args.data.createdAt,
            sender: { name: 'Pedro' },
          }),
      );
      prisma.conversation.update.mockResolvedValue({});

      const result = await service.sendMessage('conv1', employee, '  Hola  ');

      expect(result).toMatchObject({
        side: 'BUSINESS',
        body: 'Hola',
        senderName: 'Pedro',
      });
      const updateArg = prisma.conversation.update.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(updateArg.data).toHaveProperty('lastBusinessMessageAt');
      expect(updateArg.data).toHaveProperty('businessLastReadAt');
      expect(updateArg.data).not.toHaveProperty('lastClientMessageAt');
    });

    it('rechaza mensajes vacíos', async () => {
      prisma.conversation.findUnique.mockResolvedValue(conversationRow);
      await expect(service.sendMessage('conv1', client, '   ')).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.message.create).not.toHaveBeenCalled();
    });
  });

  describe('unreadSummary', () => {
    it('cuenta como cliente y como negocio', async () => {
      prisma.business.findUnique.mockResolvedValue({ id: 'b1' });
      prisma.$queryRaw
        .mockResolvedValueOnce([{ count: BigInt(1) }])
        .mockResolvedValueOnce([{ count: BigInt(3) }]);

      await expect(service.unreadSummary(owner)).resolves.toEqual({
        asClient: 1,
        asBusiness: 3,
      });
    });

    it('un cliente no consulta el lado negocio', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([{ count: BigInt(0) }]);
      await expect(service.unreadSummary(client)).resolves.toEqual({
        asClient: 0,
        asBusiness: 0,
      });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });
  });
});
