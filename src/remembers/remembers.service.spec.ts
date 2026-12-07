import { ConfigService } from '@nestjs/config';
import { RemembersService } from './remembers.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

describe('RemembersService', () => {
  const appointment = {
    id: 'a1',
    startTime: new Date(Date.now() + 60 * 60_000),
    client: {
      name: 'Ana',
      email: 'ana@test.com',
      phone: null,
      whatsappOptIn: false,
    },
    employee: { user: { name: 'Juan' } },
    business: { name: 'Barbería X' },
  };

  let prisma: {
    appointment: {
      findMany: jest.Mock;
      updateMany: jest.Mock;
      update: jest.Mock;
    };
  };
  let notifications: { sendAppointmentReminder: jest.Mock };
  let service: RemembersService;

  beforeEach(() => {
    prisma = {
      appointment: {
        findMany: jest.fn().mockResolvedValue([appointment]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    notifications = {
      sendAppointmentReminder: jest.fn().mockResolvedValue('email'),
    };
    service = new RemembersService(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
      { get: () => undefined } as unknown as ConfigService,
    );
  });

  it('reclama la cita y envía el recordatorio', async () => {
    await service.sendReminders();
    expect(notifications.sendAppointmentReminder).toHaveBeenCalledWith(
      expect.objectContaining({
        businessName: 'Barbería X',
        employeeName: 'Juan',
      }),
    );
    expect(prisma.appointment.update).not.toHaveBeenCalled();
  });

  it('no envía si otra instancia ya reclamó la cita', async () => {
    prisma.appointment.updateMany.mockResolvedValue({ count: 0 });
    await service.sendReminders();
    expect(notifications.sendAppointmentReminder).not.toHaveBeenCalled();
  });

  it('libera la cita si el envío falla, para reintentar', async () => {
    notifications.sendAppointmentReminder.mockRejectedValue(new Error('x'));
    await service.sendReminders();
    expect(prisma.appointment.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { notificationSent: false },
    });
  });

  it('usa una ventana de 24h por defecto', async () => {
    await service.sendReminders();
    const { startTime } = prisma.appointment.findMany.mock.calls[0][0].where;
    const windowMs = startTime.lte.getTime() - startTime.gt.getTime();
    expect(windowMs).toBe(24 * 60 * 60_000);
  });
});
