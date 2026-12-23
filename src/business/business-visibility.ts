import { BusinessApprovalStatus, Prisma } from '@prisma/client';

// Un negocio "operativo" es el que el público puede ver y en el que se puede
// reservar: no está suspendido, el admin lo aprobó y su vigencia (prueba o
// mes pagado) no ha vencido, contando unos días de gracia después del
// vencimiento para que un pago que se demora no le haga perder clientes.
// Si no es operativo, su dueño (y el admin) lo siguen viendo y editando,
// pero no aparece a los clientes.

export interface BusinessAccessFields {
  isActive: boolean;
  approvalStatus: BusinessApprovalStatus;
  subscriptionEndsAt: Date | null;
}

export const BUSINESS_ACCESS_SELECT = {
  isActive: true,
  approvalStatus: true,
  subscriptionEndsAt: true,
} as const;

const DAY_MS = 24 * 60 * 60_000;
export const DEFAULT_GRACE_DAYS = 3;

/** Días de gracia tras el vencimiento (BUSINESS_GRACE_DAYS, 0 = sin gracia). */
export function businessGraceDays(): number {
  const raw = process.env.BUSINESS_GRACE_DAYS;
  if (raw === undefined || raw === '') return DEFAULT_GRACE_DAYS;
  const days = Number(raw);
  return Number.isInteger(days) && days >= 0 ? days : DEFAULT_GRACE_DAYS;
}

/** Fecha hasta la que sigue operando un negocio que venció en `endsAt`. */
export function graceEndsAt(endsAt: Date): Date {
  return new Date(endsAt.getTime() + businessGraceDays() * DAY_MS);
}

export function operationalBusinessWhere(
  now: Date = new Date(),
): Prisma.BusinessWhereInput {
  return {
    isActive: true,
    approvalStatus: 'APPROVED',
    // vence + gracia > ahora  ⇔  vence > ahora − gracia
    subscriptionEndsAt: {
      gt: new Date(now.getTime() - businessGraceDays() * DAY_MS),
    },
  };
}

export function isBusinessOperational(
  business: BusinessAccessFields,
  now: Date = new Date(),
): boolean {
  return (
    business.isActive &&
    business.approvalStatus === 'APPROVED' &&
    business.subscriptionEndsAt !== null &&
    graceEndsAt(business.subscriptionEndsAt).getTime() > now.getTime()
  );
}

/**
 * Estado del plan para mostrar (admin y dueño):
 * - daysLeft: días que faltan para el vencimiento (0 si ya venció)
 * - inGrace: venció pero sigue visible durante la gracia
 * - graceEndsAt: hasta cuándo sigue visible
 */
export function subscriptionStatus(
  subscriptionEndsAt: Date | null,
  now: Date = new Date(),
) {
  if (!subscriptionEndsAt) {
    return { daysLeft: null, inGrace: false, graceEndsAt: null };
  }
  const graceEnd = graceEndsAt(subscriptionEndsAt);
  const expired = subscriptionEndsAt.getTime() <= now.getTime();
  return {
    daysLeft: Math.max(
      0,
      Math.ceil((subscriptionEndsAt.getTime() - now.getTime()) / DAY_MS),
    ),
    inGrace: expired && graceEnd.getTime() > now.getTime(),
    graceEndsAt: graceEnd,
  };
}
