import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';

export interface SendEmailOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
}
export interface ReminderEmailData {
  to: string;
  name: string;
  startTime: Date;
  employeeName?: string;
  businessName?: string;
}

export interface NewBusinessAlert {
  businessName: string;
  ownerName: string;
  ownerEmail: string;
  phone?: string | null;
}

export interface SubscriptionReminderData {
  businessName: string;
  /** 7, 3, 1 = días antes · 0 = venció (gracia) · -1 = dejó de ser visible */
  stage: number;
  endsAt: Date;
  graceEndsAt: Date;
  monthlyPrice: number | null;
  paymentInstructions: string | null;
  contactWhatsapp: string | null;
}

export interface BillingDigestItem {
  businessName: string;
  stage: number;
  endsAt: Date;
}

const formatCop = (amount: number) =>
  new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0,
  }).format(amount);

// Escapa caracteres especiales de HTML para evitar HTML/Script injection
// cuando interpolamos datos del usuario dentro de las plantillas.
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Las fechas terminan en "a. m."/"p. m.": no agregar otro punto.
const endSentence = (s: string) => (s.endsWith('.') ? s : `${s}.`);

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly resend: Resend;
  private readonly mailFrom: string;
  private readonly frontendUrl: string;
  // 'log' = no envía nada, solo imprime el correo en consola (desarrollo).
  private readonly logOnly: boolean;

  constructor(private readonly configService: ConfigService) {
    this.logOnly = this.configService.get<string>('MAIL_TRANSPORT') === 'log';

    const apiKey = this.configService.get<string>('RESEND_API_KEY');

    if (!apiKey) {
      throw new Error('RESEND_API_KEY no está configurada.');
    }

    this.mailFrom =
      this.configService.get<string>('MAIL_FROM') ??
      'AgendaYa <noreply@agendayacol.com>';

    this.frontendUrl = this.configService.get<string>('FRONTEND_URL') ?? '';

    if (!this.frontendUrl) {
      this.logger.warn(
        'FRONTEND_URL no está configurada, los enlaces de los correos quedarán incompletos.',
      );
    }

    this.resend = new Resend(apiKey);
  }

  async sendEmail(options: SendEmailOptions) {
    if (this.logOnly) {
      this.logger.log(
        `[MAIL_TRANSPORT=log] Para: ${options.to} | Asunto: ${options.subject}\n${options.text ?? options.html}`,
      );
      return { id: 'logged' };
    }

    try {
      const { data, error } = await this.resend.emails.send({
        from: this.mailFrom,
        to: options.to,
        subject: options.subject,
        text: options.text,
        html: options.html,
      });

      if (error) {
        this.logger.error(
          `Error de Resend al enviar a ${options.to}: ${error.message}`,
          error,
        );
        throw new InternalServerErrorException(
          'No fue posible enviar el correo.',
        );
      }

      this.logger.log(`Correo enviado correctamente a ${options.to}`);

      return data;
    } catch (error) {
      // Si ya es la excepción que lanzamos arriba, la dejamos pasar tal cual
      // para no perder el mensaje ni envolverla dos veces.
      if (error instanceof InternalServerErrorException) {
        throw error;
      }

      this.logger.error(
        `Error inesperado al enviar correo a ${options.to}`,
        error instanceof Error ? error.stack : error,
      );

      throw new InternalServerErrorException(
        'Ocurrió un error al enviar el correo.',
      );
    }
  }

  async sendVerificationEmail(email: string, token: string) {
    const url = `${this.frontendUrl}/verify-email?token=${encodeURIComponent(
      token,
    )}`;

    return this.sendEmail({
      to: email,
      subject: 'Verifica tu cuenta',
      html: this.buildLayout(`
        <h2>Bienvenido</h2>
        <p>Gracias por registrarte.</p>
        <p>Haz clic en el siguiente enlace para verificar tu cuenta:</p>
        <p><a href="${url}">Verificar cuenta</a></p>
      `),
      text: `Bienvenido. Verifica tu cuenta en el siguiente enlace: ${url}`,
    });
  }

  async sendResetPasswordEmail(email: string, token: string) {
    const url = `${this.frontendUrl}/reset-password?token=${encodeURIComponent(
      token,
    )}`;

    return this.sendEmail({
      to: email,
      subject: 'Recuperación de contraseña',
      html: this.buildLayout(`
        <h2>Recuperación de contraseña</h2>
        <p>Haz clic en el siguiente enlace para cambiar tu contraseña:</p>
        <p><a href="${url}">Cambiar contraseña</a></p>
      `),
      text: `Recuperación de contraseña. Cambia tu contraseña en el siguiente enlace: ${url}`,
    });
  }

  async sendEmployeeInviteEmail(
    email: string,
    name: string,
    businessName: string,
    token: string,
  ) {
    const safeName = escapeHtml(name);
    const safeBusinessName = escapeHtml(businessName);
    const url = `${this.frontendUrl}/reset-password?token=${encodeURIComponent(
      token,
    )}`;

    return this.sendEmail({
      to: email,
      subject: `Te sumaron como empleado de ${businessName}`,
      html: this.buildLayout(`
        <h2>Hola ${safeName}</h2>
        <p>Te agregaron como empleado de <strong>${safeBusinessName}</strong> en AgendaYa.</p>
        <p>Haz clic en el siguiente enlace para definir tu contraseña y acceder a tu cuenta:</p>
        <p><a href="${url}">Definir contraseña</a></p>
      `),
      text: `Hola ${name}. Te agregaron como empleado de ${businessName} en AgendaYa. Define tu contraseña en el siguiente enlace: ${url}`,
    });
  }

  async sendWelcomeEmail(email: string, name: string) {
    const safeName = escapeHtml(name);

    return this.sendEmail({
      to: email,
      subject: 'Bienvenido a AgendaYa',
      html: this.buildLayout(`
        <h2>Hola ${safeName}</h2>
        <p>Tu cuenta fue creada correctamente.</p>
        <p>Esperamos que disfrutes la aplicación.</p>
      `),
      text: `Hola ${safeName}. Tu cuenta fue creada correctamente. Esperamos que disfrutes la aplicación.`,
    });
  }

  async sendAppointmentConfirmationEmail(
    email: string,
    clientName: string,
    businessName: string,
    startTime: Date,
  ) {
    const safeName = escapeHtml(clientName);
    const safeBusiness = escapeHtml(businessName);
    const dateLabel = this.formatDateEs(startTime);

    return this.sendEmail({
      to: email,
      subject: `Cita confirmada en ${businessName}`,
      html: this.buildLayout(`
        <h2>Hola ${safeName}</h2>
        <p>Tu cita en <strong>${safeBusiness}</strong> quedó agendada para el ${endSentence(dateLabel)}</p>
        <p>Te avisaremos por acá si algo cambia.</p>
      `),
      text: `Hola ${clientName}. Tu cita en ${businessName} quedó agendada para el ${endSentence(dateLabel)}`,
    });
  }

  async sendNewBookingOwnerEmail(
    email: string,
    ownerName: string,
    businessName: string,
    clientName: string,
    startTime: Date,
  ) {
    const safeOwner = escapeHtml(ownerName);
    const safeClient = escapeHtml(clientName);
    const dateLabel = this.formatDateEs(startTime);

    return this.sendEmail({
      to: email,
      subject: `Nueva cita en ${businessName}`,
      html: this.buildLayout(`
        <h2>Hola ${safeOwner}</h2>
        <p><strong>${safeClient}</strong> reservó una cita en ${businessName} para el ${endSentence(dateLabel)}</p>
      `),
      text: `Hola ${ownerName}. ${clientName} reservó una cita en ${businessName} para el ${endSentence(dateLabel)}`,
    });
  }

  // Aviso agrupado de mensajes de chat sin leer (uno por "racha" sin leer).
  async sendUnreadMessagesEmail(email: string, name: string, from: string) {
    const siteUrl = this.frontendUrl.split(',')[0]?.trim() ?? '';
    const url = `${siteUrl}/mensajes`;
    const safeName = escapeHtml(name);
    const safeFrom = escapeHtml(from);

    return this.sendEmail({
      to: email,
      subject: `Tienes mensajes nuevos de ${from}`,
      html: this.buildLayout(`
        <h2>Hola ${safeName}</h2>
        <p>Tienes mensajes sin leer de <strong>${safeFrom}</strong> en AgendaYa.</p>
        <p><a href="${url}">Ver mensajes</a></p>
      `),
      text: `Hola ${name}. Tienes mensajes sin leer de ${from} en AgendaYa. Míralos en ${url}`,
    });
  }

  async sendAppointmentRescheduledEmail(
    email: string,
    clientName: string,
    businessName: string,
    previousStart: Date,
    startTime: Date,
    employeeName?: string,
  ) {
    const safeName = escapeHtml(clientName);
    const safeBusiness = escapeHtml(businessName);
    const before = this.formatDateEs(previousStart);
    const after = this.formatDateEs(startTime);
    const withWho = employeeName ? ` con ${employeeName}` : '';

    return this.sendEmail({
      to: email,
      subject: `Tu cita en ${businessName} cambió de horario`,
      html: this.buildLayout(`
        <h2>Hola ${safeName}</h2>
        <p><strong>${safeBusiness}</strong> movió tu cita del ${before} al <strong>${after}</strong>${escapeHtml(withWho)}.</p>
        <p>Si el nuevo horario no te sirve, puedes cancelarla desde tu cuenta o contactar al negocio.</p>
      `),
      text: `Hola ${clientName}. ${businessName} movió tu cita del ${before} al ${endSentence(`${after}${withWho}`)} Si el nuevo horario no te sirve, puedes cancelarla desde tu cuenta o contactar al negocio.`,
    });
  }

  async sendAppointmentStatusEmail(
    email: string,
    clientName: string,
    businessName: string,
    status: 'CONFIRMED' | 'CANCELLED' | 'COMPLETED',
    startTime: Date,
  ) {
    const safeName = escapeHtml(clientName);
    const safeBusiness = escapeHtml(businessName);
    const dateLabel = this.formatDateEs(startTime);
    const statusLabels: Record<typeof status, string> = {
      CONFIRMED: 'confirmada',
      CANCELLED: 'cancelada',
      COMPLETED: 'completada',
    };
    const statusLabel = statusLabels[status];

    return this.sendEmail({
      to: email,
      subject: `Tu cita en ${businessName} fue ${statusLabel}`,
      html: this.buildLayout(`
        <h2>Hola ${safeName}</h2>
        <p>Tu cita en <strong>${safeBusiness}</strong> del ${dateLabel} fue <strong>${statusLabel}</strong>.</p>
      `),
      text: `Hola ${clientName}. Tu cita en ${businessName} del ${dateLabel} fue ${statusLabel}.`,
    });
  }

  async sendReminder({
    to,
    name,
    startTime,
    employeeName,
    businessName,
  }: ReminderEmailData) {
    // dateLabel ya incluye la hora en zona de Bogotá; no usar getHours()
    // porque el servidor corre en UTC.
    const dateLabel = this.formatDateEs(startTime);
    const withWhom = employeeName ? ` con ${employeeName}` : '';
    const where = businessName ? ` en ${businessName}` : '';
    const withWhomHtml = employeeName
      ? ` con <strong>${escapeHtml(employeeName)}</strong>`
      : '';
    const whereHtml = businessName
      ? ` en <strong>${escapeHtml(businessName)}</strong>`
      : '';

    return this.sendEmail({
      to,
      subject: businessName
        ? `Recordatorio: tu cita en ${businessName}`
        : 'Recordatorio de cita',
      html: this.buildLayout(`
        <h2>Hola ${escapeHtml(name)}</h2>
        <p>Te recordamos que tienes una cita${withWhomHtml}${whereHtml} el ${endSentence(dateLabel)}</p>
        <p>Si no puedes asistir, cancélala desde la aplicación para liberar el horario.</p>
      `),
      text: `Hola ${name}. Te recordamos que tienes una cita${withWhom}${where} el ${endSentence(dateLabel)} Si no puedes asistir, cancélala desde la aplicación.`,
    });
  }

  // ─── Cobro de planes (manual, por WhatsApp) ───────────────────────

  async sendNewBusinessAdminEmail(
    email: string,
    adminName: string,
    data: NewBusinessAlert,
  ) {
    const url = `${this.siteUrl()}/admin`;
    const contact = [data.ownerEmail, data.phone].filter(Boolean).join(' · ');
    return this.sendEmail({
      to: email,
      subject: `Nuevo negocio por revisar: ${data.businessName}`,
      html: this.buildLayout(`
        <h2>Hola ${escapeHtml(adminName)}</h2>
        <p><strong>${escapeHtml(data.businessName)}</strong> se registró y está esperando tu aprobación.</p>
        <p>Dueño: ${escapeHtml(data.ownerName)} (${escapeHtml(contact)})</p>
        <p><a href="${url}">Revisar en el panel de administración</a></p>
      `),
      text: `Hola ${adminName}. ${data.businessName} se registró y espera tu aprobación. Dueño: ${data.ownerName} (${contact}). Revísalo en ${url}`,
    });
  }

  async sendSubscriptionReminderEmail(
    email: string,
    ownerName: string,
    data: SubscriptionReminderData,
  ) {
    const business = data.businessName;
    const endLabel = this.formatDayEs(data.endsAt);
    const graceLabel = this.formatDayEs(data.graceEndsAt);

    let subject: string;
    let intro: string;
    switch (data.stage) {
      case 7:
      case 3:
        subject = `Tu plan de ${business} vence pronto`;
        intro = `El plan de <strong>${escapeHtml(business)}</strong> vence el ${endLabel}.`;
        break;
      case 1:
        subject = `Tu plan de ${business} vence mañana`;
        intro = `El plan de <strong>${escapeHtml(business)}</strong> vence el ${endLabel}. Renuévalo para no dejar de recibir reservas.`;
        break;
      case 0:
        subject = `Tu plan de ${business} venció`;
        intro = `El plan de <strong>${escapeHtml(business)}</strong> venció el ${endLabel}. Tu negocio seguirá visible hasta el ${graceLabel}; después dejará de aparecer a los clientes.`;
        break;
      default:
        subject = `${business} ya no está visible para tus clientes`;
        intro = `Como el plan de <strong>${escapeHtml(business)}</strong> no se renovó, tu negocio dejó de aparecer a los clientes. Tu información y tus citas siguen guardadas: al renovar vuelve a aparecer de inmediato.`;
    }

    const lines: string[] = [];
    if (data.monthlyPrice) {
      lines.push(
        `<p>Valor del mes: <strong>${formatCop(data.monthlyPrice)}</strong></p>`,
      );
    }
    if (data.paymentInstructions) {
      lines.push(
        `<p><strong>Cómo pagar:</strong><br>${escapeHtml(data.paymentInstructions).replace(/\n/g, '<br>')}</p>`,
      );
    }
    if (data.contactWhatsapp) {
      const text = encodeURIComponent(
        `Hola, envío el comprobante de pago del plan de ${business}.`,
      );
      lines.push(
        `<p><a href="https://wa.me/${data.contactWhatsapp}?text=${text}">Enviar el comprobante por WhatsApp</a></p>`,
      );
    } else {
      lines.push('<p>Responde a este correo con tu comprobante de pago.</p>');
    }

    const plain = (html: string) =>
      html
        .replace(/<br>/g, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');

    return this.sendEmail({
      to: email,
      subject,
      html: this.buildLayout(`
        <h2>Hola ${escapeHtml(ownerName)}</h2>
        <p>${intro}</p>
        ${lines.join('\n')}
      `),
      text: plain(
        [`Hola ${ownerName}.`, intro, ...lines].join('\n\n') +
          (data.contactWhatsapp
            ? `\nWhatsApp: https://wa.me/${data.contactWhatsapp}`
            : ''),
      ),
    });
  }

  async sendBillingDigestEmail(
    email: string,
    adminName: string,
    items: BillingDigestItem[],
  ) {
    const describe = (item: BillingDigestItem) => {
      const day = this.formatDayEs(item.endsAt);
      if (item.stage > 0) return `vence el ${day}`;
      if (item.stage === 0) return `venció el ${day} (en días de gracia)`;
      return `venció el ${day} y ya no está visible`;
    };
    const url = `${this.siteUrl()}/admin`;

    return this.sendEmail({
      to: email,
      subject: `Cobros: ${items.length} negocio${items.length === 1 ? '' : 's'} por renovar`,
      html: this.buildLayout(`
        <h2>Hola ${escapeHtml(adminName)}</h2>
        <p>Hoy les recordamos el pago a estos negocios:</p>
        <ul>
          ${items.map((i) => `<li><strong>${escapeHtml(i.businessName)}</strong>: ${describe(i)}</li>`).join('')}
        </ul>
        <p><a href="${url}">Escribirles por WhatsApp desde el panel</a></p>
      `),
      text: `Hola ${adminName}. Negocios por renovar:\n${items
        .map((i) => `- ${i.businessName}: ${describe(i)}`)
        .join('\n')}\n\nPanel: ${url}`,
    });
  }

  //utils

  private siteUrl(): string {
    return this.frontendUrl.split(',')[0]?.trim() ?? '';
  }

  // Solo el día ("viernes, 25 de diciembre de 2026"), hora de Colombia.
  private formatDayEs(date: Date): string {
    return new Intl.DateTimeFormat('es-CO', {
      dateStyle: 'full',
      timeZone: 'America/Bogota',
    }).format(date);
  }

  private formatDateEs(date: Date): string {
    return new Intl.DateTimeFormat('es-CO', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: 'America/Bogota',
    }).format(date);
  }

  // Punto único para envolver el contenido de cada correo.
  // Si luego quieres agregar header/footer/estilos comunes, solo tocas aquí.
  // Marco común de todos los correos: logo de AgendaYa arriba y pie con el
  // dominio. El logo se sirve desde el frontend (public/brand).
  private buildLayout(content: string): string {
    const siteUrl = this.frontendUrl.split(',')[0]?.trim() ?? '';
    const logo = siteUrl
      ? `<a href="${siteUrl}"><img src="${siteUrl}/brand/agendaya-logo.png" alt="AgendaYa" width="160" height="39" style="display: block; border: 0;" /></a>`
      : '<strong style="font-size: 20px; color: #0B1F4D;">AgendaYa</strong>';
    return `
      <div style="font-family: sans-serif; line-height: 1.5; color: #222; max-width: 560px; margin: 0 auto;">
        <div style="padding: 16px 0; border-bottom: 1px solid #e5e7eb; margin-bottom: 16px;">${logo}</div>
        ${content}
        <p style="margin-top: 32px; padding-top: 16px; border-top: 1px solid #e5e7eb; font-size: 12px; color: #6b7280;">
          AgendaYa · agendayacol.com
        </p>
      </div>
    `;
  }
}
