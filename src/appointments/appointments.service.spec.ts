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

  let prisma: {
    business: { findUnique: jest.Mock };
    user: { findUnique: jest.Mock };
    service: { findMany: jest.Mock };
    employee: { count: jest.Mock };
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
          .mockResolvedValue({ isActive: true, ownerId: 'o1' }),
      },
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ isActive: true, emailVerified: true }),
      },
      service: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 's1', durationMin: 30, price: 20000 }]),
      },
      employee: { count: jest.fn().mockResolvedValue(0) },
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
      isActive: false,
      ownerId: 'o1',
    });
    await expect(service.create(baseDto, client)).rejects.toThrow(
      'no está activo',
    );
  });

  it('un CLIENT no puede reservar a nombre de otro', async () => {
    await service.create({ ...baseDto, clientId: 'otro' }, client);
    expect(prisma.appointment.create.mock.calls[0][0].data.clientId).toBe('c1');
  });

  it('un dueño no puede reservar para terceros en un negocio ajeno', async () => {
    prisma.business.findUnique.mockResolvedValue({
      isActive: true,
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
        isActive: true,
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
