import { NotificationsService } from './notifications.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { MailService } from '../mail/mail.service';

describe('NotificationsService', () => {
  let whatsapp: Record<string, jest.Mock>;
  let mail: Record<string, jest.Mock>;
  let service: NotificationsService;

  const base = {
    businessName: 'Barbería X',
    startTime: new Date('2026-12-01T15:00:00Z'),
  };
  const optedIn = {
    ...base,
    client: {
      name: 'Ana',
      email: 'ana@test.com',
      phone: '3001234567',
      whatsappOptIn: true,
    },
  };
  const notOptedIn = {
    ...base,
    client: { ...optedIn.client, whatsappOptIn: false },
  };

  beforeEach(() => {
    whatsapp = {
      canSend: jest.fn().mockReturnValue(true),
      sendReminder: jest.fn().mockResolvedValue({}),
      sendBooked: jest.fn().mockResolvedValue({}),
      sendStatus: jest.fn().mockResolvedValue({}),
    };
    mail = {
      sendReminder: jest.fn().mockResolvedValue({}),
      sendAppointmentConfirmationEmail: jest.fn().mockResolvedValue({}),
      sendNewBookingOwnerEmail: jest.fn().mockResolvedValue({}),
      sendAppointmentStatusEmail: jest.fn().mockResolvedValue({}),
    };
    service = new NotificationsService(
      whatsapp as unknown as WhatsappService,
      mail as unknown as MailService,
    );
  });

  describe('sendAppointmentReminder', () => {
    it('usa WhatsApp si el cliente lo aceptó', async () => {
      await expect(service.sendAppointmentReminder(optedIn)).resolves.toBe(
        'whatsapp',
      );
      expect(mail.sendReminder).not.toHaveBeenCalled();
    });

    it('usa email si el cliente no aceptó WhatsApp', async () => {
      await expect(service.sendAppointmentReminder(notOptedIn)).resolves.toBe(
        'email',
      );
      expect(whatsapp.sendReminder).not.toHaveBeenCalled();
    });

    it('cae a email si WhatsApp falla', async () => {
      whatsapp.sendReminder.mockRejectedValue(new Error('boom'));
      await expect(service.sendAppointmentReminder(optedIn)).resolves.toBe(
        'email',
      );
      expect(mail.sendReminder).toHaveBeenCalled();
    });

    it('cae a email si WhatsApp no está configurado', async () => {
      whatsapp.canSend.mockReturnValue(false);
      await expect(service.sendAppointmentReminder(optedIn)).resolves.toBe(
        'email',
      );
    });

    it('propaga el error si el email también falla (para reintentar)', async () => {
      whatsapp.canSend.mockReturnValue(false);
      mail.sendReminder.mockRejectedValue(new Error('resend down'));
      await expect(service.sendAppointmentReminder(optedIn)).rejects.toThrow(
        'resend down',
      );
    });
  });

  it('notifyAppointmentBooked envía emails y WhatsApp sin lanzar errores', async () => {
    mail.sendNewBookingOwnerEmail.mockRejectedValue(new Error('x'));
    await expect(
      service.notifyAppointmentBooked({
        ...optedIn,
        owner: { name: 'Dueño', email: 'owner@test.com' },
      }),
    ).resolves.toBeUndefined();
    expect(mail.sendAppointmentConfirmationEmail).toHaveBeenCalled();
    expect(whatsapp.sendBooked).toHaveBeenCalled();
  });

  it('notifyAppointmentStatus no envía WhatsApp si no hay consentimiento', async () => {
    await service.notifyAppointmentStatus(notOptedIn, 'CANCELLED');
    expect(mail.sendAppointmentStatusEmail).toHaveBeenCalled();
    expect(whatsapp.sendStatus).not.toHaveBeenCalled();
  });
});
