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
  // Detrás del proxy de Cloud Run: usar la IP real del cliente
  // (X-Forwarded-For) para el rate limiting, no la del balanceador.
  app.set('trust proxy', 1);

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
