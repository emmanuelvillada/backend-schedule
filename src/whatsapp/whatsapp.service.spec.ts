import { ConfigService } from '@nestjs/config';
import { WhatsappService } from './whatsapp.service';

const makeService = (env: Record<string, string | undefined> = {}) =>
  new WhatsappService({
    get: (key: string) => env[key],
  } as unknown as ConfigService);

const CONFIGURED = {
  WHATSAPP_PHONE_NUMBER_ID: '123',
  WHATSAPP_TOKEN: 'tok',
};

describe('WhatsappService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('queda deshabilitado sin credenciales (no tumba el arranque)', () => {
    const service = makeService();
    expect(service.isEnabled).toBe(false);
    expect(service.canSend('reminder')).toBe(false);
  });

  it('solo puede enviar los tipos con plantilla configurada', () => {
    const service = makeService({
      ...CONFIGURED,
      WHATSAPP_TEMPLATE_STATUS: 'appointment_status',
    });
    expect(service.canSend('reminder')).toBe(true); // tiene valor por defecto
    expect(service.canSend('status')).toBe(true);
    expect(service.canSend('booked')).toBe(false);
  });

  describe('normalizePhone', () => {
    const service = makeService();

    it.each([
      ['300 123 4567', '573001234567'],
      ['(300) 123-4567', '573001234567'],
      ['+57 300 123 4567', '573001234567'],
      ['0057 300 123 4567', '573001234567'],
      ['+1 (415) 555-2671', '14155552671'],
    ])('%s → %s', (input, expected) => {
      expect(service.normalizePhone(input)).toBe(expected);
    });

    it('rechaza números inválidos', () => {
      expect(service.normalizePhone('abc')).toBeNull();
      expect(service.normalizePhone('+12')).toBeNull();
    });
  });

  it('envía la plantilla de recordatorio a la Graph API', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), {
        status: 200,
      }),
    );
    const service = makeService(CONFIGURED);

    await service.sendReminder({
      to: '300 123 4567',
      name: 'Ana',
      businessName: 'Barbería X',
      startTime: new Date('2026-12-01T15:00:00Z'),
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v21.0/123/messages');
    const body = JSON.parse(init!.body as string);
    expect(body.to).toBe('573001234567');
    expect(body.template.name).toBe('appointment_reminder');
    expect(body.template.components[0].parameters).toHaveLength(3);
  });

  it('lanza un error con el detalle cuando Meta responde con error', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'Invalid token' } }), {
        status: 401,
      }),
    );
    const service = makeService(CONFIGURED);

    await expect(
      service.sendReminder({
        to: '3001234567',
        name: 'Ana',
        businessName: 'X',
        startTime: new Date(),
      }),
    ).rejects.toThrow('Invalid token');
  });
});
