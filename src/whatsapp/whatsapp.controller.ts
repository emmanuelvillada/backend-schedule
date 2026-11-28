import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public.decorator';
import {
  WhatsappWebhookService,
  type WhatsappWebhookPayload,
} from './whatsapp-webhook.service';

// Meta llama a estas rutas sin JWT: GET para verificar la URL y POST con
// los eventos (mensajes entrantes y estados de entrega).
@ApiExcludeController()
@SkipThrottle() // Meta reintenta en ráfagas; se autentica por firma
@Controller('whatsapp/webhook')
export class WhatsappController {
  constructor(private readonly webhook: WhatsappWebhookService) {}

  @Public()
  @Get()
  verify(
    @Query('hub.mode') mode?: string,
    @Query('hub.verify_token') token?: string,
    @Query('hub.challenge') challenge?: string,
  ) {
    const result = this.webhook.verify(mode, token, challenge);
    if (result === null) {
      throw new ForbiddenException('Token de verificación inválido');
    }
    return result;
  }

  @Public()
  @Post()
  @HttpCode(200)
  async receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Body() payload: WhatsappWebhookPayload,
  ) {
    if (!this.webhook.isValidSignature(req.rawBody, signature)) {
      throw new ForbiddenException('Firma inválida');
    }
    await this.webhook.handle(payload);
    return { received: true };
  }
}
