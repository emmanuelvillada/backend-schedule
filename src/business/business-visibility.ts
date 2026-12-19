import { BusinessApprovalStatus, Prisma } from '@prisma/client';

// Un negocio "operativo" es el que el público puede ver y en el que se puede
// reservar: no está suspendido, el admin lo aprobó y su vigencia (prueba o
// mes pagado) no ha vencido. Si no es operativo, su dueño (y el admin) lo
// siguen viendo y editando, pero no aparece a los clientes.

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

export function operationalBusinessWhere(
  now: Date = new Date(),
): Prisma.BusinessWhereInput {
  return {
    isActive: true,
    approvalStatus: 'APPROVED',
    subscriptionEndsAt: { gt: now },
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
    business.subscriptionEndsAt.getTime() > now.getTime()
  );
}
