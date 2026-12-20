import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AppointmentStatus, Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateAppointmentDto } from './dto/create-appointment.dto';
import { UpdateAppointmentStatusDto } from './dto/update-appointment-status.dto';
import { AuthUser } from 'src/auth/types/auth-user.type';
import { SchedulesService } from 'src/schedules/schedules.service';
import { NotificationsService } from 'src/notifications/notifications.service';
import { GetStatsQueryDto } from './dto/get-stats-query.dto';
import { clientCancelError, transitionError } from './appointment-status.rules';
import {
  BUSINESS_ACCESS_SELECT,
  isBusinessOperational,
} from 'src/business/business-visibility';
import { FindBusinessAppointmentsQueryDto } from './dto/find-business-appointments-query.dto';
import { GetAgendaQueryDto } from './dto/get-agenda-query.dto';
import { RescheduleAppointmentDto } from './dto/reschedule-appointment.dto';
import {
  addDays,
  dayOfWeekOf,
  getZonedParts,
  zonedDayRange,
  zonedTimeToUtc,
} from 'src/common/utils/date';

// Nunca `owner: true` / `user: true`: traerían el hash de la contraseña y
// estas citas se devuelven tal cual al frontend.
const BUSINESS_WITH_OWNER = {
  business: {
    include: { owner: { select: { id: true, name: true, email: true } } },
  },
};
const EMPLOYEE_WITH_NAME = {
  employee: {
    include: { user: { select: { id: true, name: true, avatarUrl: true } } },
  },
};

const STATUS_ORDER = [
  'PENDING',
  'CONFIRMED',
  'CANCELLED',
  'COMPLETED',
] as const;
const TOP_SERVICES_LIMIT = 5;

// El servidor corre en UTC (Cloud Run); los negocios operan en hora de
// Colombia, así que se agrupa "por día" y "por hora" en hora local.
const bogotaDateKey = (date: Date) => getZonedParts(date).date;
const bogotaHour = (date: Date) => Math.floor(getZonedParts(date).minutes / 60);

// Include completo usado por cualquier endpoint que devuelva una cita ya
// creada (findOne, cancel, updateStatus): el frontend necesita servicios,
// negocio, cliente, empleado y pago en la misma respuesta para poder pintar
// la tarjeta de la cita sin pedir datos adicionales.
const FULL_APPOINTMENT_INCLUDE = {
  services: { include: { service: true } },
  client: {
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      whatsappOptIn: true,
    },
  },
  ...EMPLOYEE_WITH_NAME,
  payment: true,
  ...BUSINESS_WITH_OWNER,
};

// Lo que necesita una tarjeta de cita en el panel del negocio.
const BUSINESS_LIST_INCLUDE = {
  services: { include: { service: true } },
  client: { select: { id: true, name: true, email: true, phone: true } },
  ...EMPLOYEE_WITH_NAME,
  payment: true,
};

interface NotifiableAppointment {
  startTime: Date;
  client: {
    email: string;
    name: string;
    phone: string | null;
    whatsappOptIn: boolean;
  } | null;
  business: { name: string };
  employee?: { user: { name: string } } | null;
}

/** Topes anti-abuso para quien reserva para sí mismo (0 = sin tope). */
export interface BookingLimits {
  /** Citas futuras activas de un cliente en un mismo negocio. */
  perBusiness: number;
  /** Citas futuras activas de un cliente en toda la plataforma. */
  total: number;
  /** Reservas creadas por un cliente en el día (incluye las que canceló). */
  perDay: number;
}

const ACTIVE_STATUSES: AppointmentStatus[] = ['PENDING', 'CONFIRMED'];

function nonNegativeInt(value: unknown, fallback: number): number {
  const n = Number(value ?? fallback);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

@Injectable()
export class AppointmentsService {
  private readonly clientCancelMinHours: number;
  private readonly limits: BookingLimits;

  constructor(
    private readonly prisma: PrismaService,
    private readonly schedulesService: SchedulesService,
    private readonly notifications: NotificationsService,
    config: ConfigService,
  ) {
    const hours = Number(config.get('CLIENT_CANCEL_MIN_HOURS') ?? 0);
    this.clientCancelMinHours = Number.isFinite(hours) && hours > 0 ? hours : 0;
    this.limits = {
      perBusiness: nonNegativeInt(
        config.get('MAX_ACTIVE_BOOKINGS_PER_BUSINESS'),
        2,
      ),
      total: nonNegativeInt(config.get('MAX_ACTIVE_BOOKINGS_TOTAL'), 6),
      perDay: nonNegativeInt(config.get('MAX_BOOKINGS_PER_DAY'), 10),
    };
  }

  async create(dto: CreateAppointmentDto, user: AuthUser) {
    // 0. El negocio debe existir y estar operativo (activo, aprobado por el
    // admin y con vigencia). El admin puede reservar igual (soporte).
    const business = await this.prisma.business.findUnique({
      where: { id: dto.businessId },
      select: { ...BUSINESS_ACCESS_SELECT, ownerId: true },
    });
    if (
      !business ||
      (!isBusinessOperational(business) && user.role !== 'ADMIN')
    ) {
      throw new BadRequestException('El negocio no existe o no está activo');
    }

    // Un trabajador agenda clientes solo en el negocio donde trabaja y
    // siempre con él mismo (su propia agenda, no la de sus compañeros).
    const employeeIdRequested =
      user.role === 'EMPLOYEE'
        ? await this.resolveOwnEmployeeId(dto, user)
        : dto.employeeId;

    // 1. Un CLIENT solo puede reservar para sí mismo. Un dueño solo puede
    // reservar a nombre de otro cliente (ej. un walk-in que llama por
    // teléfono) en su propio negocio; en uno ajeno, solo para sí mismo.
    const client = await this.resolveClient(dto, user, business.ownerId);
    const { clientId } = client;

    // Las reglas anti-abuso aplican a quien reserva para sí mismo. Un dueño
    // que agenda a un cliente por teléfono en su negocio y el admin quedan
    // fuera: son de confianza y no compiten por la agenda de otro.
    const selfBooking = clientId === user.id && user.role !== 'ADMIN';
    if (selfBooking) await this.ensureEmailVerified(user.id);

    // 2. Servicios: deben existir, estar activos y ser DE ESTE negocio
    // (si no, se podría armar una cita con precios de otro negocio).
    const serviceIds = [...new Set(dto.serviceIds)];
    const services = await this.prisma.service.findMany({
      where: {
        id: { in: serviceIds },
        businessId: dto.businessId,
        isActive: true,
      },
    });
    if (serviceIds.length === 0 || services.length !== serviceIds.length) {
      throw new BadRequestException(
        'Uno o más servicios no son válidos, están inactivos o no pertenecen a este negocio',
      );
    }

    const totalDuration = services.reduce((sum, s) => sum + s.durationMin, 0);
    const startTime = new Date(dto.startTime);
    const endTime = new Date(startTime.getTime() + totalDuration * 60000);

    if (startTime.getTime() <= Date.now()) {
      throw new BadRequestException('No puedes reservar en una hora pasada');
    }

    // 3. Rechazar si el negocio marcó ese día como cerrado (vacaciones,
    // festivos, etc.). El día se calcula en la hora local del negocio.
    const local = getZonedParts(startTime);
    if (await this.schedulesService.isClosed(dto.businessId, local.date)) {
      throw new BadRequestException('El negocio no atiende ese día');
    }

    // 4–6. Verificar disponibilidad y crear la cita dentro de una
    // transacción con un lock por negocio: sin esto, dos reservas
    // simultáneas podían pasar ambas el chequeo de conflicto y quedar en la
    // misma franja. El lock (pg_advisory_xact_lock) se libera solo al
    // terminar la transacción y funciona con PgBouncer en modo transacción.
    const appointment = await this.prisma.$transaction(async (tx) => {
      // Lock por cliente antes que el del negocio (siempre en este orden,
      // para no generar interbloqueos): sin él, varias reservas simultáneas
      // del mismo cliente en negocios distintos podrían pasar el tope total.
      if (selfBooking) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`appointments:client:${clientId}`}))`;
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`appointments:${dto.businessId}`}))`;

      if (selfBooking) {
        await this.ensureWithinBookingLimits(tx, user.id, dto.businessId);
      }

      // 4. Resolver con qué trabajador queda la cita (o ninguno, si el
      // negocio no tiene trabajadores) validando disponibilidad real.
      const employeeId = await this.resolveEmployee(
        dto.businessId,
        employeeIdRequested,
        startTime,
        endTime,
        tx,
      );

      // 5. Rechazar si la cita completa (con la duración real de los
      // servicios elegidos) no cabe dentro del horario de atención — un
      // cliente podría mandar cualquier hora directo a la API.
      const hours = await this.schedulesService.getOpenHours(
        dto.businessId,
        employeeId,
        local.dayOfWeek,
      );
      if (
        !hours ||
        !this.schedulesService.isWithinHours(startTime, endTime, hours)
      ) {
        throw new BadRequestException(
          'El horario seleccionado está fuera del horario de atención',
        );
      }

      // 6. Crear appointment con sus servicios
      return tx.appointment.create({
        data: {
          startTime,
          endTime,
          businessId: dto.businessId,
          clientId,
          guestName: client.guestName,
          guestPhone: client.guestPhone,
          // Lo agenda el propio negocio: no hace falta que lo confirme.
          ...(client.onBehalf && { status: 'CONFIRMED' as const }),
          employeeId,
          services: {
            create: services.map((s) => ({
              serviceId: s.id,
              priceAtTime: s.price,
            })),
          },
        },
        include: FULL_APPOINTMENT_INCLUDE,
      });
    });

    // Fuera de la transacción: no retener el lock mientras se envían
    // correos o WhatsApp.
    await this.notifyBooked(appointment);

    return appointment;
  }

  private async ensureEmailVerified(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerified: true },
    });
    if (!user?.emailVerified) {
      throw new ForbiddenException(
        'Verifica tu correo para poder reservar. Revisa tu bandeja de entrada o pide que te reenviemos el enlace desde Mi cuenta.',
      );
    }
  }

  // Evita que una cuenta acapare la agenda de un negocio (o de varios).
  // Se llama dentro de la transacción, con los locks ya tomados.
  private async ensureWithinBookingLimits(
    tx: Prisma.TransactionClient,
    clientId: string,
    businessId: string,
  ) {
    const { perBusiness, total, perDay } = this.limits;
    const now = new Date();
    const upcoming = {
      clientId,
      status: { in: ACTIVE_STATUSES },
      startTime: { gt: now },
    };

    const [inBusiness, overall, createdToday] = await Promise.all([
      perBusiness > 0
        ? tx.appointment.count({ where: { ...upcoming, businessId } })
        : Promise.resolve(0),
      total > 0
        ? tx.appointment.count({ where: upcoming })
        : Promise.resolve(0),
      perDay > 0
        ? tx.appointment.count({
            where: {
              clientId,
              createdAt: { gte: zonedDayRange(getZonedParts(now).date).start },
            },
          })
        : Promise.resolve(0),
    ]);

    if (perBusiness > 0 && inBusiness >= perBusiness) {
      throw new BadRequestException(
        perBusiness === 1
          ? 'Ya tienes una cita próxima en este negocio. Cancélala o espera a que pase para reservar otra.'
          : `Ya tienes ${perBusiness} citas próximas en este negocio. Cancela una o espera a que pase para reservar otra.`,
      );
    }
    if (total > 0 && overall >= total) {
      throw new BadRequestException(
        `Ya tienes ${total} citas próximas en total. Cancela alguna o espera a que pase para reservar otra.`,
      );
    }
    if (perDay > 0 && createdToday >= perDay) {
      throw new BadRequestException(
        'Alcanzaste el máximo de reservas por hoy. Podrás reservar de nuevo mañana.',
      );
    }
  }

  // Para un EMPLOYEE: su propio id de trabajador, validando que el negocio
  // sea el suyo y que no intente asignar la cita a un compañero.
  private async resolveOwnEmployeeId(
    dto: CreateAppointmentDto,
    user: AuthUser,
  ): Promise<string> {
    const me = await this.prisma.employee.findUnique({
      where: { userId: user.id },
      select: { id: true, businessId: true },
    });
    if (!me || me.businessId !== dto.businessId) {
      throw new ForbiddenException(
        'Solo puedes agendar en el negocio donde trabajas',
      );
    }
    if (dto.employeeId && dto.employeeId !== me.id) {
      throw new ForbiddenException('Solo puedes agendar citas contigo');
    }
    return me.id;
  }

  // A nombre de quién queda la cita. `onBehalf` = la agenda el negocio (o
  // el admin) para otra persona: con cuenta (clientId / clientEmail) o sin
  // cuenta (guestName / guestPhone).
  private async resolveClient(
    dto: CreateAppointmentDto,
    user: AuthUser,
    businessOwnerId: string,
  ): Promise<{
    clientId: string | null;
    guestName?: string;
    guestPhone?: string;
    onBehalf: boolean;
  }> {
    const self = { clientId: user.id, onBehalf: false };
    if (user.role === 'CLIENT') return self;

    const forSomeoneElse =
      (dto.clientId && dto.clientId !== user.id) ||
      !!dto.clientEmail ||
      !!dto.guestName;
    if (!forSomeoneElse) {
      // Un trabajador solo agenda a clientes; no se reserva a sí mismo aquí.
      if (user.role === 'EMPLOYEE') {
        throw new BadRequestException('Indica el nombre del cliente');
      }
      return self;
    }

    if (user.role === 'BUSINESS_OWNER' && businessOwnerId !== user.id) {
      throw new ForbiddenException(
        'Solo puedes reservar a nombre de otros clientes en tu propio negocio',
      );
    }

    if (dto.clientId && dto.clientId !== user.id) {
      const client = await this.prisma.user.findUnique({
        where: { id: dto.clientId },
        select: { isActive: true },
      });
      if (!client || !client.isActive) {
        throw new BadRequestException('El cliente no existe o está inactivo');
      }
      return { clientId: dto.clientId, onBehalf: true };
    }

    // Si ya tiene cuenta con ese correo, la cita aparece en su cuenta y le
    // llegan los avisos.
    if (dto.clientEmail) {
      const existing = await this.prisma.user.findFirst({
        where: {
          email: { equals: dto.clientEmail.trim(), mode: 'insensitive' },
          isActive: true,
        },
        select: { id: true },
      });
      if (existing) return { clientId: existing.id, onBehalf: true };
    }

    const guestName = dto.guestName?.trim();
    if (!guestName) {
      throw new BadRequestException(
        'Indica el nombre del cliente (no hay una cuenta con ese correo)',
      );
    }
    return {
      clientId: null,
      guestName,
      guestPhone: dto.guestPhone?.trim() || undefined,
      onBehalf: true,
    };
  }

  // Si se eligió un trabajador, valida que sea de ese negocio y que esté
  // libre (sin citas ni tiempo bloqueado). Si no y el negocio tiene
  // trabajadores, asigna automáticamente uno disponible. Si el negocio no
  // tiene trabajadores, el chequeo es a nivel de todo el negocio.
  // `excludeAppointmentId`: al reprogramar, la propia cita no es conflicto.
  private async resolveEmployee(
    businessId: string,
    requestedEmployeeId: string | null | undefined,
    startTime: Date,
    endTime: Date,
    db: Prisma.TransactionClient,
    excludeAppointmentId?: string,
  ): Promise<string | null> {
    if (requestedEmployeeId) {
      const employee = await db.employee.findUnique({
        where: { id: requestedEmployeeId },
      });
      if (!employee || employee.businessId !== businessId) {
        throw new BadRequestException(
          'El trabajador seleccionado no pertenece a este negocio',
        );
      }

      const free = await this.schedulesService.isEmployeeFree(
        requestedEmployeeId,
        startTime,
        endTime,
        db,
        excludeAppointmentId,
      );
      if (!free) {
        throw new BadRequestException(
          'El horario seleccionado ya no está disponible',
        );
      }
      return requestedEmployeeId;
    }

    const employeeCount = await db.employee.count({
      where: { businessId },
    });

    if (employeeCount === 0) {
      const conflict = await db.appointment.findFirst({
        where: {
          businessId,
          status: { in: ['PENDING', 'CONFIRMED'] },
          startTime: { lt: endTime },
          endTime: { gt: startTime },
          ...(excludeAppointmentId && { id: { not: excludeAppointmentId } }),
        },
      });
      if (conflict) {
        throw new BadRequestException(
          'El horario seleccionado ya no está disponible',
        );
      }
      return null;
    }

    const availableEmployeeId =
      await this.schedulesService.findAvailableEmployee(
        businessId,
        startTime,
        endTime,
        db,
        excludeAppointmentId,
      );
    if (!availableEmployeeId) {
      // Puede ser que todos estén ocupados o que nadie atienda a esa hora.
      throw new BadRequestException(
        'No hay trabajadores disponibles en ese horario (ocupado o fuera del horario de atención)',
      );
    }
    return availableEmployeeId;
  }

  async findAllByBusiness(
    businessId: string,
    user: AuthUser,
    query: FindBusinessAppointmentsQueryDto = {},
  ) {
    await this.ensureBusinessAccess(businessId, user);

    if (query.from && query.to && query.from > query.to) {
      throw new BadRequestException('from no puede ser posterior a to');
    }

    // Un EMPLOYEE ve solo sus propias citas (ignora employeeId); dueño/admin
    // ven todas o las de un trabajador.
    const employeeScope = await this.getEmployeeScope(businessId, user);
    const employeeFilter =
      'employeeId' in employeeScope
        ? employeeScope
        : query.employeeId
          ? { employeeId: query.employeeId }
          : {};

    const startTime: Prisma.DateTimeFilter = {
      ...(query.from && { gte: zonedDayRange(query.from).start }),
      ...(query.to && { lt: zonedDayRange(query.to).end }),
    };

    return this.prisma.appointment.findMany({
      where: {
        businessId,
        ...employeeFilter,
        ...((query.from || query.to) && { startTime }),
        ...(query.status && { status: { in: query.status } }),
      },
      include: BUSINESS_LIST_INCLUDE,
      orderBy: { startTime: 'asc' },
    });
  }

  // Todo lo que el panel necesita para pintar la agenda de uno o varios días
  // en una sola llamada: horario de cada trabajador por día (el suyo o, si
  // no tiene ese día, el del negocio — igual que getOpenHours), días
  // bloqueados y las citas del rango.
  async getAgenda(
    businessId: string,
    user: AuthUser,
    query: GetAgendaQueryDto,
  ) {
    await this.ensureBusinessAccess(businessId, user);

    const from = query.date ?? getZonedParts(new Date()).date;
    const dayCount = query.days ?? 1;
    const dates = Array.from({ length: dayCount }, (_, i) => addDays(from, i));
    const to = dates[dates.length - 1];

    const employeeScope = await this.getEmployeeScope(businessId, user);
    const employeeId =
      'employeeId' in employeeScope
        ? employeeScope.employeeId
        : query.employeeId;

    const rangeStart = zonedDayRange(from).start;
    const rangeEnd = zonedDayRange(to).end;

    const [businessSchedules, closures, employees, appointments, timeOff] =
      await Promise.all([
        this.prisma.schedule.findMany({ where: { businessId } }),
        this.prisma.businessClosure.findMany({
          where: { businessId, date: { gte: from, lte: to } },
        }),
        this.prisma.employee.findMany({
          where: { businessId, ...(employeeId && { id: employeeId }) },
          select: {
            id: true,
            user: { select: { name: true, avatarUrl: true } },
            schedules: {
              select: { dayOfWeek: true, startTime: true, endTime: true },
            },
          },
          orderBy: { user: { name: 'asc' } },
        }),
        this.prisma.appointment.findMany({
          where: {
            businessId,
            ...(employeeId && { employeeId }),
            startTime: { gte: rangeStart, lt: rangeEnd },
          },
          include: BUSINESS_LIST_INCLUDE,
          orderBy: { startTime: 'asc' },
        }),
        this.prisma.employeeTimeOff.findMany({
          where: {
            employee: { businessId },
            ...(employeeId && { employeeId }),
            startTime: { lt: rangeEnd },
            endTime: { gt: rangeStart },
          },
          select: {
            id: true,
            employeeId: true,
            startTime: true,
            endTime: true,
            reason: true,
          },
          orderBy: { startTime: 'asc' },
        }),
      ]);

    const closureByDate = new Map(closures.map((c) => [c.date, c] as const));

    const days = dates.map((date) => {
      const dayOfWeek = dayOfWeekOf(date);
      const closure = closureByDate.get(date);
      const business = businessSchedules.find((s) => s.dayOfWeek === dayOfWeek);
      const businessHours = business
        ? { openTime: business.openTime, closeTime: business.closeTime }
        : null;

      const employeeHours: Record<
        string,
        { openTime: string; closeTime: string } | null
      > = {};
      for (const employee of employees) {
        const own = employee.schedules.find((s) => s.dayOfWeek === dayOfWeek);
        employeeHours[employee.id] = closure
          ? null
          : own
            ? { openTime: own.startTime, closeTime: own.endTime }
            : businessHours;
      }

      return {
        date,
        dayOfWeek,
        closed: !!closure,
        closureReason: closure?.reason ?? null,
        businessHours: closure ? null : businessHours,
        employeeHours,
      };
    });

    return {
      from,
      to,
      days,
      employees: employees.map((e) => ({
        id: e.id,
        name: e.user.name,
        avatarUrl: e.user.avatarUrl,
      })),
      appointments,
      timeOff,
    };
  }

  // Estadísticas para el panel del negocio: ingresos por día, citas por
  // estado, servicios más rentables y horas más ocupadas. Solo el dueño y un
  // admin la ven — un empleado normalmente no debería ver los ingresos
  // totales del negocio.
  async getStats(businessId: string, user: AuthUser, query: GetStatsQueryDto) {
    await this.ensureBusinessAccess(businessId, user);

    const days = query.days ?? 30;
    // Desde la medianoche local de hace (days - 1) días.
    const firstDay = addDays(getZonedParts(new Date()).date, -(days - 1));
    const since = zonedTimeToUtc(firstDay, '00:00');

    const appointments = await this.prisma.appointment.findMany({
      where: { businessId, startTime: { gte: since } },
      select: {
        status: true,
        startTime: true,
        services: {
          select: {
            serviceId: true,
            priceAtTime: true,
            service: { select: { name: true } },
          },
        },
      },
    });

    const byStatus = new Map<string, number>(
      STATUS_ORDER.map((status) => [status, 0]),
    );
    const revenueByDayMap = new Map<
      string,
      { revenue: number; appointments: number }
    >();
    const byHour = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      count: 0,
    }));
    const serviceStats = new Map<
      string,
      { name: string; count: number; revenue: number }
    >();

    let totalRevenue = 0;
    let completedAppointments = 0;
    let cancelledAppointments = 0;

    for (const apt of appointments) {
      byStatus.set(apt.status, (byStatus.get(apt.status) ?? 0) + 1);
      if (apt.status === 'COMPLETED') completedAppointments++;
      if (apt.status === 'CANCELLED') cancelledAppointments++;

      // Las citas canceladas no cuentan como ingreso ni ocupan horario real.
      if (apt.status === 'CANCELLED') continue;

      const aptRevenue = apt.services.reduce(
        (sum, s) => sum + s.priceAtTime,
        0,
      );
      totalRevenue += aptRevenue;

      const dateKey = bogotaDateKey(apt.startTime);
      const dayEntry = revenueByDayMap.get(dateKey) ?? {
        revenue: 0,
        appointments: 0,
      };
      dayEntry.revenue += aptRevenue;
      dayEntry.appointments += 1;
      revenueByDayMap.set(dateKey, dayEntry);

      byHour[bogotaHour(apt.startTime)].count++;

      for (const s of apt.services) {
        const entry = serviceStats.get(s.serviceId) ?? {
          name: s.service.name,
          count: 0,
          revenue: 0,
        };
        entry.count++;
        entry.revenue += s.priceAtTime;
        serviceStats.set(s.serviceId, entry);
      }
    }

    // Serie continua día por día (sin huecos) para que el gráfico no salte.
    const revenueByDay: {
      date: string;
      revenue: number;
      appointments: number;
    }[] = [];
    for (let i = 0; i < days; i++) {
      const key = addDays(firstDay, i);
      const entry = revenueByDayMap.get(key);
      revenueByDay.push({
        date: key,
        revenue: entry?.revenue ?? 0,
        appointments: entry?.appointments ?? 0,
      });
    }

    const topServices = Array.from(serviceStats.entries())
      .map(([serviceId, s]) => ({ serviceId, ...s }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, TOP_SERVICES_LIMIT);

    const totalAppointments = appointments.length;
    const paidAppointments = totalAppointments - cancelledAppointments;

    return {
      summary: {
        totalAppointments,
        totalRevenue,
        completedAppointments,
        cancelledAppointments,
        averageTicket:
          paidAppointments > 0 ? totalRevenue / paidAppointments : 0,
      },
      byStatus: STATUS_ORDER.map((status) => ({
        status,
        count: byStatus.get(status) ?? 0,
      })),
      revenueByDay,
      topServices,
      byHour,
    };
  }

  findAllByClient(clientId: string, user: AuthUser) {
    if (user.role !== 'ADMIN' && user.id !== clientId) {
      throw new ForbiddenException('No puedes ver las citas de otro cliente');
    }
    return this.prisma.appointment.findMany({
      where: { clientId },
      include: {
        services: { include: { service: true } },
        business: { select: { id: true, name: true, category: true } },
        employee: { include: { user: { select: { id: true, name: true } } } },
        review: true,
        payment: true,
      },
      orderBy: { startTime: 'desc' },
    });
  }

  // Verifica que el usuario (dueño, empleado o admin) tenga permiso sobre
  // las citas de este negocio.
  private async ensureBusinessAccess(businessId: string, user: AuthUser) {
    if (user.role === 'ADMIN') return;

    if (user.role === 'BUSINESS_OWNER') {
      const business = await this.prisma.business.findUnique({
        where: { id: businessId },
      });
      if (!business || business.ownerId !== user.id) {
        throw new ForbiddenException('No tienes permiso sobre este negocio');
      }
      return;
    }

    if (user.role === 'EMPLOYEE') {
      const employee = await this.prisma.employee.findUnique({
        where: { userId: user.id },
      });
      if (!employee || employee.businessId !== businessId) {
        throw new ForbiddenException('No tienes permiso sobre este negocio');
      }
      return;
    }

    throw new ForbiddenException('No tienes permiso sobre este negocio');
  }

  // Si quien pide la lista es un EMPLOYEE, devuelve el filtro para que solo
  // vea sus propias citas (no toda la agenda del negocio).
  private async getEmployeeScope(businessId: string, user: AuthUser) {
    if (user.role !== 'EMPLOYEE') return {};

    const employee = await this.prisma.employee.findUnique({
      where: { userId: user.id },
    });
    return employee ? { employeeId: employee.id } : {};
  }

  async findOne(id: string, user: AuthUser) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id },
      include: FULL_APPOINTMENT_INCLUDE,
    });
    if (!appointment)
      throw new NotFoundException(`Appointment ${id} not found`);
    await this.ensureAppointmentAccess(appointment, user);
    return appointment;
  }

  async updateStatus(
    id: string,
    dto: UpdateAppointmentStatusDto,
    user: AuthUser,
  ) {
    const appointment = await this.findOne(id, user);
    if (dto.status === appointment.status) return appointment; // no-op

    const error = transitionError(appointment, dto.status);
    if (error) throw new BadRequestException(error);

    // transitionError ya descartó PENDING (ningún estado vuelve a PENDING)
    return this.applyTransition(
      appointment,
      dto.status as Exclude<AppointmentStatus, 'PENDING'>,
    );
  }

  async cancel(id: string, user: AuthUser) {
    const appointment = await this.findOne(id, user);
    if (appointment.status === 'CANCELLED') return appointment; // no-op

    const error =
      transitionError(appointment, 'CANCELLED') ??
      (this.isActingAsClient(appointment, user)
        ? clientCancelError(appointment.startTime, this.clientCancelMinHours)
        : null);
    if (error) throw new BadRequestException(error);

    return this.applyTransition(appointment, 'CANCELLED');
  }

  // El negocio (dueño o admin) mueve una cita activa a otra hora y/o a otro
  // trabajador, con las mismas validaciones que una reserva nueva. La
  // duración no cambia. Si cambia la hora, se avisa al cliente por email.
  async reschedule(id: string, dto: RescheduleAppointmentDto, user: AuthUser) {
    if (!dto.startTime && !dto.employeeId) {
      throw new BadRequestException('Indica la nueva hora o el trabajador');
    }

    const appointment = await this.findOne(id, user);
    if (user.role === 'EMPLOYEE' || this.isActingAsClient(appointment, user)) {
      throw new ForbiddenException(
        'Solo el negocio puede reprogramar esta cita',
      );
    }
    if (!ACTIVE_STATUSES.includes(appointment.status)) {
      throw new BadRequestException(
        'Solo se pueden reprogramar citas pendientes o confirmadas',
      );
    }

    const durationMs =
      appointment.endTime.getTime() - appointment.startTime.getTime();
    const startTime = dto.startTime
      ? new Date(dto.startTime)
      : appointment.startTime;
    const endTime = new Date(startTime.getTime() + durationMs);
    const timeChanged = startTime.getTime() !== appointment.startTime.getTime();

    if (timeChanged && startTime.getTime() <= Date.now()) {
      throw new BadRequestException(
        'No puedes mover la cita a una hora pasada',
      );
    }

    const local = getZonedParts(startTime);
    if (
      timeChanged &&
      (await this.schedulesService.isClosed(appointment.businessId, local.date))
    ) {
      throw new BadRequestException('El negocio no atiende ese día');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`appointments:${appointment.businessId}`}))`;

      // Trabajador: el pedido, o mantener el actual; si no tenía (o el
      // actual no puede a esa hora y no se pidió uno), se asigna otro libre.
      let employeeId: string | null;
      if (dto.employeeId || !appointment.employeeId) {
        employeeId = await this.resolveEmployee(
          appointment.businessId,
          dto.employeeId,
          startTime,
          endTime,
          tx,
          appointment.id,
        );
      } else {
        employeeId = appointment.employeeId;
        const free = await this.schedulesService.isEmployeeFree(
          employeeId,
          startTime,
          endTime,
          tx,
          appointment.id,
        );
        if (!free) {
          throw new BadRequestException(
            'El trabajador ya tiene otra cita o tiempo bloqueado en ese horario',
          );
        }
      }

      const hours = await this.schedulesService.getOpenHours(
        appointment.businessId,
        employeeId,
        local.dayOfWeek,
      );
      if (
        !hours ||
        !this.schedulesService.isWithinHours(startTime, endTime, hours)
      ) {
        throw new BadRequestException(
          'El horario seleccionado está fuera del horario de atención',
        );
      }

      // Condicional al estado leído, igual que applyTransition.
      const { count } = await tx.appointment.updateMany({
        where: { id: appointment.id, status: appointment.status },
        data: {
          startTime,
          endTime,
          employeeId,
          // Hora nueva: el recordatorio se debe volver a enviar.
          ...(timeChanged && { notificationSent: false }),
        },
      });
      if (count === 0) {
        throw new ConflictException(
          'La cita cambió de estado mientras tanto; recarga e inténtalo de nuevo',
        );
      }

      return tx.appointment.findUniqueOrThrow({
        where: { id: appointment.id },
        include: FULL_APPOINTMENT_INCLUDE,
      });
    });

    if (timeChanged) {
      await this.notifyRescheduled(updated, appointment.startTime);
    }
    return updated;
  }

  // El UPDATE es condicional al estado que se leyó: si otra petición lo
  // cambió en el medio (ej. el cliente cancela mientras el dueño confirma),
  // no se pisa y no se mandan notificaciones contradictorias.
  private async applyTransition(
    appointment: NotifiableAppointment & {
      id: string;
      status: AppointmentStatus;
    },
    next: 'CONFIRMED' | 'CANCELLED' | 'COMPLETED',
  ) {
    const { count } = await this.prisma.appointment.updateMany({
      where: { id: appointment.id, status: appointment.status },
      data: { status: next },
    });
    if (count === 0) {
      throw new ConflictException(
        'La cita cambió de estado mientras tanto; recarga e inténtalo de nuevo',
      );
    }

    await this.notifyStatus(appointment, next);

    return this.prisma.appointment.findUniqueOrThrow({
      where: { id: appointment.id },
      include: FULL_APPOINTMENT_INCLUDE,
    });
  }

  // Cliente dueño de la cita, o dueño/empleado del negocio, o admin.
  private async ensureAppointmentAccess(
    appointment: { clientId: string | null; businessId: string },
    user: AuthUser,
  ) {
    if (user.role === 'ADMIN') return;

    // Cualquiera ve sus propias citas como cliente (un dueño también reserva
    // en otros negocios).
    if (appointment.clientId === user.id) return;

    if (user.role === 'CLIENT') {
      throw new ForbiddenException('No tienes permiso sobre esta cita');
    }

    await this.ensureBusinessAccess(appointment.businessId, user);
  }

  // ¿Esta persona actúa como el cliente de la cita (y no como el negocio)?
  // Decide si aplica la anticipación mínima para cancelar: un dueño que
  // cancela una cita suya en otro negocio cumple las mismas reglas que un
  // cliente, pero no cuando cancela en su propio negocio.
  private isActingAsClient(
    appointment: { clientId: string | null; business: { ownerId: string } },
    user: AuthUser,
  ): boolean {
    if (user.role === 'CLIENT') return true;
    return (
      user.role === 'BUSINESS_OWNER' &&
      appointment.clientId === user.id &&
      appointment.business.ownerId !== user.id
    );
  }

  // NotificationsService nunca lanza en estos métodos: si un canal falla,
  // solo se loguea y la operación ya guardada en la base no se ve afectada.
  // Una cita sin cuenta (cliente agendado a mano) no notifica a nadie: no hay
  // a quién escribirle y el negocio es quien la creó.
  private async notifyBooked(
    appointment: NotifiableAppointment & {
      business: { owner: { email: string; name: string } };
    },
  ) {
    const data = this.notificationData(appointment);
    if (!data) return;
    await this.notifications.notifyAppointmentBooked({
      ...data,
      owner: {
        email: appointment.business.owner.email,
        name: appointment.business.owner.name,
      },
    });
  }

  private async notifyStatus(
    appointment: NotifiableAppointment,
    status: 'CONFIRMED' | 'CANCELLED' | 'COMPLETED',
  ) {
    const data = this.notificationData(appointment);
    if (data) await this.notifications.notifyAppointmentStatus(data, status);
  }

  private async notifyRescheduled(
    appointment: NotifiableAppointment,
    previousStart: Date,
  ) {
    const data = this.notificationData(appointment);
    if (data) {
      await this.notifications.notifyAppointmentRescheduled(
        data,
        previousStart,
      );
    }
  }

  private notificationData(appointment: NotifiableAppointment) {
    if (!appointment.client) return null;
    return {
      client: appointment.client,
      businessName: appointment.business.name,
      employeeName: appointment.employee?.user.name,
      startTime: appointment.startTime,
    };
  }
}
