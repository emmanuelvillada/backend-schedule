import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import { WhatsappWebhookService } from './whatsapp-webhook.service';
import { WhatsappService } from './whatsapp.service';
import { PrismaService } from '../prisma/prisma.service';

const env: Record<string, string> = {
  WHATSAPP_VERIFY_TOKEN: 'verify-me',
  WHATSAPP_APP_SECRET: 'secret',
};
const config = { get: (k: string) => env[k] } as unknown as ConfigService;

describe('WhatsappWebhookService', () => {
  let prisma: {
    user: { findMany: jest.Mock; updateMany: jest.Mock };
  };
  let service: WhatsappWebhookService;

  beforeEach(() => {
    prisma = {
      user: {
        findMany: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    service = new WhatsappWebhookService(
      config,
      prisma as unknown as PrismaService,
      new WhatsappService(config),
    );
  });

  it('responde el challenge solo con el token correcto', () => {
    expect(service.verify('subscribe', 'verify-me', 'abc')).toBe('abc');
    expect(service.verify('subscribe', 'otro', 'abc')).toBeNull();
  });

  it('valida la firma HMAC del body crudo', () => {
    const raw = Buffer.from('{"a":1}');
    const sig =
      'sha256=' + createHmac('sha256', 'secret').update(raw).digest('hex');
    expect(service.isValidSignature(raw, sig)).toBe(true);
    expect(service.isValidSignature(raw, 'sha256=deadbeef')).toBe(false);
    expect(service.isValidSignature(raw, undefined)).toBe(false);
  });

  it('da de baja al usuario que responde "BAJA"', async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: 'u1', phone: '300 123 4567' },
      { id: 'u2', phone: '311 000 0000' },
    ]);

    await service.handle({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    from: '573001234567',
                    type: 'text',
                    text: { body: ' Baja ' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['u1'] } },
      data: { whatsappOptIn: false },
    });
  });

  it('ignora mensajes que no son de baja', async () => {
    await service.handle({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    from: '573001234567',
                    type: 'text',
                    text: { body: 'hola' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });
});
