import { SchedulesService } from './schedules.service';
import { PrismaService } from '../prisma/prisma.service';

describe('SchedulesService', () => {
  let prisma: {
    businessClosure: { findUnique: jest.Mock };
    employee: { findMany: jest.Mock };
    employeeSchedule: { findFirst: jest.Mock };
    schedule: { findFirst: jest.Mock };
    appointment: { findMany: jest.Mock; findFirst: jest.Mock };
  };
  let service: SchedulesService;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-30T12:00:00Z'));
    prisma = {
      businessClosure: { findUnique: jest.fn().mockResolvedValue(null) },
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
      },
    };
    service = new SchedulesService(prisma as unknown as PrismaService);
  });

  afterEach(() => jest.useRealTimers());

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
  });
});
