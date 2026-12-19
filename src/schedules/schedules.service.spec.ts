import { SchedulesService } from './schedules.service';
import { PrismaService } from '../prisma/prisma.service';

describe('SchedulesService', () => {
  let prisma: {
    businessClosure: { findUnique: jest.Mock; create: jest.Mock };
    employee: { findMany: jest.Mock };
    employeeSchedule: { findFirst: jest.Mock };
    schedule: { findFirst: jest.Mock };
    appointment: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      count: jest.Mock;
    };
    employeeTimeOff: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
      create: jest.Mock;
    };
    $executeRaw: jest.Mock;
    $transaction: jest.Mock;
  };
  let service: SchedulesService;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-30T12:00:00Z'));
    prisma = {
      businessClosure: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockImplementation(({ data }: { data: unknown }) => data),
      },
      employee: { findMany: jest.fn().mockResolvedValue([]) },
      employeeSchedule: { findFirst: jest.fn().mockResolvedValue(null) },
      schedule: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ openTime: '09:00', closeTime: '11:00' }),
      },
      appointment: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
      },
      employeeTimeOff: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest
          .fn()
          .mockImplementation(({ data }: { data: unknown }) => data),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(prisma),
    );
    service = new SchedulesService(prisma as unknown as PrismaService);
  });

  afterEach(() => jest.useRealTimers());

  describe('createClosure', () => {
    const owner = {
      id: 'u1',
      email: 'o@x.co',
      role: 'BUSINESS_OWNER',
    } as const;

    beforeEach(() => {
      jest
        .spyOn(
          service as unknown as {
            ensureBusinessOwnership: () => Promise<void>;
          },
          'ensureBusinessOwnership',
        )
        .mockResolvedValue(undefined);
    });

    it('rechaza una fecha pasada', async () => {
      await expect(
        service.createClosure('b1', { date: '2026-11-29' }, owner),
      ).rejects.toThrow('Solo puedes bloquear hoy o una fecha futura');
      expect(prisma.businessClosure.create).not.toHaveBeenCalled();
    });

    it('permite bloquear hoy y fechas futuras', async () => {
      await service.createClosure('b1', { date: '2026-11-30' }, owner);
      await service.createClosure('b1', { date: '2026-12-24' }, owner);
      expect(prisma.businessClosure.create).toHaveBeenCalledTimes(2);
    });

    it('usa el "hoy" de Bogotá, no el de UTC', async () => {
      // 1 dic 03:00Z = 30 nov 22:00 en Bogotá: hoy sigue siendo el 30
      jest.setSystemTime(new Date('2026-12-01T03:00:00Z'));
      await expect(
        service.createClosure('b1', { date: '2026-11-30' }, owner),
      ).resolves.toBeDefined();
    });
  });

  describe('getAvailableSlots', () => {
    it('genera los slots en hora local del negocio', async () => {
      const slots = await service.getAvailableSlots('b1', '2026-12-01');
      expect(slots).toEqual(['09:00', '09:30', '10:00', '10:30']);
      // martes 1 de dic
      expect(prisma.schedule.findFirst).toHaveBeenCalledWith({
        where: { businessId: 'b1', dayOfWeek: 2 },
      });
    });

    it('excluye los slots que chocan con una cita (guardada en UTC real)', async () => {
      prisma.appointment.findMany.mockResolvedValue([
        {
          // 09:30–10:30 en Bogotá
          startTime: new Date('2026-12-01T14:30:00Z'),
          endTime: new Date('2026-12-01T15:30:00Z'),
        },
      ]);
      const slots = await service.getAvailableSlots('b1', '2026-12-01');
      expect(slots).toEqual(['09:00', '10:30']);
    });

    it('no ofrece horas que ya pasaron hoy', async () => {
      // "ahora" = 30 nov 12:00Z = 07:00 Bogotá → todo el horario es futuro
      jest.setSystemTime(new Date('2026-11-30T15:10:00Z')); // 10:10 Bogotá
      const slots = await service.getAvailableSlots('b1', '2026-11-30');
      expect(slots).toEqual(['10:30']);
    });

    it('devuelve vacío si el día está bloqueado', async () => {
      prisma.businessClosure.findUnique.mockResolvedValue({ id: 'c1' });
      expect(await service.getAvailableSlots('b1', '2026-12-01')).toEqual([]);
    });
  });

  describe('isWithinHours', () => {
    const hours = { openTime: '09:00', closeTime: '18:00' };

    it('acepta una cita dentro del horario local', () => {
      expect(
        service.isWithinHours(
          new Date('2026-12-01T14:00:00Z'), // 09:00
          new Date('2026-12-01T23:00:00Z'), // 18:00
          hours,
        ),
      ).toBe(true);
    });

    it('rechaza una cita que se pasa del cierre', () => {
      expect(
        service.isWithinHours(
          new Date('2026-12-01T22:30:00Z'), // 17:30
          new Date('2026-12-01T23:30:00Z'), // 18:30
          hours,
        ),
      ).toBe(false);
    });

    it('rechaza una cita antes de abrir', () => {
      expect(
        service.isWithinHours(
          new Date('2026-12-01T13:30:00Z'), // 08:30
          new Date('2026-12-01T14:30:00Z'),
          hours,
        ),
      ).toBe(false);
    });
  });

  describe('findAvailableEmployee', () => {
    it('salta al trabajador que no atiende ese día', async () => {
      prisma.employee.findMany.mockResolvedValue([{ id: 'e1' }, { id: 'e2' }]);
      prisma.employeeSchedule.findFirst.mockImplementation(
        ({ where }: { where: { employeeId: string } }) =>
          Promise.resolve(
            where.employeeId === 'e1'
              ? { startTime: '14:00', endTime: '18:00' } // solo tardes
              : null, // e2 usa el horario del negocio
          ),
      );
      prisma.schedule.findFirst.mockResolvedValue({
        openTime: '09:00',
        closeTime: '18:00',
      });

      const id = await service.findAvailableEmployee(
        'b1',
        new Date('2026-12-01T14:00:00Z'), // 09:00
        new Date('2026-12-01T14:30:00Z'),
      );
      expect(id).toBe('e2');
    });

    it('salta al trabajador con tiempo bloqueado en ese rango', async () => {
      prisma.employee.findMany.mockResolvedValue([{ id: 'e1' }, { id: 'e2' }]);
      prisma.schedule.findFirst.mockResolvedValue({
        openTime: '09:00',
        closeTime: '18:00',
      });
      prisma.employeeTimeOff.findFirst.mockImplementation(
        ({ where }: { where: { employeeId: string } }) =>
          Promise.resolve(where.employeeId === 'e1' ? { id: 't1' } : null),
      );

      const id = await service.findAvailableEmployee(
        'b1',
        new Date('2026-12-01T17:00:00Z'), // 12:00
        new Date('2026-12-01T17:30:00Z'),
      );
      expect(id).toBe('e2');
    });

    it('al reprogramar, la propia cita no cuenta como conflicto', async () => {
      prisma.employee.findMany.mockResolvedValue([{ id: 'e1' }]);
      await service.findAvailableEmployee(
        'b1',
        new Date('2026-12-01T14:00:00Z'),
        new Date('2026-12-01T14:30:00Z'),
        undefined,
        'a1',
      );
      expect(prisma.appointment.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            employeeId: 'e1',
            id: { not: 'a1' },
          }) as unknown,
        }),
      );
    });
  });

  describe('getAvailableSlots con trabajador', () => {
    it('no ofrece turnos dentro del tiempo bloqueado', async () => {
      prisma.employeeTimeOff.findMany.mockResolvedValue([
        {
          // 09:30–10:30 en Bogotá
          startTime: new Date('2026-12-01T14:30:00Z'),
          endTime: new Date('2026-12-01T15:30:00Z'),
        },
      ]);
      const slots = await service.getAvailableSlots('b1', '2026-12-01', 'e1');
      expect(slots).toEqual(['09:00', '10:30']);
    });
  });

  describe('createTimeOff', () => {
    const owner = {
      id: 'o1',
      email: 'o@x.co',
      role: 'BUSINESS_OWNER',
    } as const;
    const employee = { id: 'e1', businessId: 'b1', userId: 'u-e1' };

    beforeEach(() => {
      (prisma.employee as unknown as { findUnique: jest.Mock }).findUnique =
        jest.fn().mockResolvedValue(employee);
      jest
        .spyOn(
          service as unknown as {
            ensureBusinessOwnership: () => Promise<void>;
          },
          'ensureBusinessOwnership',
        )
        .mockResolvedValue(undefined);
    });

    it('crea el bloqueo con el lock del negocio', async () => {
      const result = await service.createTimeOff(
        'e1',
        {
          startTime: '2026-12-01T12:00:00-05:00',
          endTime: '2026-12-01T13:00:00-05:00',
          reason: ' Almuerzo ',
        },
        owner,
      );
      expect(result).toEqual({
        employeeId: 'e1',
        startTime: new Date('2026-12-01T17:00:00Z'),
        endTime: new Date('2026-12-01T18:00:00Z'),
        reason: 'Almuerzo',
      });
      expect(prisma.$executeRaw.mock.calls[0][1]).toBe('appointments:b1');
    });

    it('un trabajador bloquea su propio tiempo, pero no el de otro', async () => {
      const ownership = jest
        .spyOn(
          service as unknown as {
            ensureBusinessOwnership: () => Promise<void>;
          },
          'ensureBusinessOwnership',
        )
        .mockRejectedValue(new Error('No tienes permiso sobre este negocio'));
      const worker = { id: 'u-e1', email: 'e@x.co', role: 'EMPLOYEE' } as const;
      const range = {
        startTime: '2026-12-01T12:00:00-05:00',
        endTime: '2026-12-01T13:00:00-05:00',
      };

      // e1 es el propio trabajador (userId u-e1): no pasa por el dueño.
      await expect(
        service.createTimeOff('e1', range, worker),
      ).resolves.toBeDefined();
      expect(ownership).not.toHaveBeenCalled();

      // e2 es de otro usuario: se exige ser dueño, y no lo es.
      (prisma.employee as unknown as { findUnique: jest.Mock }).findUnique =
        jest.fn().mockResolvedValue({ ...employee, id: 'e2', userId: 'u-e2' });
      await expect(service.createTimeOff('e2', range, worker)).rejects.toThrow(
        'No tienes permiso',
      );
    });

    it('rechaza si choca con citas activas del trabajador', async () => {
      prisma.appointment.count.mockResolvedValue(2);
      await expect(
        service.createTimeOff(
          'e1',
          {
            startTime: '2026-12-01T12:00:00-05:00',
            endTime: '2026-12-01T13:00:00-05:00',
          },
          owner,
        ),
      ).rejects.toThrow('tiene 2 citas en ese rango');
      expect(prisma.employeeTimeOff.create).not.toHaveBeenCalled();
    });

    it('rechaza rangos invertidos, pasados o demasiado largos', async () => {
      const attempt = (startTime: string, endTime: string) =>
        service.createTimeOff('e1', { startTime, endTime }, owner);

      await expect(
        attempt('2026-12-01T13:00:00-05:00', '2026-12-01T12:00:00-05:00'),
      ).rejects.toThrow('posterior al inicio');
      await expect(
        attempt('2026-11-29T08:00:00-05:00', '2026-11-29T09:00:00-05:00'),
      ).rejects.toThrow('ya pasó');
      await expect(
        attempt('2026-12-01T00:00:00-05:00', '2027-03-01T00:00:00-05:00'),
      ).rejects.toThrow('como máximo 60 días');
    });
  });
});

describe('SchedulesService.getAvailabilityCalendar', () => {
  // Lunes 30 nov 2026, 07:00 en Bogotá.
  const NOW = new Date('2026-11-30T12:00:00Z');
  const MON = 1;
  const TUE = 2;

  function build(data: {
    closures?: { date: string }[];
    schedules?: { dayOfWeek: number; openTime: string; closeTime: string }[];
    employees?: { id: string }[];
    employeeSchedules?: {
      employeeId: string;
      dayOfWeek: number;
      startTime: string;
      endTime: string;
    }[];
    appointments?: { startTime: Date; endTime: Date; employeeId: string }[];
    timeOff?: { startTime: Date; endTime: Date; employeeId: string }[];
  }) {
    const prisma = {
      businessClosure: {
        findMany: jest.fn().mockResolvedValue(data.closures ?? []),
      },
      schedule: { findMany: jest.fn().mockResolvedValue(data.schedules ?? []) },
      employee: { findMany: jest.fn().mockResolvedValue(data.employees ?? []) },
      employeeSchedule: {
        findMany: jest.fn().mockResolvedValue(data.employeeSchedules ?? []),
      },
      appointment: {
        findMany: jest.fn().mockResolvedValue(data.appointments ?? []),
      },
      employeeTimeOff: {
        findMany: jest.fn().mockResolvedValue(data.timeOff ?? []),
      },
    };
    return {
      prisma,
      service: new SchedulesService(prisma as unknown as PrismaService),
    };
  }

  beforeEach(() => jest.useFakeTimers().setSystemTime(NOW));
  afterEach(() => jest.useRealTimers());

  it('omite días pasados, respeta cierres y días sin horario', async () => {
    const { service } = build({
      closures: [{ date: '2026-12-01' }],
      schedules: [
        { dayOfWeek: MON, openTime: '09:00', closeTime: '10:00' },
        { dayOfWeek: TUE, openTime: '09:00', closeTime: '10:00' },
      ],
    });
    const result = await service.getAvailabilityCalendar('b1', '2026-11-29', 4);
    expect(result).toEqual({
      '2026-11-30': ['09:00', '09:30'], // lunes abierto
      '2026-12-01': [], // martes bloqueado
      '2026-12-02': [], // miércoles sin horario
    });
  });

  it('descuenta las citas del negocio cuando no tiene trabajadores', async () => {
    const { service } = build({
      schedules: [{ dayOfWeek: MON, openTime: '09:00', closeTime: '10:30' }],
      appointments: [
        {
          // 09:30–10:00 en Bogotá
          startTime: new Date('2026-11-30T14:30:00Z'),
          endTime: new Date('2026-11-30T15:00:00Z'),
          employeeId: 'x',
        },
      ],
    });
    const result = await service.getAvailabilityCalendar('b1', '2026-11-30', 1);
    expect(result['2026-11-30']).toEqual(['09:00', '10:00']);
  });

  it('con trabajadores, un turno está libre si al menos uno lo está', async () => {
    const { service } = build({
      schedules: [{ dayOfWeek: MON, openTime: '09:00', closeTime: '10:00' }],
      employees: [{ id: 'e1' }, { id: 'e2' }],
      // e2 trabaja más tarde con su propio horario
      employeeSchedules: [
        {
          employeeId: 'e2',
          dayOfWeek: MON,
          startTime: '14:00',
          endTime: '15:00',
        },
      ],
      appointments: [
        {
          // e1 ocupado 09:00–09:30
          startTime: new Date('2026-11-30T14:00:00Z'),
          endTime: new Date('2026-11-30T14:30:00Z'),
          employeeId: 'e1',
        },
      ],
    });
    const result = await service.getAvailabilityCalendar('b1', '2026-11-30', 1);
    expect(result['2026-11-30']).toEqual(['09:30', '14:00', '14:30']);
  });

  it('el tiempo bloqueado de un trabajador cuenta como ocupado', async () => {
    const { service } = build({
      schedules: [{ dayOfWeek: MON, openTime: '09:00', closeTime: '10:00' }],
      employees: [{ id: 'e1' }],
      timeOff: [
        {
          // 09:00–09:30 en Bogotá
          startTime: new Date('2026-11-30T14:00:00Z'),
          endTime: new Date('2026-11-30T14:30:00Z'),
          employeeId: 'e1',
        },
      ],
    });
    const result = await service.getAvailabilityCalendar('b1', '2026-11-30', 1);
    expect(result['2026-11-30']).toEqual(['09:30']);
  });

  it('con trabajador elegido, solo usa su horario y sus citas', async () => {
    const { service, prisma } = build({
      schedules: [{ dayOfWeek: MON, openTime: '09:00', closeTime: '10:00' }],
    });
    const result = await service.getAvailabilityCalendar(
      'b1',
      '2026-11-30',
      1,
      'e9',
      60,
    );
    expect(prisma.employee.findMany).not.toHaveBeenCalled();
    expect(result['2026-11-30']).toEqual(['09:00']); // 60 min solo caben a las 9
  });
});
