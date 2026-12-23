import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { AuthUser } from 'src/auth/types/auth-user.type';
import { BUSINESS_TIME_ZONE, zonedDayRange } from 'src/common/utils/date';
import {
  BusinessAccessFields,
  isBusinessOperational,
  subscriptionStatus,
} from 'src/business/business-visibility';
import { BillingService } from 'src/billing/billing.service';
import { RecordPaymentDto } from './dto/record-payment.dto';
import {
  FindAdminBusinessesQueryDto,
  SubscriptionFilter,
} from './dto/find-admin-businesses-query.dto';
import { FindAdminUsersQueryDto } from './dto/find-admin-users-query.dto';
import { UpdateSubscriptionDto } from './dto/update-subscription.dto';

const USER_LIST_SELECT = {
  id: true,
  email: true,
  name: true,
  phone: true,
  role: true,
  emailVerified: true,
  isActive: true,
  createdAt: true,
};

const DAY_MS = 24 * 60 * 60_000;
const EXPIRING_SOON_DAYS = 7;
const DEFAULT_TRIAL_DAYS = 30;

const plusDays = (date: Date, days: number) =>
  new Date(date.getTime() + days * DAY_MS);

function subscriptionRange(
  filter: SubscriptionFilter,
  now: Date,
): Prisma.DateTimeNullableFilter {
  switch (filter) {
    case 'active':
      return { gt: now };
    case 'expiring':
      return { gt: now, lte: plusDays(now, EXPIRING_SOON_DAYS) };
    case 'expired':
      return { lte: now };
  }
}

// Datos derivados para que el panel no tenga que calcularlos: si el negocio
// está visible al público, cuántos días de vigencia le quedan y si está en
// los días de gracia después de vencer.
function withAccessInfo<T extends BusinessAccessFields>(
  business: T,
  now: Date,
) {
  return {
    ...business,
    isOperational: isBusinessOperational(business, now),
    ...subscriptionStatus(business.subscriptionEndsAt, now),
  };
}

/** "2026-12" del mes actual, hora Colombia. */
function currentMonth(now: Date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
  })
    .format(now)
    .slice(0, 7);
}

function nextMonth(month: string) {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

const PAYMENT_SELECT = {
  id: true,
  businessId: true,
  amount: true,
  method: true,
  reference: true,
  notes: true,
  daysAdded: true,
  periodStart: true,
  periodEnd: true,
  createdAt: true,
  recordedBy: { select: { id: true, name: true } },
} satisfies Prisma.SubscriptionPaymentSelect;

@Injectable()
export class AdminService {
  private readonly trialDays: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
    private readonly billing: BillingService,
  ) {
    const days = Number(
      config.get('BUSINESS_TRIAL_DAYS') ?? DEFAULT_TRIAL_DAYS,
    );
    this.trialDays =
      Number.isInteger(days) && days > 0 ? days : DEFAULT_TRIAL_DAYS;
  }

  async listBusinesses(query: FindAdminBusinessesQueryDto) {
    const {
      search,
      approvalStatus,
      subscription,
      page = 1,
      limit = 20,
    } = query;
    const now = new Date();

    const where: Prisma.BusinessWhereInput = {
      ...(approvalStatus && { approvalStatus }),
      ...(subscription && {
        subscriptionEndsAt: subscriptionRange(subscription, now),
      }),
      ...(search && {
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { owner: { email: { contains: search, mode: 'insensitive' } } },
        ],
      }),
    };

    // Para cobrar, primero los que vencen antes.
    const orderBy: Prisma.BusinessOrderByWithRelationInput =
      subscription === 'expiring' || subscription === 'expired'
        ? { subscriptionEndsAt: 'asc' }
        : { createdAt: 'desc' };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.business.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
        include: {
          owner: { select: { id: true, name: true, email: true, phone: true } },
          subscriptionPayments: {
            select: { amount: true, method: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      }),
      this.prisma.business.count({ where }),
    ]);

    return {
      data: data.map(({ subscriptionPayments, ...business }) => ({
        ...withAccessInfo(business, now),
        lastPayment: subscriptionPayments[0] ?? null,
        // Para el botón "Escribir por WhatsApp" (dueño, o el del negocio).
        whatsappPhone: this.billing.contactPhone(
          business.owner.phone,
          business.phone,
        ),
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /** Valor, instrucciones de pago y días de gracia (para armar mensajes). */
  billingSettings() {
    return this.billing.settings();
  }

  // ─── Pagos manuales ──────────────────────────────────────────────

  // Registra un pago recibido (comprobante por WhatsApp) y extiende la
  // vigencia: desde el vencimiento actual, o desde hoy si ya venció.
  async recordPayment(id: string, dto: RecordPaymentDto, admin: AuthUser) {
    const days = dto.days ?? 30;
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const business = await tx.business.findUnique({ where: { id } });
      if (!business) throw new NotFoundException('Negocio no encontrado');
      if (business.approvalStatus !== 'APPROVED') {
        throw new BadRequestException(
          'Primero aprueba el negocio para registrarle pagos',
        );
      }

      const current = business.subscriptionEndsAt;
      const periodStart = current && current > now ? current : now;
      const periodEnd = plusDays(periodStart, days);

      const payment = await tx.subscriptionPayment.create({
        data: {
          businessId: id,
          amount: dto.amount,
          method: dto.method,
          reference: dto.reference,
          notes: dto.notes,
          daysAdded: days,
          periodStart,
          periodEnd,
          recordedById: admin.id,
        },
        select: PAYMENT_SELECT,
      });
      const updated = await tx.business.update({
        where: { id },
        data: {
          subscriptionEndsAt: periodEnd,
          subscriptionReminderStage: null,
        },
      });

      return { payment, business: withAccessInfo(updated, now) };
    });
  }

  async listBusinessPayments(id: string) {
    await this.findBusinessOrFail(id);
    return this.prisma.subscriptionPayment.findMany({
      where: { businessId: id },
      select: PAYMENT_SELECT,
      orderBy: { createdAt: 'desc' },
    });
  }

  // Anula un pago registrado por error: lo borra y descuenta los días que
  // había sumado (sin dejar la vigencia antes del inicio de ese periodo).
  async voidPayment(paymentId: string) {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const payment = await tx.subscriptionPayment.findUnique({
        where: { id: paymentId },
        include: { business: true },
      });
      if (!payment) throw new NotFoundException('Pago no encontrado');

      const current = payment.business.subscriptionEndsAt;
      const reverted = current
        ? new Date(
            Math.max(
              current.getTime() - payment.daysAdded * DAY_MS,
              payment.periodStart.getTime(),
            ),
          )
        : null;

      await tx.subscriptionPayment.delete({ where: { id: paymentId } });
      const updated = await tx.business.update({
        where: { id: payment.businessId },
        data: { subscriptionEndsAt: reverted, subscriptionReminderStage: null },
      });
      return { business: withAccessInfo(updated, now) };
    });
  }

  // Lo cobrado en un mes (hora Colombia), para llevar las cuentas.
  async paymentsSummary(month?: string) {
    const target = month ?? currentMonth(new Date());
    const from = zonedDayRange(`${target}-01`).start;
    const to = zonedDayRange(`${nextMonth(target)}-01`).start;

    const payments = await this.prisma.subscriptionPayment.findMany({
      where: { createdAt: { gte: from, lt: to } },
      select: { ...PAYMENT_SELECT, business: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return {
      month: target,
      total: payments.reduce((sum, p) => sum + p.amount, 0),
      count: payments.length,
      payments,
    };
  }

  // El admin le escribió al negocio por WhatsApp para cobrarle.
  async markBillingContact(id: string) {
    await this.findBusinessOrFail(id);
    const updated = await this.prisma.business.update({
      where: { id },
      data: { lastBillingContactAt: new Date() },
      select: { id: true, lastBillingContactAt: true },
    });
    return updated;
  }

  async setBusinessActive(id: string, isActive: boolean) {
    await this.findBusinessOrFail(id);
    return this.prisma.business.update({ where: { id }, data: { isActive } });
  }

  // Acepta la solicitud de un negocio y le da `days` días de vigencia desde
  // hoy (por defecto el periodo de prueba).
  async approveBusiness(id: string, days?: number) {
    const business = await this.findBusinessOrFail(id);
    if (business.approvalStatus === 'APPROVED') {
      throw new BadRequestException(
        'El negocio ya está aprobado; usa la vigencia para extenderlo',
      );
    }

    const now = new Date();
    const updated = await this.prisma.business.update({
      where: { id },
      data: {
        approvalStatus: 'APPROVED',
        approvedAt: now,
        rejectionReason: null,
        subscriptionEndsAt: plusDays(now, days ?? this.trialDays),
        subscriptionReminderStage: null,
      },
    });
    return withAccessInfo(updated, now);
  }

  async rejectBusiness(id: string, reason?: string) {
    await this.findBusinessOrFail(id);
    const updated = await this.prisma.business.update({
      where: { id },
      data: {
        approvalStatus: 'REJECTED',
        rejectionReason: reason?.trim() || null,
        subscriptionEndsAt: null,
        subscriptionReminderStage: null,
      },
    });
    return withAccessInfo(updated, new Date());
  }

  // Ajusta la vigencia de un negocio aprobado: sumando días (ej. +30 cuando
  // el dueño paga el mes) o fijando la fecha exacta de vencimiento.
  async updateSubscription(id: string, dto: UpdateSubscriptionDto) {
    const hasAdd = dto.addDays !== undefined;
    const hasEnd = dto.endsAt !== undefined;
    if (hasAdd === hasEnd) {
      throw new BadRequestException('Envía addDays o endsAt (solo uno)');
    }

    const business = await this.findBusinessOrFail(id);
    if (business.approvalStatus !== 'APPROVED') {
      throw new BadRequestException(
        'Primero aprueba el negocio para poder darle vigencia',
      );
    }

    const now = new Date();
    let subscriptionEndsAt: Date;
    if (hasEnd) {
      // Opera hasta el final de ese día, hora del negocio.
      subscriptionEndsAt = zonedDayRange(dto.endsAt!).end;
    } else {
      // Si ya venció, se cuenta desde hoy: "+30" = 30 días de servicio.
      const current = business.subscriptionEndsAt;
      const base = current && current > now ? current : now;
      subscriptionEndsAt = plusDays(base, dto.addDays!);
    }

    const updated = await this.prisma.business.update({
      where: { id },
      // Nueva vigencia: los recordatorios empiezan de nuevo.
      data: { subscriptionEndsAt, subscriptionReminderStage: null },
    });
    return withAccessInfo(updated, now);
  }

  private async findBusinessOrFail(id: string) {
    const business = await this.prisma.business.findUnique({ where: { id } });
    if (!business) {
      throw new NotFoundException('Negocio no encontrado');
    }
    return business;
  }

  async listUsers(query: FindAdminUsersQueryDto) {
    const { search, role, page = 1, limit = 20 } = query;

    const where: Prisma.UserWhereInput = {
      ...(role && { role }),
      ...(search && {
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
        ],
      }),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: USER_LIST_SELECT,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async setUserActive(id: string, isActive: boolean, admin: AuthUser) {
    if (id === admin.id) {
      throw new BadRequestException(
        'No puedes suspender tu propia cuenta de administrador',
      );
    }

    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    return this.prisma.user.update({
      where: { id },
      data: { isActive },
      select: USER_LIST_SELECT,
    });
  }
}
