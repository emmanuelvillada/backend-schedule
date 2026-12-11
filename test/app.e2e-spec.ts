import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHmac } from 'crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PrismaService } from '../src/prisma/prisma.service';

// Prisma simulado: los e2e verifican el cableado HTTP (prefijo, guards,
// validación, rate limiting, webhooks) sin necesitar una base de datos.
const prismaMock = {
  $connect: jest.fn(),
  $disconnect: jest.fn(),
  user: {
    findUnique: jest.fn().mockResolvedValue(null),
    findMany: jest.fn().mockResolvedValue([]),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  },
};

describe('App (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>({
      rawBody: true,
      logger: false,
    });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  it('GET /api responde el health check', async () => {
    const res = await http().get('/api').expect(200);
    expect(res.body.status).toBe('ok');
  });

  it('las rutas privadas exigen autenticación', async () => {
    await http().get('/api/users/me').expect(401);
  });

  it('valida el body con class-validator', async () => {
    await http()
      .post('/api/auth/forgot-password')
      .send({ email: 'no-es-un-email' })
      .expect(400);
  });

  it.each(['ADMIN', 'EMPLOYEE'])(
    'no permite registrarse con el rol %s',
    async (role) => {
      const res = await http()
        .post('/api/auth/register')
        .send({ email: 'x@test.com', password: 'secreto123', name: 'X', role })
        .expect(400);
      expect(JSON.stringify(res.body)).toContain('CLIENT o BUSINESS_OWNER');
    },
  );

  it('pasar a dueño de negocio exige sesión', async () => {
    await http()
      .post('/api/auth/become-business-owner')
      .send({ name: 'Mi negocio', description: 'Desc', category: 'SPA' })
      .expect(401);
  });

  it('rechaza campos no permitidos (forbidNonWhitelisted)', async () => {
    await http()
      .post('/api/auth/forgot-password')
      .send({ email: 'a@b.com', admin: true })
      .expect(400);
  });

  describe('webhook de WhatsApp', () => {
    it('responde el challenge de verificación de Meta', async () => {
      const res = await http()
        .get('/api/whatsapp/webhook')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': 'e2e-verify',
          'hub.challenge': '12345',
        })
        .expect(200);
      expect(res.text).toBe('12345');
    });

    it('rechaza un token de verificación incorrecto', async () => {
      await http()
        .get('/api/whatsapp/webhook')
        .query({
          'hub.mode': 'subscribe',
          'hub.verify_token': 'otro',
          'hub.challenge': '1',
        })
        .expect(403);
    });

    it('rechaza eventos sin firma válida', async () => {
      await http()
        .post('/api/whatsapp/webhook')
        .set('X-Hub-Signature-256', 'sha256=deadbeef')
        .send({ entry: [] })
        .expect(403);
    });

    it('acepta eventos firmados con el App Secret', async () => {
      const body = JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [],
      });
      const signature =
        'sha256=' +
        createHmac('sha256', 'e2e-app-secret').update(body).digest('hex');

      await http()
        .post('/api/whatsapp/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', signature)
        .send(body)
        .expect(200);
    });
  });

  // Va al final: agota el cupo de login de esta IP.
  it('aplica rate limiting al login (5 intentos por minuto)', async () => {
    const attempt = () =>
      http()
        .post('/api/auth/login')
        .send({ email: 'nadie@example.com', password: 'x' });

    for (let i = 0; i < 5; i++) {
      await attempt().expect(401);
    }
    await attempt().expect(429);
  });
});
