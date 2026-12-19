import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { formatDateEs } from '../common/utils/date';

export interface WhatsappAppointmentData {
  to: string; // teléfono tal como lo guardó el usuario; se normaliza aquí
  name: string;
  businessName: string;
  startTime: Date;
}

export type WhatsappStatus = 'CONFIRMED' | 'CANCELLED' | 'COMPLETED';

const STATUS_LABELS: Record<WhatsappStatus, string> = {
  CONFIRMED: 'confirmada',
  CANCELLED: 'cancelada',
  COMPLETED: 'completada',
};

/**
 * Cliente mínimo de WhatsApp Cloud API (Meta).
 *
 * Los mensajes iniciados por el negocio SOLO pueden enviarse con plantillas
 * aprobadas en Meta Business Manager. Los nombres de las plantillas se
 * configuran por variables de entorno; si una plantilla no está configurada,
 * ese tipo de mensaje simplemente no se envía por WhatsApp.
 *
 * Si faltan las credenciales, el servicio queda deshabilitado (isEnabled =
 * false) en vez de tumbar el arranque de la app: así el entorno local
 * funciona sin una cuenta de Meta y las notificaciones caen al email.
 */
@Injectable()
export class WhatsappService {
  private readonly logger = new Logger(WhatsappService.name);
  private readonly url: string | null = null;
  private readonly token: string | null = null;
  private readonly language: string;
  private readonly defaultCountryCode: string;
  private readonly templates: {
    reminder?: string;
    booked?: string;
    status?: string;
    message?: string;
  };

  constructor(private readonly config: ConfigService) {
    const version = this.config.get<string>('WHATSAPP_API_VERSION') ?? 'v21.0';
    const phoneNumberId = this.config.get<string>('WHATSAPP_PHONE_NUMBER_ID');
    const token = this.config.get<string>('WHATSAPP_TOKEN');

    if (phoneNumberId && token) {
      this.url = `https://graph.facebook.com/${version}/${phoneNumberId}/messages`;
      this.token = token;
    } else {
      this.logger.warn(
        'WhatsApp deshabilitado: faltan WHATSAPP_PHONE_NUMBER_ID o WHATSAPP_TOKEN.',
      );
    }

    this.language = this.config.get<string>('WHATSAPP_TEMPLATE_LANG') ?? 'es';
    this.defaultCountryCode =
      this.config.get<string>('WHATSAPP_DEFAULT_COUNTRY_CODE') ?? '57';
    this.templates = {
      reminder:
        this.config.get<string>('WHATSAPP_TEMPLATE_REMINDER') ??
        'appointment_reminder',
      booked: this.config.get<string>('WHATSAPP_TEMPLATE_BOOKED') || undefined,
      status: this.config.get<string>('WHATSAPP_TEMPLATE_STATUS') || undefined,
      message:
        this.config.get<string>('WHATSAPP_TEMPLATE_MESSAGE') || undefined,
    };
  }

  get isEnabled(): boolean {
    return this.url !== null;
  }

  canSend(kind: keyof WhatsappService['templates']): boolean {
    return this.isEnabled && !!this.templates[kind];
  }

  // Plantilla: {{1}} nombre, {{2}} negocio, {{3}} fecha
  async sendReminder(data: WhatsappAppointmentData) {
    return this.sendTemplate(data.to, this.templates.reminder, [
      data.name,
      data.businessName,
      formatDateEs(data.startTime),
    ]);
  }

  // Plantilla: {{1}} nombre, {{2}} negocio, {{3}} fecha
  async sendBooked(data: WhatsappAppointmentData) {
    return this.sendTemplate(data.to, this.templates.booked, [
      data.name,
      data.businessName,
      formatDateEs(data.startTime),
    ]);
  }

  // Plantilla: {{1}} nombre, {{2}} negocio, {{3}} fecha, {{4}} estado
  async sendStatus(data: WhatsappAppointmentData, status: WhatsappStatus) {
    return this.sendTemplate(data.to, this.templates.status, [
      data.name,
      data.businessName,
      formatDateEs(data.startTime),
      STATUS_LABELS[status],
    ]);
  }

  // Mensajes de chat sin leer.
  // Plantilla: {{1}} nombre, {{2}} de quién ("Barbería X" o "Ana y 2 más")
  async sendUnreadMessages(to: string, name: string, from: string) {
    return this.sendTemplate(to, this.templates.message, [name, from]);
  }

  /**
   * Deja solo dígitos y antepone el indicativo del país cuando el número
   * viene en formato local (ej. "300 123 4567" → "573001234567").
   * Devuelve null si el resultado no parece un número válido.
   */
  normalizePhone(phone: string): string | null {
    const trimmed = phone.trim();
    let digits = trimmed.replace(/\D/g, '');
    if (!digits) return null;

    if (trimmed.startsWith('00')) {
      digits = digits.slice(2);
    } else if (!trimmed.startsWith('+') && digits.length <= 10) {
      digits = `${this.defaultCountryCode}${digits.replace(/^0+/, '')}`;
    }

    // E.164: máximo 15 dígitos; menos de 8 no es un móvil real.
    return digits.length >= 8 && digits.length <= 15 ? digits : null;
  }

  private async sendTemplate(
    to: string,
    template: string | undefined,
    params: string[],
  ) {
    if (!this.url || !this.token) {
      throw new Error('WhatsApp no está configurado');
    }
    if (!template) {
      throw new Error('Plantilla de WhatsApp no configurada');
    }
    const phone = this.normalizePhone(to);
    if (!phone) {
      throw new Error(`Teléfono inválido para WhatsApp: "${to}"`);
    }

    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: phone,
        type: 'template',
        template: {
          name: template,
          language: { code: this.language },
          components: [
            {
              type: 'body',
              parameters: params.map((text) => ({ type: 'text', text })),
            },
          ],
        },
      }),
      signal: AbortSignal.timeout(10_000), // no dejar colgado el cron si Meta no responde
    });

    const body = (await res.json().catch(() => null)) as {
      error?: { message?: string };
      messages?: { id: string }[];
    } | null;

    if (!res.ok) {
      const detail = body?.error?.message ?? res.statusText;
      this.logger.error(`WhatsApp ${res.status}: ${detail}`);
      throw new Error(`WhatsApp respondió ${res.status}: ${detail}`);
    }

    return body; // incluye el id del mensaje (messages[0].id)
  }
}
