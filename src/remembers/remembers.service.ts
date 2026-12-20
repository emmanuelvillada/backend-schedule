import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

const DEFAULT_LEAD_HOURS = 24;

/**
 * Envía un recordatorio por cita, REMINDER_HOURS_BEFORE horas antes (24 por
 * defecto). El cron corre cada 10 minutos y toma todas las citas futuras que
 * caen dentro de esa ventana y aún no tienen recordatorio, así que una cita
 * reservada con menos anticipación recibe el aviso en el siguiente ciclo.
 */
@Injectable()
export class RemembersService {
  private readonly logger = new Logger(RemembersService.name);
  private readonly leadMs: number;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    config: ConfigService,
  ) {
    const hours = Number(config.get('REMINDER_HOURS_BEFORE'));
    this.leadMs =
      (Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_LEAD_HOURS) *
      60 *
      60_000;
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'appointment-reminders' })
  async sendReminders() {
    // Evita que dos ciclos se pisen en la misma instancia si uno se demora.
    if (this.running) return;
    this.running = true;
    try {
      await this.processReminders();
    } catch (err) {
      this.logger.error('Error procesando recordatorios', err);
    } finally {
      this.running = false;
    }
  }

  private async processReminders() {
    const now = new Date();
    const until = new Date(now.getTime() + this.leadMs);

    const candidates = await this.prisma.appointment.findMany({
      where: {
        notificationSent: false,
        status: { in: ['PENDING', 'CONFIRMED'] },
        startTime: { gt: now, lte: until },
        client: { isActive: true },
      },
      include: {
        client: {
          select: { name: true, email: true, phone: true, whatsappOptIn: true },
        },
        employee: { select: { user: { select: { name: true } } } },
        business: { select: { name: true } },
      },
      orderBy: { startTime: 'asc' },
    });

    let sent = 0;
    for (const appointment of candidates) {
      // El filtro `client: { isActive: true }` ya excluye citas sin cuenta
      // (agendadas a mano por el negocio); esto solo lo hace explícito.
      const client = appointment.client;
      if (!client) continue;

      // "Reclamo" atómico: si hay varias instancias, solo una gana.
      const { count } = await this.prisma.appointment.updateMany({
        where: {
          id: appointment.id,
          notificationSent: false,
          status: { in: ['PENDING', 'CONFIRMED'] },
        },
        data: { notificationSent: true },
      });
      if (count === 0) continue;

      try {
        await this.notifications.sendAppointmentReminder({
          client: {
            name: client.name || 'cliente',
            email: client.email,
            phone: client.phone,
            whatsappOptIn: client.whatsappOptIn,
          },
          businessName: appointment.business.name,
          employeeName: appointment.employee?.user.name,
          startTime: appointment.startTime,
        });
        sent++;
      } catch (err) {
        // Se libera la cita para reintentar en el próximo ciclo.
        await this.prisma.appointment.update({
          where: { id: appointment.id },
          data: { notificationSent: false },
        });
        this.logger.error(
          `Falló el recordatorio de la cita ${appointment.id}`,
          err instanceof Error ? err.stack : err,
        );
      }
    }

    if (sent > 0) this.logger.log(`Recordatorios enviados: ${sent}`);
  }
}
