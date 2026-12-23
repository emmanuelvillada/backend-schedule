import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from 'src/prisma/prisma.service';
import { NotificationsService } from 'src/notifications/notifications.service';
import {
  businessGraceDays,
  graceEndsAt,
} from 'src/business/business-visibility';
import { BillingService } from './billing.service';

const DAY_MS = 24 * 60 * 60_000;

/**
 * Etapas del recordatorio de vencimiento (de mayor a menor):
 *   7 → vence en ≤ 7 días · 3 → ≤ 3 días · 1 → ≤ 1 día
 *   0 → ya venció, sigue visible por la gracia
 *  -1 → terminó la gracia: el negocio dejó de ser visible
 * null = todavía no toca avisar (faltan más de 7 días).
 */
export type ReminderStage = 7 | 3 | 1 | 0 | -1;

export function reminderStage(
  endsAt: Date,
  now: Date,
  graceDays: number = businessGraceDays(),
): ReminderStage | null {
  const msLeft = endsAt.getTime() - now.getTime();
  if (msLeft > 7 * DAY_MS) return null;
  if (msLeft > 3 * DAY_MS) return 7;
  if (msLeft > 1 * DAY_MS) return 3;
  if (msLeft > 0) return 1;
  if (msLeft > -graceDays * DAY_MS) return 0;
  return -1;
}

/**
 * Recuerda a los dueños que su plan está por vencer (correo, con el valor,
 * cómo pagar y el WhatsApp para enviar el comprobante) y le manda al admin
 * un resumen de a quién se le avisó, para que haga el seguimiento.
 *
 * Cada etapa se envía una sola vez por vigencia: `subscriptionReminderStage`
 * guarda la última, y se limpia cuando el admin registra un pago o cambia
 * la fecha. Corre cada hora en horario diurno (hora Colombia).
 */
@Injectable()
export class BillingRemindersService {
  private readonly logger = new Logger(BillingRemindersService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly billing: BillingService,
  ) {}

  @Cron('0 0 9-19 * * *', {
    name: 'subscription-reminders',
    timeZone: 'America/Bogota',
  })
  async run() {
    if (this.running) return;
    this.running = true;
    try {
      await this.sendReminders();
    } catch (err) {
      this.logger.error('Error enviando recordatorios de vencimiento', err);
    } finally {
      this.running = false;
    }
  }

  async sendReminders(now: Date = new Date()) {
    const graceDays = businessGraceDays();
    const candidates = await this.prisma.business.findMany({
      where: {
        isActive: true,
        approvalStatus: 'APPROVED',
        subscriptionEndsAt: {
          lte: new Date(now.getTime() + 7 * DAY_MS),
          // No perseguir negocios vencidos hace mucho.
          gt: new Date(now.getTime() - (graceDays + 7) * DAY_MS),
        },
      },
      select: {
        id: true,
        name: true,
        subscriptionEndsAt: true,
        subscriptionReminderStage: true,
        owner: {
          select: {
            name: true,
            email: true,
            phone: true,
            whatsappOptIn: true,
            isActive: true,
          },
        },
      },
    });

    const settings = this.billing.settings();
    const sent: { businessName: string; stage: ReminderStage; endsAt: Date }[] =
      [];

    for (const business of candidates) {
      const endsAt = business.subscriptionEndsAt as Date;
      const stage = reminderStage(endsAt, now, graceDays);
      const previous = business.subscriptionReminderStage;
      if (stage === null || (previous !== null && stage >= previous)) continue;

      // Reclamo atómico: si otra instancia ya avisó esta etapa, no repetir.
      const { count } = await this.prisma.business.updateMany({
        where: { id: business.id, subscriptionReminderStage: previous },
        data: { subscriptionReminderStage: stage },
      });
      if (count === 0) continue;

      if (business.owner.isActive) {
        await this.notifications.notifySubscriptionReminder(business.owner, {
          businessName: business.name,
          stage,
          endsAt,
          graceEndsAt: graceEndsAt(endsAt),
          ...settings,
        });
      }
      sent.push({ businessName: business.name, stage, endsAt });
    }

    if (sent.length > 0) {
      const admins = await this.billing.activeAdmins();
      await this.notifications.notifyAdminsBillingDigest(admins, sent);
      this.logger.log(`Recordatorios de vencimiento enviados: ${sent.length}`);
    }
    return sent.length;
  }
}
