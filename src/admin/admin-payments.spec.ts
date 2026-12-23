import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdminService } from './admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { BillingService } from '../billing/billing.service';
import { AuthUser } from '../auth/types/auth-user.type';

const NOW = new Date('2026-12-19T15:00:00Z');
const DAY = 24 * 60 * 60_000;
const admin: AuthUser = { id: 'a1', email: 'a@x.com', role: 'ADMIN' };

describe('AdminService (pagos manuales)', () => {
  let tx: {
    business: { findUnique: jest.Mock; update: jest.Mock };
    subscriptionPayment: {
      create: jest.Mock;
      findUnique: jest.Mock;
      delete: jest.Mock;
    };
  };
  let prisma: Record<string, unknown> & {
    subscriptionPayment: { findMany: jest.Mock };
    business: { findUnique: jest.Mock; update: jest.Mock };
  };
  let service: AdminService;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    tx = {
      business: {
        findUnique: jest.fn(),
        update: jest.fn(({ data }: { data: object }) =>
          Promise.resolve({
            id: 'b1',
            isActive: true,
            approvalStatus: 'APPROVED',
            ...data,
          }),
        ),
      },
      subscriptionPayment: {
        create: jest.fn(({ data }: { data: object }) =>
          Promise.resolve({ id: 'p1', ...data }),
        ),
        findUnique: jest.fn(),
        delete: jest.fn(),
      },
    };
    prisma = {
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
      subscriptionPayment: { findMany: jest.fn() },
      business: { findUnique: jest.fn(), update: jest.fn() },
    };
    service = new AdminService(
      prisma as unknown as PrismaService,
      { get: () => undefined } as unknown as ConfigService,
      {} as BillingService,
    );
  });

  afterEach(() => jest.useRealTimers());

  type CreateArg = { data: { periodStart: Date; periodEnd: Date } };

  describe('recordPayment', () => {
    it('suma los días desde el vencimiento si aún está vigente', async () => {
      const endsAt = new Date(NOW.getTime() + 5 * DAY);
      tx.business.findUnique.mockResolvedValue({
        id: 'b1',
        approvalStatus: 'APPROVED',
        subscriptionEndsAt: endsAt,
      });

      const result = await service.recordPayment(
        'b1',
        { amount: 50000, method: 'NEQUI', days: 30, reference: 'M123' },
        admin,
      );

      const { data } = tx.subscriptionPayment.create.mock
        .calls[0][0] as CreateArg;
      expect(data).toMatchObject({
        businessId: 'b1',
        amount: 50000,
        method: 'NEQUI',
        reference: 'M123',
        daysAdded: 30,
        recordedById: 'a1',
      });
      expect(data.periodStart).toEqual(endsAt);
      expect(data.periodEnd).toEqual(new Date(endsAt.getTime() + 30 * DAY));
      expect(tx.business.update).toHaveBeenCalledWith({
        where: { id: 'b1' },
        data: {
          subscriptionEndsAt: data.periodEnd,
          subscriptionReminderStage: null,
        },
      });
      expect(result.business.daysLeft).toBe(35);
    });

    it('si ya venció, cuenta desde hoy', async () => {
      tx.business.findUnique.mockResolvedValue({
        id: 'b1',
        approvalStatus: 'APPROVED',
        subscriptionEndsAt: new Date(NOW.getTime() - 10 * DAY),
      });

      await service.recordPayment(
        'b1',
        { amount: 50000, method: 'EFECTIVO' },
        admin,
      );

      const { data } = tx.subscriptionPayment.create.mock
        .calls[0][0] as CreateArg;
      expect(data.periodStart).toEqual(NOW);
      expect(data.periodEnd).toEqual(new Date(NOW.getTime() + 30 * DAY));
    });

    it('no registra pagos a negocios sin aprobar', async () => {
      tx.business.findUnique.mockResolvedValue({
        id: 'b1',
        approvalStatus: 'PENDING',
        subscriptionEndsAt: null,
      });
      await expect(
        service.recordPayment('b1', { amount: 1, method: 'OTRO' }, admin),
      ).rejects.toThrow(BadRequestException);
      expect(tx.subscriptionPayment.create).not.toHaveBeenCalled();
    });
  });

  describe('voidPayment', () => {
    it('borra el pago y descuenta sus días', async () => {
      const periodStart = new Date(NOW.getTime() + 2 * DAY);
      tx.subscriptionPayment.findUnique.mockResolvedValue({
        id: 'p1',
        businessId: 'b1',
        daysAdded: 30,
        periodStart,
        business: {
          subscriptionEndsAt: new Date(periodStart.getTime() + 30 * DAY),
        },
      });

      await service.voidPayment('p1');

      expect(tx.subscriptionPayment.delete).toHaveBeenCalledWith({
        where: { id: 'p1' },
      });
      expect(tx.business.update).toHaveBeenCalledWith({
        where: { id: 'b1' },
        data: {
          subscriptionEndsAt: periodStart,
          subscriptionReminderStage: null,
        },
      });
    });

    it('pago inexistente', async () => {
      tx.subscriptionPayment.findUnique.mockResolvedValue(null);
      await expect(service.voidPayment('nope')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('paymentsSummary', () => {
    it('suma lo cobrado en el mes (hora Colombia)', async () => {
      prisma.subscriptionPayment.findMany.mockResolvedValue([
        { amount: 50000 },
        { amount: 45000 },
      ]);

      const result = await service.paymentsSummary('2026-12');

      const arg = prisma.subscriptionPayment.findMany.mock.calls[0][0] as {
        where: { createdAt: { gte: Date; lt: Date } };
      };
      // 1 dic 00:00 y 1 ene 00:00 en Bogotá (UTC−5).
      expect(arg.where.createdAt.gte.toISOString()).toBe(
        '2026-12-01T05:00:00.000Z',
      );
      expect(arg.where.createdAt.lt.toISOString()).toBe(
        '2027-01-01T05:00:00.000Z',
      );
      expect(result).toMatchObject({
        month: '2026-12',
        total: 95000,
        count: 2,
      });
    });

    it('por defecto usa el mes actual', async () => {
      prisma.subscriptionPayment.findMany.mockResolvedValue([]);
      await expect(service.paymentsSummary()).resolves.toMatchObject({
        month: '2026-12',
        total: 0,
      });
    });
  });
});
