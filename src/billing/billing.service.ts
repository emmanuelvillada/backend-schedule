import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/prisma/prisma.service';
import { NotificationsService } from 'src/notifications/notifications.service';
import { WhatsappService } from 'src/whatsapp/whatsapp.service';
import {
  BusinessAccessFields,
  businessGraceDays,
  isBusinessOperational,
  subscriptionStatus,
} from 'src/business/business-visibility';

/**
 * Cobro manual de los planes (sin pagos en línea por ahora): el dueño paga
 * por transferencia/Nequi/etc., envía el comprobante por WhatsApp y el admin
 * registra el pago, que extiende la vigencia. Configuración (opcional):
 * - BILLING_MONTHLY_PRICE: valor del mes en pesos
 * - BILLING_PAYMENT_INSTRUCTIONS: cómo pagar (ej. "Nequi 300... a nombre de ...")
 * - BILLING_WHATSAPP: número del admin para recibir comprobantes
 * - BUSINESS_GRACE_DAYS: días que sigue visible después de vencer (3)
 */
export interface BillingSettings {
  monthlyPrice: number | null;
  paymentInstructions: string | null;
  contactWhatsapp: string | null;
  graceDays: number;
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly whatsapp: WhatsappService,
    private readonly config: ConfigService,
  ) {}

  settings(): BillingSettings {
    const price = Number(this.config.get('BILLING_MONTHLY_PRICE'));
    // En el .env, "\n" (literal) marca un salto de línea.
    const instructions = (
      this.config.get<string>('BILLING_PAYMENT_INSTRUCTIONS') ?? ''
    )
      .replace(/\\n/g, '\n')
      .trim();
    const contact = (this.config.get<string>('BILLING_WHATSAPP') ?? '').trim();
    return {
      monthlyPrice: Number.isInteger(price) && price > 0 ? price : null,
      paymentInstructions: instructions || null,
      contactWhatsapp: contact ? this.whatsapp.normalizePhone(contact) : null,
      graceDays: businessGraceDays(),
    };
  }

  /** Número para escribirle al negocio por WhatsApp (dueño, o el del negocio). */
  contactPhone(ownerPhone?: string | null, businessPhone?: string | null) {
    for (const phone of [ownerPhone, businessPhone]) {
      const normalized = phone ? this.whatsapp.normalizePhone(phone) : null;
      if (normalized) return normalized;
    }
    return null;
  }

  /** Estado del plan + cómo pagar, para el panel del dueño. */
  ownerView(
    business: BusinessAccessFields & { approvalStatus: string },
    now: Date = new Date(),
  ) {
    const { monthlyPrice, paymentInstructions, contactWhatsapp, graceDays } =
      this.settings();
    return {
      ...subscriptionStatus(business.subscriptionEndsAt, now),
      isOperational: isBusinessOperational(business, now),
      monthlyPrice,
      paymentInstructions,
      contactWhatsapp,
      graceDays,
    };
  }

  async activeAdmins() {
    return this.prisma.user.findMany({
      where: { role: 'ADMIN', isActive: true },
      select: { name: true, email: true },
    });
  }

  /** Avisa a los admins que hay un negocio nuevo por revisar. Nunca lanza. */
  async notifyNewBusiness(businessId: string): Promise<void> {
    try {
      const business = await this.prisma.business.findUnique({
        where: { id: businessId },
        select: {
          name: true,
          phone: true,
          owner: { select: { name: true, email: true, phone: true } },
        },
      });
      if (!business) return;
      const admins = await this.activeAdmins();
      await this.notifications.notifyAdminsNewBusiness(admins, {
        businessName: business.name,
        ownerName: business.owner.name,
        ownerEmail: business.owner.email,
        phone: business.owner.phone ?? business.phone,
      });
    } catch (err) {
      this.logger.warn(
        `No se pudo avisar del negocio nuevo ${businessId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
