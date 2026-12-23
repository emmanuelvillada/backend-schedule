import { Injectable, Logger } from '@nestjs/common';
import {
  MailService,
  type BillingDigestItem,
  type NewBusinessAlert,
  type SubscriptionReminderData,
} from '../mail/mail.service';
import {
  WhatsappService,
  type WhatsappStatus,
} from '../whatsapp/whatsapp.service';

export interface NotificationRecipient {
  name: string;
  email: string;
  phone?: string | null;
  whatsappOptIn: boolean;
}

export interface AppointmentNotificationData {
  client: NotificationRecipient;
  businessName: string;
  employeeName?: string;
  startTime: Date;
}

export interface BookingNotificationData extends AppointmentNotificationData {
  owner: { name: string; email: string };
}

export type NotificationChannel = 'whatsapp' | 'email';

const errorMessage = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/**
 * Punto único para decidir por qué canal se avisa al cliente.
 *
 * - Recordatorios: WhatsApp si el cliente lo aceptó (y hay plantilla); si
 *   falla o no aplica, email como respaldo. Si el email también falla, el
 *   error sube para que el cron reintente.
 * - Reserva y cambios de estado: el email se envía siempre (es el registro
 *   "formal"); WhatsApp se envía adicionalmente si aplica. Aquí nunca se
 *   lanza: una notificación fallida no debe tumbar una operación que ya se
 *   guardó en la base de datos.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly whatsapp: WhatsappService,
    private readonly mail: MailService,
  ) {}

  async sendAppointmentReminder(
    data: AppointmentNotificationData,
  ): Promise<NotificationChannel> {
    if (this.wantsWhatsapp(data.client, 'reminder')) {
      try {
        await this.whatsapp.sendReminder(this.whatsappData(data));
        return 'whatsapp';
      } catch (err) {
        this.logger.warn(
          `WhatsApp falló para ${data.client.email}, se usará email: ${errorMessage(err)}`,
        );
      }
    }

    await this.mail.sendReminder({
      to: data.client.email,
      name: data.client.name,
      startTime: data.startTime,
      employeeName: data.employeeName,
      businessName: data.businessName,
    });
    return 'email';
  }

  async notifyAppointmentBooked(data: BookingNotificationData): Promise<void> {
    await Promise.all([
      this.safe('email de reserva al cliente', () =>
        this.mail.sendAppointmentConfirmationEmail(
          data.client.email,
          data.client.name,
          data.businessName,
          data.startTime,
        ),
      ),
      this.safe('email de reserva al dueño', () =>
        this.mail.sendNewBookingOwnerEmail(
          data.owner.email,
          data.owner.name,
          data.businessName,
          data.client.name,
          data.startTime,
        ),
      ),
      this.wantsWhatsapp(data.client, 'booked') &&
        this.safe('WhatsApp de reserva', () =>
          this.whatsapp.sendBooked(this.whatsappData(data)),
        ),
    ]);
  }

  async notifyAppointmentStatus(
    data: AppointmentNotificationData,
    status: WhatsappStatus,
  ): Promise<void> {
    await Promise.all([
      this.safe('email de cambio de estado', () =>
        this.mail.sendAppointmentStatusEmail(
          data.client.email,
          data.client.name,
          data.businessName,
          status,
          data.startTime,
        ),
      ),
      this.wantsWhatsapp(data.client, 'status') &&
        this.safe('WhatsApp de cambio de estado', () =>
          this.whatsapp.sendStatus(this.whatsappData(data), status),
        ),
    ]);
  }

  // Solo por email: WhatsApp necesitaría una plantilla nueva aprobada por Meta.
  async notifyAppointmentRescheduled(
    data: AppointmentNotificationData,
    previousStart: Date,
  ): Promise<void> {
    await this.safe('email de cita reprogramada', () =>
      this.mail.sendAppointmentRescheduledEmail(
        data.client.email,
        data.client.name,
        data.businessName,
        previousStart,
        data.startTime,
        data.employeeName,
      ),
    );
  }

  // Mensajes de chat sin leer: email siempre y WhatsApp si aplica. Nunca lanza.
  async notifyUnreadMessages(
    recipient: NotificationRecipient,
    from: string,
  ): Promise<void> {
    await Promise.all([
      this.safe('email de mensajes sin leer', () =>
        this.mail.sendUnreadMessagesEmail(
          recipient.email,
          recipient.name,
          from,
        ),
      ),
      this.wantsWhatsapp(recipient, 'message') &&
        this.safe('WhatsApp de mensajes sin leer', () =>
          this.whatsapp.sendUnreadMessages(
            recipient.phone as string,
            recipient.name,
            from,
          ),
        ),
    ]);
  }

  // ─── Cobro de planes (solo correo; el WhatsApp lo envía el admin a mano) ──

  async notifyAdminsNewBusiness(
    admins: { name: string; email: string }[],
    data: NewBusinessAlert,
  ): Promise<void> {
    await Promise.all(
      admins.map((admin) =>
        this.safe('aviso de negocio nuevo', () =>
          this.mail.sendNewBusinessAdminEmail(admin.email, admin.name, data),
        ),
      ),
    );
  }

  async notifySubscriptionReminder(
    owner: NotificationRecipient,
    data: SubscriptionReminderData,
  ): Promise<void> {
    await this.safe('recordatorio de vencimiento', () =>
      this.mail.sendSubscriptionReminderEmail(owner.email, owner.name, data),
    );
  }

  async notifyAdminsBillingDigest(
    admins: { name: string; email: string }[],
    items: BillingDigestItem[],
  ): Promise<void> {
    await Promise.all(
      admins.map((admin) =>
        this.safe('resumen de cobros', () =>
          this.mail.sendBillingDigestEmail(admin.email, admin.name, items),
        ),
      ),
    );
  }

  private wantsWhatsapp(
    client: NotificationRecipient,
    kind: 'reminder' | 'booked' | 'status' | 'message',
  ): boolean {
    return (
      client.whatsappOptIn && !!client.phone && this.whatsapp.canSend(kind)
    );
  }

  private whatsappData(data: AppointmentNotificationData) {
    return {
      to: data.client.phone as string,
      name: data.client.name,
      businessName: data.businessName,
      startTime: data.startTime,
    };
  }

  private async safe(label: string, fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (err) {
      this.logger.warn(`No se pudo enviar ${label}: ${errorMessage(err)}`);
    }
  }
}
