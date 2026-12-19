import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AppointmentStatus, Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateScheduleDto } from './dto/create-schedule.dto';
import { CreateEmployeeScheduleDto } from './dto/create-employee-schedule.dto';
import { CreateBusinessClosureDto } from './dto/create-business-closure.dto';
import { CreateEmployeeTimeOffDto } from './dto/create-employee-time-off.dto';
import { AuthUser } from 'src/auth/types/auth-user.type';
import {
  addDays,
  dayOfWeekOf,
  getZonedParts,
  timeToMinutes,
  zonedDayRange,
  zonedTimeToUtc,
} from 'src/common/utils/date';

// Los slots candidatos siguen alineados a una grilla de 30 min (mejor UX
// que ofrecer horas sueltas); lo que cambia es que ahora se exige que la
// duración completa del servicio quepa libre a partir de ahí.
const SLOT_STEP_MIN = 30;
const DEFAULT_SLOT_DURATION_MIN = 30;
const MAX_TIME_OFF_DAYS = 60;
const MAX_TIME_OFF_MS = MAX_TIME_OFF_DAYS * 24 * 60 * 60_000;
const ACTIVE_STATUSES: AppointmentStatus[] = ['PENDING', 'CONFIRMED'];

interface DayContext {
  businessId: string;
  date: string; // "YYYY-MM-DD" local del negocio
  dayOfWeek: number;
  range: { start: Date; end: Date }; // el día local, en UTC
  durationMin: number;
  now: Date;
}

@Injectable()
export class SchedulesService {
  constructor(private readonly prisma: PrismaService) {}

  // ─── Business Schedules ───────────────────────────────────────────

  async createBusinessSchedule(dto: CreateScheduleDto, user: AuthUser) {
    await this.ensureBusinessOwnership(dto.businessId, user);
    return this.prisma.schedule.create({ data: dto });
  }

  getBusinessSchedules(businessId: string) {
    return this.prisma.schedule.findMany({
      where: { businessId },
      orderBy: { dayOfWeek: 'asc' },
    });
  }

  async removeBusinessSchedule(id: string, user: AuthUser) {
    const schedule = await this.prisma.schedule.findUnique({ where: { id } });
    if (!schedule) throw new NotFoundException(`Schedule ${id} not found`);
    await this.ensureBusinessOwnership(schedule.businessId, user);
    return this.prisma.schedule.delete({ where: { id } });
  }

  // ─── Closures (días puntuales sin servicio: festivos, vacaciones) ──

  async createClosure(
    businessId: string,
    dto: CreateBusinessClosureDto,
    user: AuthUser,
  ) {
    await this.ensureBusinessOwnership(businessId, user);
    // Solo hoy o fechas futuras (en la hora de Bogotá): bloquear un día que
    // ya pasó no tiene efecto. Las fechas YYYY-MM-DD se comparan como texto.
    const today = getZonedParts(new Date()).date;
    if (dto.date < today) {
      throw new BadRequestException(
        'Solo puedes bloquear hoy o una fecha futura',
      );
    }
    try {
      return await this.prisma.businessClosure.create({
        data: { businessId, date: dto.date, reason: dto.reason },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Ese día ya está bloqueado');
      }
      throw error;
    }
  }

  getClosures(businessId: string) {
    return this.prisma.businessClosure.findMany({
      where: { businessId },
      orderBy: { date: 'asc' },
    });
  }

  async removeClosure(id: string, user: AuthUser) {
    const closure = await this.prisma.businessClosure.findUnique({
      where: { id },
    });
    if (!closure) throw new NotFoundException('Día bloqueado no encontrado');
    await this.ensureBusinessOwnership(closure.businessId, user);
    return this.prisma.businessClosure.delete({ where: { id } });
  }

  // Usado tanto por getAvailableSlots como por AppointmentsService (para
  // que un cliente no pueda reservar mandando la fecha directo a la API).
  async isClosed(businessId: string, date: string): Promise<boolean> {
    const closure = await this.prisma.businessClosure.findUnique({
      where: { businessId_date: { businessId, date } },
    });
    return !!closure;
  }

  // ─── Employee Schedules ───────────────────────────────────────────

  async createEmployeeSchedule(dto: CreateEmployeeScheduleDto, user: AuthUser) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: dto.employeeId },
    });
    if (!employee) throw new NotFoundException('Trabajador no encontrado');
    await this.ensureBusinessOwnership(employee.businessId, user);
    return this.prisma.employeeSchedule.create({ data: dto });
  }

  getEmployeeSchedules(employeeId: string) {
    return this.prisma.employeeSchedule.findMany({
      where: { employeeId },
      orderBy: { dayOfWeek: 'asc' },
    });
  }

  async removeEmployeeSchedule(id: string, user: AuthUser) {
    const schedule = await this.prisma.employeeSchedule.findUnique({
      where: { id },
    });
    if (!schedule)
      throw new NotFoundException(`EmployeeSchedule ${id} not found`);

    const employee = await this.prisma.employee.findUnique({
      where: { id: schedule.employeeId },
    });
    if (employee) {
      await this.ensureBusinessOwnership(employee.businessId, user);
    }
    return this.prisma.employeeSchedule.delete({ where: { id } });
  }

  // ─── Tiempo bloqueado de un trabajador (almuerzo, permiso…) ───────

  async createTimeOff(
    employeeId: string,
    dto: CreateEmployeeTimeOffDto,
    user: AuthUser,
  ) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
    });
    if (!employee) throw new NotFoundException('Trabajador no encontrado');
    // El propio trabajador bloquea su tiempo; el de otros, solo dueño/admin.
    if (employee.userId !== user.id) {
      await this.ensureBusinessOwnership(employee.businessId, user);
    }

    const startTime = new Date(dto.startTime);
    const endTime = new Date(dto.endTime);
    if (endTime <= startTime) {
      throw new BadRequestException('El fin debe ser posterior al inicio');
    }
    if (endTime.getTime() <= Date.now()) {
      throw new BadRequestException('No puedes bloquear un rango que ya pasó');
    }
    if (endTime.getTime() - startTime.getTime() > MAX_TIME_OFF_MS) {
      throw new BadRequestException(
        `Un bloqueo puede durar como máximo ${MAX_TIME_OFF_DAYS} días`,
      );
    }

    // Mismo lock que las reservas: sin él, una reserva simultánea podría
    // colarse en el rango entre el chequeo y el insert.
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`appointments:${employee.businessId}`}))`;

      const conflicts = await tx.appointment.count({
        where: {
          employeeId,
          status: { in: ACTIVE_STATUSES },
          startTime: { lt: endTime },
          endTime: { gt: startTime },
        },
      });
      if (conflicts > 0) {
        throw new ConflictException(
          conflicts === 1
            ? 'El trabajador tiene una cita en ese rango: reprográmala o cancélala primero'
            : `El trabajador tiene ${conflicts} citas en ese rango: reprográmalas o cancélalas primero`,
        );
      }

      return tx.employeeTimeOff.create({
        data: { employeeId, startTime, endTime, reason: dto.reason?.trim() },
      });
    });
  }

  // Bloqueos que aún no terminan. Los ve el dueño/admin o el propio trabajador.
  async listTimeOff(employeeId: string, user: AuthUser) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
    });
    if (!employee) throw new NotFoundException('Trabajador no encontrado');
    if (employee.userId !== user.id) {
      await this.ensureBusinessOwnership(employee.businessId, user);
    }
    return this.prisma.employeeTimeOff.findMany({
      where: { employeeId, endTime: { gt: new Date() } },
      orderBy: { startTime: 'asc' },
    });
  }

  async removeTimeOff(id: string, user: AuthUser) {
    const timeOff = await this.prisma.employeeTimeOff.findUnique({
      where: { id },
      include: { employee: { select: { businessId: true, userId: true } } },
    });
    if (!timeOff) throw new NotFoundException('Bloqueo no encontrado');
    if (timeOff.employee.userId !== user.id) {
      await this.ensureBusinessOwnership(timeOff.employee.businessId, user);
    }
    await this.prisma.employeeTimeOff.delete({ where: { id } });
    return { message: 'Bloqueo eliminado' };
  }

  /**
   * ¿El trabajador está libre en [startTime, endTime)? Sin citas activas
   * (salvo `excludeAppointmentId`, la cita que se está reprogramando) ni
   * tiempo bloqueado en ese rango. No revisa su horario: eso es getOpenHours.
   */
  async isEmployeeFree(
    employeeId: string,
    startTime: Date,
    endTime: Date,
    db: Prisma.TransactionClient = this.prisma,
    excludeAppointmentId?: string,
  ): Promise<boolean> {
    const overlap = { startTime: { lt: endTime }, endTime: { gt: startTime } };
    const [appointment, timeOff] = await Promise.all([
      db.appointment.findFirst({
        where: {
          employeeId,
          status: { in: ACTIVE_STATUSES },
          ...overlap,
          ...(excludeAppointmentId && { id: { not: excludeAppointmentId } }),
        },
        select: { id: true },
      }),
      db.employeeTimeOff.findFirst({
        where: { employeeId, ...overlap },
        select: { id: true },
      }),
    ]);
    return !appointment && !timeOff;
  }

  // ─── Availability (usado por Appointments) ────────────────────────
  //
  // `date` y los horarios "HH:mm" son hora local del negocio
  // (BUSINESS_TIME_ZONE); las citas en la base son instantes UTC reales.
  // Toda conversión pasa por common/utils/date.

  /**
   * Slots de 30min disponibles para un negocio en una fecha dada.
   * - Si se pasa `employeeId`: usa el horario propio de ese trabajador
   *   (o el del negocio si no configuró uno para ese día) y solo excluye
   *   sus propias citas.
   * - Si no se pasa `employeeId` y el negocio tiene trabajadores: un slot
   *   está disponible si AL MENOS UN trabajador está libre (unión).
   * - Si el negocio no tiene trabajadores: horario del negocio menos todas
   *   sus citas.
   * Nunca se ofrecen horas que ya pasaron.
   */
  async getAvailableSlots(
    businessId: string,
    date: string,
    employeeId?: string,
    durationMin: number = DEFAULT_SLOT_DURATION_MIN,
  ): Promise<string[]> {
    if (await this.isClosed(businessId, date)) return [];

    const ctx: DayContext = {
      businessId,
      date,
      dayOfWeek: dayOfWeekOf(date),
      range: zonedDayRange(date),
      durationMin,
      now: new Date(),
    };

    if (employeeId) {
      return this.getEmployeeAvailableSlots(ctx, employeeId);
    }

    const employees = await this.prisma.employee.findMany({
      where: { businessId },
    });

    if (employees.length === 0) {
      return this.getBusinessLevelSlots(ctx);
    }

    const perEmployee = await Promise.all(
      employees.map((e) => this.getEmployeeAvailableSlots(ctx, e.id)),
    );

    return Array.from(new Set(perEmployee.flat())).sort();
  }

  /**
   * Turnos libres de cada día entre `from` y `from + days - 1`, con la misma
   * regla que getAvailableSlots, pero trayendo horarios, cierres y citas del
   * rango completo en pocas consultas (en vez de varias por día). Los días
   * pasados se omiten; un día sin turnos aparece con una lista vacía.
   */
  async getAvailabilityCalendar(
    businessId: string,
    from: string,
    days: number = 31,
    employeeId?: string,
    durationMin: number = DEFAULT_SLOT_DURATION_MIN,
  ): Promise<Record<string, string[]>> {
    const today = getZonedParts(new Date()).date;
    const first = from < today ? today : from;
    const last = addDays(from, days - 1);
    const result: Record<string, string[]> = {};
    if (first > last) return result;

    const dates: string[] = [];
    for (let d = first; d <= last; d = addDays(d, 1)) dates.push(d);
    const rangeStart = zonedDayRange(first).start;
    const rangeEnd = zonedDayRange(last).end;

    const [closures, businessSchedules, employees] = await Promise.all([
      this.prisma.businessClosure.findMany({
        where: { businessId, date: { gte: first, lte: last } },
        select: { date: true },
      }),
      this.prisma.schedule.findMany({ where: { businessId } }),
      employeeId
        ? Promise.resolve([{ id: employeeId }])
        : this.prisma.employee.findMany({
            where: { businessId },
            select: { id: true },
          }),
    ]);
    const employeeIds = employees.map((e) => e.id);

    const [employeeSchedules, appointments, timeOff] = await Promise.all([
      employeeIds.length > 0
        ? this.prisma.employeeSchedule.findMany({
            where: { employeeId: { in: employeeIds } },
          })
        : Promise.resolve([]),
      this.prisma.appointment.findMany({
        where: {
          // Igual que por día: con trabajadores cuentan las citas de cada
          // uno; sin trabajadores, todas las del negocio.
          ...(employeeIds.length > 0
            ? { employeeId: { in: employeeIds } }
            : { businessId }),
          status: { in: ['PENDING', 'CONFIRMED'] as AppointmentStatus[] },
          startTime: { lt: rangeEnd },
          endTime: { gt: rangeStart },
        },
        select: { startTime: true, endTime: true, employeeId: true },
      }),
      // El tiempo bloqueado cuenta como ocupado, igual que una cita.
      employeeIds.length > 0
        ? this.prisma.employeeTimeOff.findMany({
            where: {
              employeeId: { in: employeeIds },
              startTime: { lt: rangeEnd },
              endTime: { gt: rangeStart },
            },
            select: { startTime: true, endTime: true, employeeId: true },
          })
        : Promise.resolve([]),
    ]);
    const busy = [...appointments, ...timeOff];

    const closed = new Set(closures.map((c) => c.date));
    const businessHours = (dayOfWeek: number) => {
      const s = businessSchedules.find((x) => x.dayOfWeek === dayOfWeek);
      return s ? { openTime: s.openTime, closeTime: s.closeTime } : null;
    };
    // Mismo criterio que getOpenHours: horario propio o, si no, el del negocio.
    const employeeHours = (id: string, dayOfWeek: number) => {
      const s = employeeSchedules.find(
        (x) => x.employeeId === id && x.dayOfWeek === dayOfWeek,
      );
      return s
        ? { openTime: s.startTime, closeTime: s.endTime }
        : businessHours(dayOfWeek);
    };
    const now = new Date();

    for (const date of dates) {
      if (closed.has(date)) {
        result[date] = [];
        continue;
      }
      const ctx: DayContext = {
        businessId,
        date,
        dayOfWeek: dayOfWeekOf(date),
        range: zonedDayRange(date),
        durationMin,
        now,
      };
      const inDay = busy.filter(
        (a) => a.startTime < ctx.range.end && a.endTime > ctx.range.start,
      );

      if (employeeIds.length === 0) {
        const hours = businessHours(ctx.dayOfWeek);
        result[date] = hours ? this.filterAvailable(ctx, hours, inDay) : [];
        continue;
      }

      const slots = new Set<string>();
      for (const id of employeeIds) {
        const hours = employeeHours(id, ctx.dayOfWeek);
        if (!hours) continue;
        const own = inDay.filter((a) => a.employeeId === id);
        for (const slot of this.filterAvailable(ctx, hours, own)) {
          slots.add(slot);
        }
      }
      result[date] = Array.from(slots).sort();
    }

    return result;
  }

  // Único lugar donde se resuelve qué horario aplica un día dado: el propio
  // del trabajador si tiene uno configurado, si no el general del negocio.
  // Lo usa tanto la disponibilidad (abajo) como AppointmentsService, para
  // rechazar en el servidor una cita que se saldría del horario de atención
  // aunque el cliente la mande directo a la API sin pasar por estos slots.
  async getOpenHours(
    businessId: string,
    employeeId: string | null,
    dayOfWeek: number,
  ): Promise<{ openTime: string; closeTime: string } | null> {
    if (employeeId) {
      const employeeSchedule = await this.prisma.employeeSchedule.findFirst({
        where: { employeeId, dayOfWeek },
      });
      if (employeeSchedule) {
        return {
          openTime: employeeSchedule.startTime,
          closeTime: employeeSchedule.endTime,
        };
      }
    }

    const businessSchedule = await this.prisma.schedule.findFirst({
      where: { businessId, dayOfWeek },
    });
    return businessSchedule
      ? {
          openTime: businessSchedule.openTime,
          closeTime: businessSchedule.closeTime,
        }
      : null;
  }

  /**
   * ¿El rango [startTime, endTime) cabe dentro del horario de atención?
   * Compara en hora local del negocio. Una cita que cruza la medianoche
   * nunca cabe (los horarios son dentro de un mismo día).
   */
  isWithinHours(
    startTime: Date,
    endTime: Date,
    hours: { openTime: string; closeTime: string },
  ): boolean {
    const start = getZonedParts(startTime);
    const end = getZonedParts(endTime);
    const endMinutes =
      end.date === start.date
        ? end.minutes
        : end.minutes === 0
          ? 24 * 60 // termina justo a medianoche
          : Infinity;
    return (
      start.minutes >= timeToMinutes(hours.openTime) &&
      endMinutes <= timeToMinutes(hours.closeTime)
    );
  }

  /**
   * Busca un trabajador que trabaje ese día, en cuyo horario quepa la cita
   * y que no tenga otra cita en ese rango. Lo usa AppointmentsService
   * cuando el cliente reserva sin elegir con quién.
   */
  async findAvailableEmployee(
    businessId: string,
    startTime: Date,
    endTime: Date,
    // Permite correr los chequeos dentro de la transacción de la reserva.
    db: Prisma.TransactionClient = this.prisma,
    // Al reprogramar, la propia cita no cuenta como conflicto.
    excludeAppointmentId?: string,
  ): Promise<string | null> {
    const employees = await db.employee.findMany({
      where: { businessId },
    });
    const { dayOfWeek } = getZonedParts(startTime);

    for (const employee of employees) {
      const hours = await this.getOpenHours(businessId, employee.id, dayOfWeek);
      if (!hours || !this.isWithinHours(startTime, endTime, hours)) continue;

      const free = await this.isEmployeeFree(
        employee.id,
        startTime,
        endTime,
        db,
        excludeAppointmentId,
      );
      if (free) return employee.id;
    }

    return null;
  }

  private async getEmployeeAvailableSlots(
    ctx: DayContext,
    employeeId: string,
  ): Promise<string[]> {
    const hours = await this.getOpenHours(
      ctx.businessId,
      employeeId,
      ctx.dayOfWeek,
    );
    if (!hours) return []; // Ni el trabajador ni el negocio abren ese día

    const [appointments, timeOff] = await Promise.all([
      this.prisma.appointment.findMany({
        where: { employeeId, ...this.dayAppointmentsWhere(ctx) },
        select: { startTime: true, endTime: true },
      }),
      this.prisma.employeeTimeOff.findMany({
        where: {
          employeeId,
          startTime: { lt: ctx.range.end },
          endTime: { gt: ctx.range.start },
        },
        select: { startTime: true, endTime: true },
      }),
    ]);

    return this.filterAvailable(ctx, hours, [...appointments, ...timeOff]);
  }

  private async getBusinessLevelSlots(ctx: DayContext): Promise<string[]> {
    const hours = await this.getOpenHours(ctx.businessId, null, ctx.dayOfWeek);
    if (!hours) return [];

    const appointments = await this.prisma.appointment.findMany({
      where: { businessId: ctx.businessId, ...this.dayAppointmentsWhere(ctx) },
      select: { startTime: true, endTime: true },
    });

    return this.filterAvailable(ctx, hours, appointments);
  }

  // Citas activas que se solapan con el día local (incluye una que empezó
  // el día anterior y termina dentro de este).
  private dayAppointmentsWhere(ctx: DayContext) {
    return {
      status: { in: ['PENDING', 'CONFIRMED'] as AppointmentStatus[] },
      startTime: { lt: ctx.range.end },
      endTime: { gt: ctx.range.start },
    };
  }

  // Un slot solo cuenta como disponible si TODO el rango que ocuparía el
  // servicio cabe antes del cierre, no se solapa con otras citas y no
  // empieza en el pasado.
  private filterAvailable(
    ctx: DayContext,
    hours: { openTime: string; closeTime: string },
    appointments: { startTime: Date; endTime: Date }[],
  ): string[] {
    const closesAt = zonedTimeToUtc(ctx.date, hours.closeTime);

    return this.generateSlots(
      hours.openTime,
      hours.closeTime,
      SLOT_STEP_MIN,
    ).filter((slot) => {
      const slotStart = zonedTimeToUtc(ctx.date, slot);
      const slotEnd = new Date(slotStart.getTime() + ctx.durationMin * 60000);

      if (slotStart <= ctx.now || slotEnd > closesAt) return false;

      return !appointments.some(
        (apt) => slotStart < apt.endTime && slotEnd > apt.startTime,
      );
    });
  }

  private generateSlots(
    open: string,
    close: string,
    stepMin: number,
  ): string[] {
    const slots: string[] = [];
    const [openH, openM] = open.split(':').map(Number);
    const [closeH, closeM] = close.split(':').map(Number);
    let current = openH * 60 + openM;
    const end = closeH * 60 + closeM;

    while (current < end) {
      const h = String(Math.floor(current / 60)).padStart(2, '0');
      const m = String(current % 60).padStart(2, '0');
      slots.push(`${h}:${m}`);
      current += stepMin;
    }

    return slots;
  }

  private async ensureBusinessOwnership(businessId: string, user: AuthUser) {
    if (user.role === 'ADMIN') return;

    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
    });
    if (!business || business.ownerId !== user.id) {
      throw new ForbiddenException('No tienes permiso sobre este negocio');
    }
  }
}
