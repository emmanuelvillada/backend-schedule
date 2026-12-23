import {
  BillingRemindersService,
  reminderStage,
} from './billing-reminders.service';
import { BillingService } from './billing.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

const DAY = 24 * 60 * 60_000;
const now = new Date('2026-12-19T14:00:00Z');
const at = (days: number) => new Date(now.getTime() + days * DAY);

describe('reminderStage', () => {
  it.each([
    [10, null],
    [6, 7],
    [3, 3],
    [2, 3],
    [0.5, 1],
    [-1, 0],
    [-2.9, 0],
    [-3.5, -1],
  ])('vence en %p días → etapa %p', (days, stage) => {
    expect(reminderStage(at(days), now, 3)).toBe(stage);
  });

  it('sin gracia pasa directo a "ya no visible"', () => {
    expect(reminderStage(at(-0.1), now, 0)).toBe(-1);
  });
});

describe('BillingRemindersService', () => {
  const owner = {
    name: 'Dueño',
    email: 'o@x.com',
    phone: null,
    whatsappOptIn: false,
    isActive: true,
  };
  const settings = {
    monthlyPrice: 50000,
    paymentInstructions: 'Nequi 300',
    contactWhatsapp: '573001112233',
    graceDays: 3,
  };

  let prisma: {
    business: { findMany: jest.Mock; updateMany: jest.Mock };
  };
  let notifications: {
    notifySubscriptionReminder: jest.Mock;
    notifyAdminsBillingDigest: jest.Mock;
  };
  let service: BillingRemindersService;

  const business = (endsInDays: number, stage: number | null, extra = {}) => ({
    id: `b${endsInDays}`,
    name: `Negocio ${endsInDays}`,
    subscriptionEndsAt: at(endsInDays),
    subscriptionReminderStage: stage,
    owner,
    ...extra,
  });

  beforeEach(() => {
    delete process.env.BUSINESS_GRACE_DAYS;
    prisma = {
      business: {
        findMany: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    notifications = {
      notifySubscriptionReminder: jest.fn(),
      notifyAdminsBillingDigest: jest.fn(),
    };
    const billing = {
      settings: () => settings,
      activeAdmins: jest
        .fn()
        .mockResolvedValue([{ name: 'Admin', email: 'a@x.com' }]),
    };
    service = new BillingRemindersService(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
      billing as unknown as BillingService,
    );
  });

  it('avisa al dueño la etapa que corresponde y manda resumen al admin', async () => {
    prisma.business.findMany.mockResolvedValue([business(5, null)]);

    await expect(service.sendReminders(now)).resolves.toBe(1);

    expect(prisma.business.updateMany).toHaveBeenCalledWith({
      where: { id: 'b5', subscriptionReminderStage: null },
      data: { subscriptionReminderStage: 7 },
    });
    expect(notifications.notifySubscriptionReminder).toHaveBeenCalledWith(
      owner,
      expect.objectContaining({
        businessName: 'Negocio 5',
        stage: 7,
        monthlyPrice: 50000,
        contactWhatsapp: '573001112233',
      }),
    );
    expect(notifications.notifyAdminsBillingDigest).toHaveBeenCalledWith(
      [{ name: 'Admin', email: 'a@x.com' }],
      [{ businessName: 'Negocio 5', stage: 7, endsAt: at(5) }],
    );
  });

  it('no repite una etapa ya avisada', async () => {
    prisma.business.findMany.mockResolvedValue([business(5, 7)]);

    await expect(service.sendReminders(now)).resolves.toBe(0);
    expect(notifications.notifySubscriptionReminder).not.toHaveBeenCalled();
    expect(notifications.notifyAdminsBillingDigest).not.toHaveBeenCalled();
  });

  it('avanza a la siguiente etapa', async () => {
    prisma.business.findMany.mockResolvedValue([business(-1, 1)]);

    await service.sendReminders(now);
    expect(notifications.notifySubscriptionReminder).toHaveBeenCalledWith(
      owner,
      expect.objectContaining({ stage: 0, graceEndsAt: at(2) }),
    );
  });

  it('si otra instancia ya avisó, no duplica', async () => {
    prisma.business.findMany.mockResolvedValue([business(2, null)]);
    prisma.business.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.sendReminders(now)).resolves.toBe(0);
    expect(notifications.notifySubscriptionReminder).not.toHaveBeenCalled();
  });

  it('no le escribe a un dueño suspendido, pero sí lo incluye en el resumen', async () => {
    prisma.business.findMany.mockResolvedValue([
      business(2, null, { owner: { ...owner, isActive: false } }),
    ]);

    await expect(service.sendReminders(now)).resolves.toBe(1);
    expect(notifications.notifySubscriptionReminder).not.toHaveBeenCalled();
    expect(notifications.notifyAdminsBillingDigest).toHaveBeenCalled();
  });
});
