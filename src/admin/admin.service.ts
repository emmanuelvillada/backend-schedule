import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { AuthUser } from 'src/auth/types/auth-user.type';
import { zonedDayRange } from 'src/common/utils/date';
import {
  BusinessAccessFields,
  isBusinessOperational,
} from 'src/business/business-visibility';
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
// está visible al público y cuántos días de vigencia le quedan.
function withAccessInfo<T extends BusinessAccessFields>(
  business: T,
  now: Date,
) {
  const endsAt = business.subscriptionEndsAt;
  return {
    ...business,
    isOperational: isBusinessOperational(business, now),
    daysLeft: endsAt
      ? Math.max(0, Math.ceil((endsAt.getTime() - now.getTime()) / DAY_MS))
      : null,
  };
}

@Injectable()
export class AdminService {
  private readonly trialDays: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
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

    const [data, total] = await this.prisma.$transaction([
      this.prisma.business.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          owner: { select: { id: true, name: true, email: true } },
        },
      }),
      this.prisma.business.count({ where }),
    ]);

    return {
      data: data.map((business) => withAccessInfo(business, now)),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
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
      data: { subscriptionEndsAt },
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
