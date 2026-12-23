import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MailService } from './mail.service';

describe('MailService', () => {
  let service: MailService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MailService,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'RESEND_API_KEY' ? 'test-api-key' : undefined,
          },
        },
      ],
    }).compile();

    service = module.get<MailService>(MailService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('recordatorio de vencimiento del plan', () => {
    const base = {
      businessName: 'Barbería <El Mono>',
      endsAt: new Date('2026-12-25T05:00:00Z'),
      graceEndsAt: new Date('2026-12-28T05:00:00Z'),
      monthlyPrice: 50000,
      paymentInstructions: 'Nequi 3001234567\nA nombre de Ana',
      contactWhatsapp: '573009998877',
    };
    let send: jest.SpyInstance;

    beforeEach(() => {
      send = jest
        .spyOn(service, 'sendEmail')
        .mockResolvedValue({ id: 'x' } as never);
    });

    const sent = () =>
      send.mock.calls[0][0] as { subject: string; html: string; text: string };

    it('incluye valor, cómo pagar y el WhatsApp para el comprobante', async () => {
      await service.sendSubscriptionReminderEmail('o@x.com', 'Ana', {
        ...base,
        stage: 3,
      });
      const { subject, html, text } = sent();
      expect(subject).toBe('Tu plan de Barbería <El Mono> vence pronto');
      expect(html).toContain('Barbería &lt;El Mono&gt;');
      expect(html).not.toContain('<El Mono>');
      expect(html).toMatch(/50\.000/);
      expect(html).toContain('Nequi 3001234567<br>A nombre de Ana');
      expect(html).toContain('https://wa.me/573009998877?text=');
      expect(text).toContain('Nequi 3001234567\nA nombre de Ana');
      expect(text).not.toMatch(/<[a-z]/);
    });

    it('venció: avisa hasta cuándo sigue visible', async () => {
      await service.sendSubscriptionReminderEmail('o@x.com', 'Ana', {
        ...base,
        stage: 0,
      });
      expect(sent().subject).toContain('venció');
      expect(sent().html).toContain('seguirá visible hasta el');
    });

    it('sin WhatsApp configurado pide responder el correo', async () => {
      await service.sendSubscriptionReminderEmail('o@x.com', 'Ana', {
        ...base,
        stage: -1,
        contactWhatsapp: null,
        monthlyPrice: null,
      });
      expect(sent().subject).toContain('ya no está visible');
      expect(sent().html).toContain('Responde a este correo');
      expect(sent().html).not.toContain('wa.me');
    });
  });
});
