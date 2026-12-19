import { ChatNotifierService, describeSenders } from './chat-notifier.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

const now = new Date('2026-12-10T15:00:00Z');
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

const ownerUser = {
  id: 'o1',
  name: 'Dueño',
  email: 'o@x.com',
  phone: '573001112233',
  whatsappOptIn: true,
};

function conv(overrides: Record<string, unknown>) {
  return {
    id: 'conv1',
    businessId: 'b1',
    clientId: 'c1',
    lastClientMessageAt: minutesAgo(10),
    lastBusinessMessageAt: null,
    clientLastReadAt: null,
    businessLastReadAt: null,
    clientNotifiedAt: null,
    businessNotifiedAt: null,
    business: { id: 'b1', name: 'Barbería', owner: ownerUser },
    client: {
      id: 'c1',
      name: 'Ana',
      email: 'a@x.com',
      phone: null,
      whatsappOptIn: false,
    },
    ...overrides,
  };
}

describe('describeSenders', () => {
  it('formatea uno, dos y varios remitentes', () => {
    expect(describeSenders(['Ana'])).toBe('Ana');
    expect(describeSenders(['Ana', 'Pedro'])).toBe('Ana y Pedro');
    expect(describeSenders(['Ana', 'Pedro', 'Luis', 'Ana'])).toBe(
      'Ana y 2 más',
    );
  });
});

describe('ChatNotifierService', () => {
  let prisma: {
    conversation: { findMany: jest.Mock; updateMany: jest.Mock };
  };
  let notifications: { notifyUnreadMessages: jest.Mock };
  let service: ChatNotifierService;

  beforeEach(() => {
    prisma = {
      conversation: {
        findMany: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    notifications = { notifyUnreadMessages: jest.fn() };
    service = new ChatNotifierService(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
    );
  });

  it('agrupa los hilos pendientes de un negocio en un solo aviso al dueño', async () => {
    prisma.conversation.findMany.mockResolvedValue([
      conv({ id: 'conv1' }),
      conv({
        id: 'conv2',
        client: { ...conv({}).client, id: 'c2', name: 'Luis' },
      }),
    ]);

    const sent = await service.notifySide('BUSINESS', now);

    expect(sent).toBe(1);
    expect(prisma.conversation.updateMany).toHaveBeenCalledTimes(2);
    expect(notifications.notifyUnreadMessages).toHaveBeenCalledWith(
      {
        name: 'Dueño',
        email: 'o@x.com',
        phone: '573001112233',
        whatsappOptIn: true,
      },
      'Ana y Luis',
    );
  });

  it('no repite el aviso si no ha leído desde el último', async () => {
    prisma.conversation.findMany.mockResolvedValue([
      conv({ businessNotifiedAt: minutesAgo(5) }),
    ]);

    await expect(service.notifySide('BUSINESS', now)).resolves.toBe(0);
    expect(notifications.notifyUnreadMessages).not.toHaveBeenCalled();
  });

  it('vuelve a avisar si leyó y luego llegaron mensajes nuevos', async () => {
    prisma.conversation.findMany.mockResolvedValue([
      conv({
        businessNotifiedAt: minutesAgo(60),
        businessLastReadAt: minutesAgo(30),
        lastClientMessageAt: minutesAgo(10),
      }),
    ]);

    await expect(service.notifySide('BUSINESS', now)).resolves.toBe(1);
  });

  it('no avisa si ya lo leyó', async () => {
    prisma.conversation.findMany.mockResolvedValue([
      conv({ businessLastReadAt: minutesAgo(5) }),
    ]);

    await expect(service.notifySide('BUSINESS', now)).resolves.toBe(0);
  });

  it('no avisa si otra instancia ya reclamó el hilo', async () => {
    prisma.conversation.findMany.mockResolvedValue([conv({})]);
    prisma.conversation.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.notifySide('BUSINESS', now)).resolves.toBe(0);
    expect(notifications.notifyUnreadMessages).not.toHaveBeenCalled();
  });

  it('avisa al cliente con el nombre del negocio', async () => {
    prisma.conversation.findMany.mockResolvedValue([
      conv({
        lastClientMessageAt: null,
        lastBusinessMessageAt: minutesAgo(10),
      }),
    ]);

    await service.notifySide('CLIENT', now);

    expect(notifications.notifyUnreadMessages).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'a@x.com' }),
      'Barbería',
    );
    const claim = prisma.conversation.updateMany.mock.calls[0][0] as {
      where: unknown;
      data: unknown;
    };
    expect(claim.where).toEqual({ id: 'conv1', clientNotifiedAt: null });
    expect(claim.data).toEqual({ clientNotifiedAt: now });
  });
});
