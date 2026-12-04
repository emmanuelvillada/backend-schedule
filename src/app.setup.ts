import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';

/**
 * Configuración HTTP compartida entre main.ts y los tests e2e, para que los
 * tests ejerciten exactamente lo mismo que producción (prefijo, CORS,
 * validación, cookies, proxy).
 */
export function configureApp(app: NestExpressApplication) {
  // Cuántos proxies hay delante (Cloud Run = 1; Vercel rewrite + Cloud Run
  // = 2), para que req.ip sea la IP real del cliente y el rate limiting no
  // trate a todos los usuarios como una sola IP.
  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 1));

  app.use(cookieParser());

  const allowedOrigins = app
    .get(ConfigService)
    .get<string>('FRONTEND_URL', 'http://localhost:5173')
    .split(',')
    .map((url) => url.trim());

  app.enableCors({
    origin: (origin: string | undefined, callback) => {
      // permite requests sin origin (Postman, curl, apps móviles)
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error('No permitido por CORS'));
      }
    },
    credentials: true,
  });

  app.setGlobalPrefix('api');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  return app;
}
