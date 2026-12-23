import {
  isBusinessOperational,
  operationalBusinessWhere,
  subscriptionStatus,
} from './business-visibility';

const DAY = 24 * 60 * 60_000;
const now = new Date('2026-12-19T15:00:00Z');
const at = (days: number) => new Date(now.getTime() + days * DAY);
const approved = (endsAt: Date | null) => ({
  isActive: true,
  approvalStatus: 'APPROVED' as const,
  subscriptionEndsAt: endsAt,
});

describe('visibilidad de negocios (con días de gracia)', () => {
  const original = process.env.BUSINESS_GRACE_DAYS;
  afterEach(() => {
    if (original === undefined) delete process.env.BUSINESS_GRACE_DAYS;
    else process.env.BUSINESS_GRACE_DAYS = original;
  });

  it('sigue operando 3 días después de vencer (gracia por defecto)', () => {
    delete process.env.BUSINESS_GRACE_DAYS;
    expect(isBusinessOperational(approved(at(-2)), now)).toBe(true);
    expect(isBusinessOperational(approved(at(-4)), now)).toBe(false);
  });

  it('BUSINESS_GRACE_DAYS=0 lo oculta apenas vence', () => {
    process.env.BUSINESS_GRACE_DAYS = '0';
    expect(isBusinessOperational(approved(at(-0.01)), now)).toBe(false);
    expect(isBusinessOperational(approved(at(0.5)), now)).toBe(true);
  });

  it('el filtro de Prisma usa la misma regla', () => {
    delete process.env.BUSINESS_GRACE_DAYS;
    expect(operationalBusinessWhere(now)).toEqual({
      isActive: true,
      approvalStatus: 'APPROVED',
      subscriptionEndsAt: { gt: at(-3) },
    });
  });

  it('pendientes, rechazados o suspendidos no operan', () => {
    expect(
      isBusinessOperational(
        { ...approved(at(10)), approvalStatus: 'PENDING' },
        now,
      ),
    ).toBe(false);
    expect(
      isBusinessOperational({ ...approved(at(10)), isActive: false }, now),
    ).toBe(false);
  });

  it('subscriptionStatus: días restantes y gracia', () => {
    delete process.env.BUSINESS_GRACE_DAYS;
    expect(subscriptionStatus(at(2.5), now)).toMatchObject({
      daysLeft: 3,
      inGrace: false,
    });
    expect(subscriptionStatus(at(-1), now)).toEqual({
      daysLeft: 0,
      inGrace: true,
      graceEndsAt: at(2),
    });
    expect(subscriptionStatus(at(-5), now).inGrace).toBe(false);
    expect(subscriptionStatus(null, now)).toEqual({
      daysLeft: null,
      inGrace: false,
      graceEndsAt: null,
    });
  });
});
