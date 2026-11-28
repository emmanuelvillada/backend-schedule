import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsappService } from './whatsapp.service';

// Palabras con las que el cliente pide dejar de recibir mensajes.
// Meta exige respetar estas solicitudes de baja.
const OPT_OUT_KEYWORDS = new Set([
  'baja',
  'stop',
  'parar',
  'detener',
  'cancelar suscripcion',
  'no mas mensajes',
]);

// Forma (parcial) del payload que envía Meta. Solo tipamos lo que usamos.
export interface WhatsappWebhookPayload {
  object?: string;
  entry?: {
    changes?: {
      field?: string;
      value?: {
        messages?: {
          from: string;
          type: string;
          text?: { body: string };
          button?: { text: string };
        }[];
        statuses?: {
          id: string;
          status: string;
          recipient_id: string;
          errors?: { code: number; title: string }[];
        }[];
      };
    }[];
  }[];
}

@Injectable()
export class WhatsappWebhookService {
  private readonly logger = new Logger(WhatsappWebhookService.name);
  private readonly verifyToken?: string;
  private readonly appSecret?: string;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsappService,
  ) {
    this.verifyToken = config.get<string>('WHATSAPP_VERIFY_TOKEN');
    this.appSecret = config.get<string>('WHATSAPP_APP_SECRET');
  }

  // Handshake inicial de Meta al registrar la URL del webhook.
  verify(mode?: string, token?: string, challenge?: string): string | null {
    if (
      mode === 'subscribe' &&
      this.verifyToken &&
      token === this.verifyToken &&
      challenge
    ) {
      return challenge;
    }
    return null;
  }

  // Meta firma el body crudo con HMAC-SHA256 usando el App Secret.
  isValidSignature(rawBody: Buffer | undefined, header?: string): boolean {
    if (!this.appSecret) {
      this.logger.warn(
        'WHATSAPP_APP_SECRET no configurado: se rechazan los webhooks.',
      );
      return false;
    }
    if (!rawBody || !header?.startsWith('sha256=')) return false;

    const expected = createHmac('sha256', this.appSecret)
      .update(rawBody)
      .digest();
    const received = Buffer.from(header.slice('sha256='.length), 'hex');

    return (
      received.length === expected.length && timingSafeEqual(received, expected)
    );
  }

  async handle(payload: WhatsappWebhookPayload) {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (!value) continue;

        for (const status of value.statuses ?? []) {
          if (status.status === 'failed') {
            const reason = status.errors?.[0]?.title ?? 'desconocido';
            this.logger.warn(
              `Mensaje ${status.id} a ${status.recipient_id} falló: ${reason}`,
            );
          }
        }

        for (const message of value.messages ?? []) {
          const text = message.text?.body ?? message.button?.text ?? '';
          if (this.isOptOut(text)) {
            await this.optOut(message.from);
          }
        }
      }
    }
  }

  private isOptOut(text: string): boolean {
    const normalized = text
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '') // quita tildes
      .trim()
      .toLowerCase();
    return OPT_OUT_KEYWORDS.has(normalized);
  }

  // Los teléfonos se guardan como los escribió el usuario, así que se
  // comparan normalizados. Solo se recorren los usuarios suscritos.
  private async optOut(from: string) {
    const target = this.whatsapp.normalizePhone(`+${from}`);
    if (!target) return;

    const candidates = await this.prisma.user.findMany({
      where: { whatsappOptIn: true, phone: { not: null } },
      select: { id: true, phone: true },
    });
    const ids = candidates
      .filter(
        (u) => u.phone && this.whatsapp.normalizePhone(u.phone) === target,
      )
      .map((u) => u.id);

    if (ids.length === 0) return;

    await this.prisma.user.updateMany({
      where: { id: { in: ids } },
      data: { whatsappOptIn: false },
    });
    this.logger.log(`Baja de WhatsApp aplicada a ${ids.length} usuario(s)`);
  }
}
