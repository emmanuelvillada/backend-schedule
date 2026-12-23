import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppointmentsService } from './appointments.service';
import { PrismaService } from '../prisma/prisma.service';
import { SchedulesService } from '../schedules/schedules.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuthUser } from '../auth/types/auth-user.type';

describe('AppointmentsService.create', () => {
  const client = { id: 'c1', role: 'CLIENT' } as AuthUser;
  const owner = { id: 'o1', role: 'BUSINESS_OWNER' } as AuthUser;
  const baseDto = {
    businessId: 'b1',
    startTime: '2026-12-01T10:00:00-05:00',
    serviceIds: ['s1'],
  };
  // Negocio aprobado y con vigencia (la fecha simulada es 2026-11-30).
  const operational = {
    isActive: true,
    approvalStatus: 'APPROVED',
    subscriptionEndsAt: new Date('2027-01-01T00:00:00Z'),
  };

  let prisma: {
    business: { findUnique: jest.Mock };
    user: { findUnique: jest.Mock; findFirst: jest.Mock };
    service: { findMany: jest.Mock };
    employee: { count: jest.Mock; findUnique: jest.Mock };
    appointment: { findFirst: jest.Mock; create: jest.Mock; count: jest.Mock };
    $executeRaw: jest.Mock;
    $transaction: jest.Mock;
  };
  let schedules: Record<string, jest.Mock>;
  let service: AppointmentsService;
  let config: Record<string, string | undefined>;

  function buildService() {
    service = new AppointmentsService(
      prisma as unknown as PrismaService,
      schedules as unknown as SchedulesService,
      {
        notifyAppointmentBooked: jest.fn().mockResolvedValue(undefined),
      } as unknown as NotificationsService,
      { get: (key: string) => config[key] } as unknown as ConfigService,
    );
    // notifyBooked necesita client/business del include; no aplica aquí
    jest
      .spyOn(service as unknown as { notifyBooked: () => void }, 'notifyBooked')
      .mockResolvedValue(undefined as never);
  }

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-30T12:00:00Z'));
    prisma = {
      business: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ ...operational, ownerId: 'o1' }),
      },
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ isActive: true, emailVerified: true }),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      service: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 's1', durationMin: 30, price: 20000 }]),
      },
      employee: {
        count: jest.fn().mockResolvedValue(0),
        findUnique: jest.fn().mockResolvedValue(null),
      },
      appointment: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockImplementation(({ data }) =>
            Promise.resolve({ id: 'a1', ...data }),
          ),
        count: jest.fn().mockResolvedValue(0),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn(),
    };
    // La transacción interactiva recibe el mismo mock como `tx`.
    prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(prisma),
    );
    schedules = {
      isClosed: jest.fn().mockResolvedValue(false),
      getOpenHours: jest
        .fn()
        .mockResolvedValue({ openTime: '09:00', closeTime: '18:00' }),
      isWithinHours: jest.fn().mockReturnValue(true),
      findAvailableEmployee: jest.fn(),
    };
    config = {};
    buildService();
  });

  afterEach(() => jest.useRealTimers());

  it('guarda el instante UTC real y usa el día local del negocio', async () => {
    await service.create(baseDto, client);

    const { data } = prisma.appointment.create.mock.calls[0][0];
    expect(data.startTime.toISOString()).toBe('2026-12-01T15:00:00.000Z');
    expect(data.endTime.toISOString()).toBe('2026-12-01T15:30:00.000Z');
    expect(data.clientId).toBe('c1');
    expect(schedules.isClosed).toHaveBeenCalledWith('b1', '2026-12-01');
    expect(schedules.getOpenHours).toHaveBeenCalledWith('b1', null, 2);
  });

  it('solo acepta servicios del mismo negocio', async () => {
    prisma.service.findMany.mockResolvedValue([]); // s1 es de otro negocio
    await expect(service.create(baseDto, client)).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.service.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['s1'] }, businessId: 'b1', isActive: true },
    });
  });

  it('rechaza reservas en el pasado', async () => {
    await expect(
      service.create(
        { ...baseDto, startTime: '2026-11-29T10:00:00-05:00' },
        client,
      ),
    ).rejects.toThrow('hora pasada');
  });

  it('rechaza reservas en un negocio inactivo', async () => {
    prisma.business.findUnique.mockResolvedValue({
      ...operational,
      isActive: false,
      ownerId: 'o1',
    });
    await expect(service.create(baseDto, client)).rejects.toThrow(
      'no está activo',
    );
  });

  it('rechaza reservas en un negocio pendiente de aprobación', async () => {
    prisma.business.findUnique.mockResolvedValue({
      ...operational,
      approvalStatus: 'PENDING',
      subscriptionEndsAt: null,
      ownerId: 'o1',
    });
    await expect(service.create(baseDto, client)).rejects.toThrow(
      'no está activo',
    );
  });

  it('rechaza reservas (incluso del dueño) en un negocio vencido y sin días de gracia', async () => {
    prisma.business.findUnique.mockResolvedValue({
      ...operational,
      subscriptionEndsAt: new Date('2026-11-20T00:00:00Z'), // venció hace 10 días
      ownerId: 'o1',
    });
    await expect(
      service.create({ ...baseDto, clientId: 'c9' }, owner),
    ).rejects.toThrow('no está activo');
  });

  it('un CLIENT no puede reservar a nombre de otro', async () => {
    await service.create({ ...baseDto, clientId: 'otro' }, client);
    expect(prisma.appointment.create.mock.calls[0][0].data.clientId).toBe('c1');
  });

  it('un dueño no puede reservar para terceros en un negocio ajeno', async () => {
    prisma.business.findUnique.mockResolvedValue({
      ...operational,
      ownerId: 'otro-dueño',
    });
    await expect(
      service.create({ ...baseDto, clientId: 'c9' }, owner),
    ).rejects.toThrow(ForbiddenException);
  });

  it('un dueño no puede reservar para un cliente inexistente', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      service.create({ ...baseDto, clientId: 'c9' }, owner),
    ).rejects.toThrow('El cliente no existe');
  });

  it('toma el lock del cliente y luego el del negocio, dentro de la transacción', async () => {
    await service.create(baseDto, client);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const lockKeys = prisma.$executeRaw.mock.calls.map(
      (call: unknown[]) => call[1] as string,
    );
    expect(lockKeys).toEqual(['appointments:client:c1', 'appointments:b1']);
  });

  describe('verificación de correo y límites de reservas', () => {
    // count se llama en este orden: en el negocio, en total, creadas hoy.
    function counts(inBusiness: number, total: number, today: number) {
      prisma.appointment.count
        .mockResolvedValueOnce(inBusiness)
        .mockResolvedValueOnce(total)
        .mockResolvedValueOnce(today);
    }

    it('exige el correo verificado para reservar', async () => {
      prisma.user.findUnique.mockResolvedValue({ emailVerified: false });
      await expect(service.create(baseDto, client)).rejects.toThrow(
        'Verifica tu correo',
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rechaza al llegar al tope de citas próximas en el negocio', async () => {
      counts(2, 2, 2);
      await expect(service.create(baseDto, client)).rejects.toThrow(
        'Ya tienes 2 citas próximas en este negocio',
      );
      expect(prisma.appointment.create).not.toHaveBeenCalled();
      // Solo cuenta citas activas y futuras del cliente en ese negocio.
      expect(prisma.appointment.count).toHaveBeenCalledWith({
        where: {
          clientId: 'c1',
          status: { in: ['PENDING', 'CONFIRMED'] },
          startTime: { gt: new Date('2026-11-30T12:00:00Z') },
          businessId: 'b1',
        },
      });
    });

    it('rechaza al llegar al tope total de citas próximas', async () => {
      counts(0, 6, 6);
      await expect(service.create(baseDto, client)).rejects.toThrow(
        'Ya tienes 6 citas próximas en total',
      );
    });

    it('rechaza al llegar al máximo de reservas del día (hora de Bogotá)', async () => {
      counts(0, 0, 10);
      await expect(service.create(baseDto, client)).rejects.toThrow(
        'máximo de reservas por hoy',
      );
      // 30 nov 00:00 en Bogotá = 05:00Z
      expect(prisma.appointment.count).toHaveBeenLastCalledWith({
        where: {
          clientId: 'c1',
          createdAt: { gte: new Date('2026-11-30T05:00:00Z') },
        },
      });
    });

    it('permite reservar por debajo de los topes', async () => {
      counts(1, 5, 9);
      await service.create(baseDto, client);
      expect(prisma.appointment.create).toHaveBeenCalled();
    });

    it('los topes se configuran por entorno y 0 los desactiva', async () => {
      config = {
        MAX_ACTIVE_BOOKINGS_PER_BUSINESS: '0',
        MAX_ACTIVE_BOOKINGS_TOTAL: '0',
        MAX_BOOKINGS_PER_DAY: '0',
      };
      buildService();
      counts(50, 50, 50);
      await service.create(baseDto, client);
      expect(prisma.appointment.count).not.toHaveBeenCalled();
      expect(prisma.appointment.create).toHaveBeenCalled();
    });

    it('un dueño que agenda a un cliente en su negocio no pasa por los topes', async () => {
      counts(9, 9, 99);
      prisma.user.findUnique.mockResolvedValue({
        isActive: true,
        emailVerified: false,
      });
      await service.create({ ...baseDto, clientId: 'c9' }, owner);
      expect(prisma.appointment.count).not.toHaveBeenCalled();
      const lockKeys = prisma.$executeRaw.mock.calls.map(
        (call: unknown[]) => call[1] as string,
      );
      expect(lockKeys).toEqual(['appointments:b1']);
    });

    it('un dueño que reserva para sí mismo en otro negocio sí pasa por los topes', async () => {
      prisma.business.findUnique.mockResolvedValue({
        ...operational,
        ownerId: 'otro-dueño',
      });
      counts(2, 2, 2);
      await expect(service.create(baseDto, owner)).rejects.toThrow(
        'citas próximas en este negocio',
      );
    });
  });

  it('rechaza si la franja ya se ocupó (chequeo dentro del lock)', async () => {
    prisma.appointment.findFirst.mockResolvedValue({ id: 'otra' });
    await expect(service.create(baseDto, client)).rejects.toThrow(
      'ya no está disponible',
    );
    expect(prisma.appointment.create).not.toHaveBeenCalled();
  });

  describe('cliente sin cuenta (agendado por el negocio)', () => {
    const createdData = () =>
      (
        prisma.appointment.create.mock.calls[0] as [
          { data: Record<string, unknown> },
        ]
      )[0].data;

    it('el dueño agenda a un cliente sin cuenta, ya confirmado', async () => {
      await service.create(
        { ...baseDto, guestName: ' Pedro ', guestPhone: '300 123 4567' },
        owner,
      );
      expect(createdData()).toMatchObject({
        clientId: null,
        guestName: 'Pedro',
        guestPhone: '300 123 4567',
        status: 'CONFIRMED',
      });
      // Sin cuenta: ni verificación de correo ni topes del cliente.
      expect(prisma.appointment.count).not.toHaveBeenCalled();
    });

    it('si el correo ya tiene cuenta, la cita queda en esa cuenta', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'c7' });
      await service.create(
        { ...baseDto, clientEmail: 'Ana@Mail.com', guestName: 'Ana' },
        owner,
      );
      expect(createdData()).toMatchObject({ clientId: 'c7' });
      expect(createdData().guestName).toBeUndefined();
    });

    it('sin cuenta con ese correo y sin nombre, pide el nombre', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(
        service.create({ ...baseDto, clientEmail: 'x@mail.com' }, owner),
      ).rejects.toThrow('Indica el nombre del cliente');
    });

    it('un dueño no agenda clientes sin cuenta en un negocio ajeno', async () => {
      prisma.business.findUnique.mockResolvedValue({
        ...operational,
        ownerId: 'otro-dueño',
      });
      await expect(
        service.create({ ...baseDto, guestName: 'Pedro' }, owner),
      ).rejects.toThrow(ForbiddenException);
    });

    describe('un trabajador agendando', () => {
      const worker = { id: 'u-e1', role: 'EMPLOYEE' } as AuthUser;

      beforeEach(() => {
        // El trabajador e1 (usuario u-e1) trabaja en b1 y está libre.
        prisma.employee.findUnique.mockImplementation(
          ({ where }: { where: { userId?: string; id?: string } }) =>
            Promise.resolve(
              where.userId === 'u-e1' || where.id === 'e1'
                ? { id: 'e1', businessId: 'b1' }
                : null,
            ),
        );
        schedules.isEmployeeFree = jest.fn().mockResolvedValue(true);
      });

      it('agenda a un cliente sin cuenta, confirmado y con él mismo', async () => {
        await service.create({ ...baseDto, guestName: 'Pedro' }, worker);
        expect(createdData()).toMatchObject({
          clientId: null,
          guestName: 'Pedro',
          employeeId: 'e1',
          status: 'CONFIRMED',
        });
      });

      it('no puede asignar la cita a un compañero', async () => {
        await expect(
          service.create(
            { ...baseDto, guestName: 'Pedro', employeeId: 'e2' },
            worker,
          ),
        ).rejects.toThrow('Solo puedes agendar citas contigo');
      });

      it('no puede agendar en otro negocio', async () => {
        await expect(
          service.create(
            { ...baseDto, businessId: 'b2', guestName: 'Pedro' },
            worker,
          ),
        ).rejects.toThrow('negocio donde trabajas');
      });

      it('debe indicar el cliente (no se reserva a sí mismo)', async () => {
        await expect(service.create(baseDto, worker)).rejects.toThrow(
          'Indica el nombre del cliente',
        );
      });
    });

    it('un CLIENT no puede usar los campos de invitado', async () => {
      await service.create({ ...baseDto, guestName: 'Otro' }, client);
      expect(createdData()).toMatchObject({ clientId: 'c1' });
      expect(createdData().guestName).toBeUndefined();
      expect(createdData().status).toBeUndefined();
    });
  });
});

// Un dueño también reserva en otros negocios: debe poder ver y cancelar sus
// propias citas como cliente, con las mismas reglas que un cliente.
describe('AppointmentsService: dueño actuando como cliente', () => {
  const owner = { id: 'o1', role: 'BUSINESS_OWNER' } as AuthUser;
  const now = new Date('2026-11-30T12:00:00Z');
  // Cita propia del dueño o1 en un negocio ajeno, dentro de 2 h.
  const ownAppointmentElsewhere = {
    id: 'a1',
    status: 'CONFIRMED',
    clientId: 'o1',
    businessId: 'b2',
    startTime: new Date(now.getTime() + 2 * 3_600_000),
    business: { ownerId: 'otro-dueño' },
  };

  let prisma: {
    appointment: { findUnique: jest.Mock };
    business: { findUnique: jest.Mock };
  };
  let service: AppointmentsService;
  let applyTransition: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
    prisma = {
      appointment: { findUnique: jest.fn() },
      business: { findUnique: jest.fn() },
    };
    service = new AppointmentsService(
      prisma as unknown as PrismaService,
      {} as unknown as SchedulesService,
      {} as unknown as NotificationsService,
      // Los clientes deben cancelar con al menos 24 h de anticipación.
      {
        get: (key: string) =>
          key === 'CLIENT_CANCEL_MIN_HOURS' ? '24' : undefined,
      } as unknown as ConfigService,
    );
    applyTransition = jest
      .spyOn(
        service as unknown as { applyTransition: () => Promise<unknown> },
        'applyTransition',
      )
      .mockResolvedValue({ id: 'a1', status: 'CANCELLED' });
  });

  afterEach(() => jest.useRealTimers());

  it('puede ver su propia cita en otro negocio', async () => {
    prisma.appointment.findUnique.mockResolvedValue(ownAppointmentElsewhere);
    await expect(service.findOne('a1', owner)).resolves.toBe(
      ownAppointmentElsewhere,
    );
    // No hace falta comprobar permisos sobre el negocio ajeno.
    expect(prisma.business.findUnique).not.toHaveBeenCalled();
  });

  it('no puede ver la cita de otra persona en un negocio ajeno', async () => {
    prisma.appointment.findUnique.mockResolvedValue({
      ...ownAppointmentElsewhere,
      clientId: 'c9',
    });
    prisma.business.findUnique.mockResolvedValue({ ownerId: 'otro-dueño' });
    await expect(service.findOne('a1', owner)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('al cancelar su cita en otro negocio respeta la anticipación mínima de cliente', async () => {
    prisma.appointment.findUnique.mockResolvedValue(ownAppointmentElsewhere);
    await expect(service.cancel('a1', owner)).rejects.toThrow(
      BadRequestException,
    );
    expect(applyTransition).not.toHaveBeenCalled();
  });

  it('en su propio negocio cancela sin la restricción de cliente', async () => {
    prisma.appointment.findUnique.mockResolvedValue({
      ...ownAppointmentElsewhere,
      clientId: 'c9',
      businessId: 'b1',
      business: { ownerId: 'o1' },
    });
    prisma.business.findUnique.mockResolvedValue({ ownerId: 'o1' });
    await expect(service.cancel('a1', owner)).resolves.toEqual({
      id: 'a1',
      status: 'CANCELLED',
    });
  });
});

describe('AppointmentsService.reschedule', () => {
  const owner = { id: 'o1', role: 'BUSINESS_OWNER' } as AuthUser;
  const now = new Date('2026-12-18T15:00:00Z');
  // Cita de 45 min el 20 dic a las 10:00 (Bogotá) con el trabajador e1.
  const current = {
    id: 'a1',
    status: 'CONFIRMED',
    businessId: 'b1',
    clientId: 'c1',
    employeeId: 'e1',
    startTime: new Date('2026-12-20T15:00:00Z'),
    endTime: new Date('2026-12-20T15:45:00Z'),
    business: { ownerId: 'o1', name: 'Barbería X' },
    client: {
      email: 'c@x.com',
      name: 'Cata',
      phone: null,
      whatsappOptIn: false,
    },
    employee: { user: { name: 'Ana' } },
  };

  let prisma: {
    appointment: {
      findUnique: jest.Mock;
      updateMany: jest.Mock;
      findUniqueOrThrow: jest.Mock;
    };
    business: { findUnique: jest.Mock };
    employee: { findUnique: jest.Mock };
    $executeRaw: jest.Mock;
    $transaction: jest.Mock;
  };
  let schedules: Record<string, jest.Mock>;
  let notifications: { notifyAppointmentRescheduled: jest.Mock };
  let service: AppointmentsService;

  const updateData = () =>
    (
      prisma.appointment.updateMany.mock.calls[0] as [
        { data: Record<string, unknown> },
      ]
    )[0].data;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
    prisma = {
      appointment: {
        findUnique: jest.fn().mockResolvedValue(current),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockImplementation(() =>
          Promise.resolve({
            ...current,
            ...(
              prisma.appointment.updateMany.mock.calls[0] as [{ data: object }]
            )[0].data,
          }),
        ),
      },
      business: { findUnique: jest.fn().mockResolvedValue({ ownerId: 'o1' }) },
      employee: {
        findUnique: jest.fn().mockResolvedValue({ id: 'e2', businessId: 'b1' }),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(prisma),
    );
    schedules = {
      isClosed: jest.fn().mockResolvedValue(false),
      isEmployeeFree: jest.fn().mockResolvedValue(true),
      getOpenHours: jest
        .fn()
        .mockResolvedValue({ openTime: '09:00', closeTime: '18:00' }),
      isWithinHours: jest.fn().mockReturnValue(true),
    };
    notifications = {
      notifyAppointmentRescheduled: jest.fn().mockResolvedValue(undefined),
    };
    service = new AppointmentsService(
      prisma as unknown as PrismaService,
      schedules as unknown as SchedulesService,
      notifications as unknown as NotificationsService,
      { get: () => undefined } as unknown as ConfigService,
    );
  });

  afterEach(() => jest.useRealTimers());

  it('mueve la hora conservando la duración y el trabajador, y avisa al cliente', async () => {
    await service.reschedule(
      'a1',
      { startTime: '2026-12-21T14:00:00-05:00' },
      owner,
    );

    expect(updateData()).toEqual({
      startTime: new Date('2026-12-21T19:00:00Z'),
      endTime: new Date('2026-12-21T19:45:00Z'),
      employeeId: 'e1',
      notificationSent: false,
    });
    // La propia cita no cuenta como conflicto.
    expect(schedules.isEmployeeFree).toHaveBeenCalledWith(
      'e1',
      new Date('2026-12-21T19:00:00Z'),
      new Date('2026-12-21T19:45:00Z'),
      prisma,
      'a1',
    );
    expect(notifications.notifyAppointmentRescheduled).toHaveBeenCalledWith(
      expect.objectContaining({ businessName: 'Barbería X' }),
      current.startTime,
    );
  });

  it('reasigna a otro trabajador sin cambiar la hora (sin aviso)', async () => {
    await service.reschedule('a1', { employeeId: 'e2' }, owner);
    expect(updateData()).toEqual({
      startTime: current.startTime,
      endTime: current.endTime,
      employeeId: 'e2',
    });
    expect(notifications.notifyAppointmentRescheduled).not.toHaveBeenCalled();
  });

  it('rechaza si el trabajador tiene otra cita o tiempo bloqueado', async () => {
    schedules.isEmployeeFree.mockResolvedValue(false);
    await expect(
      service.reschedule(
        'a1',
        { startTime: '2026-12-21T14:00:00-05:00' },
        owner,
      ),
    ).rejects.toThrow('otra cita o tiempo bloqueado');
    expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
  });

  it('rechaza horas pasadas, días cerrados y fuera de horario', async () => {
    await expect(
      service.reschedule(
        'a1',
        { startTime: '2026-12-17T10:00:00-05:00' },
        owner,
      ),
    ).rejects.toThrow('hora pasada');

    schedules.isClosed.mockResolvedValueOnce(true);
    await expect(
      service.reschedule(
        'a1',
        { startTime: '2026-12-24T10:00:00-05:00' },
        owner,
      ),
    ).rejects.toThrow('no atiende ese día');

    schedules.isWithinHours.mockReturnValueOnce(false);
    await expect(
      service.reschedule(
        'a1',
        { startTime: '2026-12-21T20:00:00-05:00' },
        owner,
      ),
    ).rejects.toThrow('fuera del horario');
  });

  it('no reprograma citas canceladas o completadas', async () => {
    prisma.appointment.findUnique.mockResolvedValue({
      ...current,
      status: 'COMPLETED',
    });
    await expect(
      service.reschedule('a1', { employeeId: 'e2' }, owner),
    ).rejects.toThrow('pendientes o confirmadas');
  });

  it('un cliente no puede reprogramar su propia cita por aquí', async () => {
    const client = { id: 'c1', role: 'CLIENT' } as AuthUser;
    await expect(
      service.reschedule('a1', { employeeId: 'e2' }, client),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('AppointmentsService: agenda del negocio', () => {
  const owner = { id: 'o1', role: 'BUSINESS_OWNER' } as AuthUser;
  const employeeUser = { id: 'u-e1', role: 'EMPLOYEE' } as AuthUser;

  let prisma: {
    business: { findUnique: jest.Mock };
    employee: { findUnique: jest.Mock; findMany: jest.Mock };
    schedule: { findMany: jest.Mock };
    businessClosure: { findMany: jest.Mock };
    appointment: { findMany: jest.Mock };
    employeeTimeOff: { findMany: jest.Mock };
  };
  let service: AppointmentsService;

  const findManyWhere = () =>
    (
      prisma.appointment.findMany.mock.calls[0] as [
        { where: Record<string, unknown> },
      ]
    )[0].where;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-18T15:00:00Z'));
    prisma = {
      business: { findUnique: jest.fn().mockResolvedValue({ ownerId: 'o1' }) },
      employee: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'e1', businessId: 'b1', userId: 'u-e1' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      schedule: { findMany: jest.fn().mockResolvedValue([]) },
      businessClosure: { findMany: jest.fn().mockResolvedValue([]) },
      appointment: { findMany: jest.fn().mockResolvedValue([]) },
      employeeTimeOff: { findMany: jest.fn().mockResolvedValue([]) },
    };
    service = new AppointmentsService(
      prisma as unknown as PrismaService,
      {} as unknown as SchedulesService,
      {} as unknown as NotificationsService,
      { get: () => undefined } as unknown as ConfigService,
    );
  });

  afterEach(() => jest.useRealTimers());

  describe('findAllByBusiness con filtros', () => {
    it('sin filtros devuelve todas las citas del negocio', async () => {
      await service.findAllByBusiness('b1', owner);
      expect(findManyWhere()).toEqual({ businessId: 'b1' });
    });

    it('filtra por rango de días (hora de Bogotá), trabajador y estado', async () => {
      await service.findAllByBusiness('b1', owner, {
        from: '2026-12-18',
        to: '2026-12-24',
        employeeId: 'e2',
        status: ['PENDING', 'CONFIRMED'],
      });
      expect(findManyWhere()).toEqual({
        businessId: 'b1',
        employeeId: 'e2',
        startTime: {
          gte: new Date('2026-12-18T05:00:00Z'),
          lt: new Date('2026-12-25T05:00:00Z'),
        },
        status: { in: ['PENDING', 'CONFIRMED'] },
      });
    });

    it('un trabajador solo ve sus citas aunque pida las de otro', async () => {
      await service.findAllByBusiness('b1', employeeUser, {
        employeeId: 'e2',
      });
      expect(findManyWhere()).toMatchObject({ employeeId: 'e1' });
    });

    it('rechaza un rango invertido', async () => {
      await expect(
        service.findAllByBusiness('b1', owner, {
          from: '2026-12-20',
          to: '2026-12-18',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('getAgenda', () => {
    it('arma el horario de cada trabajador por día y respeta los cierres', async () => {
      // 2026-12-18 es viernes (5), 2026-12-19 sábado (6), 2026-12-20 domingo (0).
      prisma.schedule.findMany.mockResolvedValue([
        { dayOfWeek: 5, openTime: '09:00', closeTime: '18:00' },
        { dayOfWeek: 6, openTime: '09:00', closeTime: '14:00' },
      ]);
      prisma.employee.findMany.mockResolvedValue([
        {
          id: 'e1',
          user: { name: 'Ana', avatarUrl: null },
          // Ana tiene horario propio el viernes; el sábado usa el del negocio.
          schedules: [{ dayOfWeek: 5, startTime: '12:00', endTime: '20:00' }],
        },
      ]);
      prisma.businessClosure.findMany.mockResolvedValue([
        { date: '2026-12-20', reason: 'Festivo' },
      ]);

      const agenda = await service.getAgenda('b1', owner, {
        date: '2026-12-18',
        days: 3,
      });

      expect(agenda.from).toBe('2026-12-18');
      expect(agenda.to).toBe('2026-12-20');
      expect(agenda.employees).toEqual([
        { id: 'e1', name: 'Ana', avatarUrl: null },
      ]);
      expect(agenda.days).toEqual([
        {
          date: '2026-12-18',
          dayOfWeek: 5,
          closed: false,
          closureReason: null,
          businessHours: { openTime: '09:00', closeTime: '18:00' },
          employeeHours: { e1: { openTime: '12:00', closeTime: '20:00' } },
        },
        {
          date: '2026-12-19',
          dayOfWeek: 6,
          closed: false,
          closureReason: null,
          businessHours: { openTime: '09:00', closeTime: '14:00' },
          employeeHours: { e1: { openTime: '09:00', closeTime: '14:00' } },
        },
        {
          date: '2026-12-20',
          dayOfWeek: 0,
          closed: true,
          closureReason: 'Festivo',
          businessHours: null,
          employeeHours: { e1: null },
        },
      ]);
      expect(findManyWhere()).toEqual({
        businessId: 'b1',
        startTime: {
          gte: new Date('2026-12-18T05:00:00Z'),
          lt: new Date('2026-12-21T05:00:00Z'),
        },
      });
    });

    it('por defecto muestra solo hoy (hora de Bogotá)', async () => {
      const agenda = await service.getAgenda('b1', owner, {});
      expect(agenda.from).toBe('2026-12-18');
      expect(agenda.to).toBe('2026-12-18');
      expect(agenda.days).toHaveLength(1);
    });

    it('incluye el tiempo bloqueado de los trabajadores del negocio', async () => {
      const block = {
        id: 't1',
        employeeId: 'e1',
        startTime: new Date('2026-12-18T17:00:00Z'),
        endTime: new Date('2026-12-18T18:00:00Z'),
        reason: 'Almuerzo',
      };
      prisma.employeeTimeOff.findMany.mockResolvedValue([block]);
      const agenda = await service.getAgenda('b1', owner, {
        date: '2026-12-18',
      });
      expect(agenda.timeOff).toEqual([block]);
      const where = (
        prisma.employeeTimeOff.findMany.mock.calls[0] as [
          { where: Record<string, unknown> },
        ]
      )[0].where;
      expect(where).toEqual({
        employee: { businessId: 'b1' },
        startTime: { lt: new Date('2026-12-19T05:00:00Z') },
        endTime: { gt: new Date('2026-12-18T05:00:00Z') },
      });
    });

    it('un trabajador solo ve su propia columna y sus citas', async () => {
      await service.getAgenda('b1', employeeUser, { employeeId: 'e2' });
      const employeeQuery = (
        prisma.employee.findMany.mock.calls[0] as [
          { where: Record<string, unknown> },
        ]
      )[0].where;
      expect(employeeQuery).toEqual({ businessId: 'b1', id: 'e1' });
      expect(findManyWhere()).toMatchObject({ employeeId: 'e1' });
    });

    it('un dueño no ve la agenda de un negocio ajeno', async () => {
      prisma.business.findUnique.mockResolvedValue({ ownerId: 'otro' });
      await expect(service.getAgenda('b1', owner, {})).rejects.toThrow(
        ForbiddenException,
      );
    });
  });
});
