import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdminService } from './admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { BillingService } from '../billing/billing.service';

const billing = {
  contactPhone: jest.fn(() => null),
  settings: jest.fn(() => ({
    monthlyPrice: null,
    paymentInstructions: null,
    contactWhatsapp: null,
    graceDays: 3,
  })),
};

describe('AdminService (aprobación y vigencia de negocios)', () => {
  const NOW = new Date('2026-12-18T15:00:00Z');
  let prisma: {
    business: { findUnique: jest.Mock; update: jest.Mock };
  };
  let config: Record<string, string | undefined>;

  const build = () =>
    new AdminService(
      prisma as unknown as PrismaService,
      { get: (key: string) => config[key] } as unknown as ConfigService,
      billing as unknown as BillingService,
    );

  const mockBusiness = (data: Record<string, unknown>) =>
    prisma.business.findUnique.mockResolvedValue({
      id: 'b1',
      isActive: true,
      approvalStatus: 'PENDING',
      subscriptionEndsAt: null,
      ...data,
    });

  type SavedData = { approvalStatus?: string; subscriptionEndsAt: Date };
  const savedData = () =>
    (prisma.business.update.mock.calls[0] as [{ data: SavedData }])[0].data;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    config = {};
    prisma = {
      business: {
        findUnique: jest.fn(),
        update: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: 'b1',
            isActive: true,
            approvalStatus: 'APPROVED',
            subscriptionEndsAt: null,
            ...data,
          }),
        ),
      },
    };
  });

  afterEach(() => jest.useRealTimers());

  describe('approveBusiness', () => {
    it('aprueba con 30 días de prueba por defecto', async () => {
      mockBusiness({});
      const result = await build().approveBusiness('b1');

      expect(savedData().approvalStatus).toBe('APPROVED');
      expect(savedData().subscriptionEndsAt.toISOString()).toBe(
        '2027-01-17T15:00:00.000Z',
      );
      expect(result.isOperational).toBe(true);
      expect(result.daysLeft).toBe(30);
    });

    it('respeta BUSINESS_TRIAL_DAYS y los días explícitos', async () => {
      config.BUSINESS_TRIAL_DAYS = '15';
      mockBusiness({});
      await build().approveBusiness('b1');
      expect(savedData().subscriptionEndsAt.toISOString()).toBe(
        '2027-01-02T15:00:00.000Z',
      );

      prisma.business.update.mockClear();
      await build().approveBusiness('b1', 7);
      expect(savedData().subscriptionEndsAt.toISOString()).toBe(
        '2026-12-25T15:00:00.000Z',
      );
    });

    it('no re-aprueba un negocio ya aprobado (no pisa su vigencia)', async () => {
      mockBusiness({ approvalStatus: 'APPROVED' });
      await expect(build().approveBusiness('b1')).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.business.update).not.toHaveBeenCalled();
    });
  });

  describe('updateSubscription', () => {
    it('suma días a partir del vencimiento actual si sigue vigente', async () => {
      mockBusiness({
        approvalStatus: 'APPROVED',
        subscriptionEndsAt: new Date('2026-12-20T15:00:00Z'),
      });
      await build().updateSubscription('b1', { addDays: 30 });
      expect(savedData().subscriptionEndsAt.toISOString()).toBe(
        '2027-01-19T15:00:00.000Z',
      );
    });

    it('si ya venció, cuenta los días desde hoy', async () => {
      mockBusiness({
        approvalStatus: 'APPROVED',
        subscriptionEndsAt: new Date('2026-12-01T00:00:00Z'),
      });
      await build().updateSubscription('b1', { addDays: 30 });
      expect(savedData().subscriptionEndsAt.toISOString()).toBe(
        '2027-01-17T15:00:00.000Z',
      );
    });

    it('endsAt fija el final de ese día en hora de Colombia', async () => {
      mockBusiness({ approvalStatus: 'APPROVED' });
      await build().updateSubscription('b1', { endsAt: '2027-01-31' });
      // 2027-02-01 00:00 en Bogotá (UTC-5)
      expect(savedData().subscriptionEndsAt.toISOString()).toBe(
        '2027-02-01T05:00:00.000Z',
      );
    });

    it('exige exactamente uno de addDays / endsAt', async () => {
      mockBusiness({ approvalStatus: 'APPROVED' });
      await expect(build().updateSubscription('b1', {})).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        build().updateSubscription('b1', { addDays: 5, endsAt: '2027-01-01' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('no da vigencia a un negocio sin aprobar', async () => {
      mockBusiness({ approvalStatus: 'PENDING' });
      await expect(
        build().updateSubscription('b1', { addDays: 30 }),
      ).rejects.toThrow('Primero aprueba');
    });
  });

  it('rejectBusiness guarda el motivo y quita la vigencia', async () => {
    mockBusiness({});
    const result = await build().rejectBusiness('b1', '  Datos falsos ');
    expect(savedData()).toEqual({
      approvalStatus: 'REJECTED',
      rejectionReason: 'Datos falsos',
      subscriptionEndsAt: null,
      subscriptionReminderStage: null,
    });
    expect(result.isOperational).toBe(false);
  });
});
