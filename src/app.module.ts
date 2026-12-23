import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { UsersModule } from './users/users.module';
import { PrismaModule } from './prisma/prisma.module';
import { BusinessModule } from './business/business.module';
import { APP_GUARD, APP_FILTER } from '@nestjs/core';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { AuthModule } from './auth/auth.module';
import { ServicesModule } from './services/services.module';
import { AppointmentsModule } from './appointments/appointments.module';
import { SchedulesModule } from './schedules/schedules.module';
import { ReviewsModule } from './reviews/reviews.module';
import { EmployeesModule } from './employees/employees.module';
import { PaymentsModule } from './payments/payments.module';
import { AdminModule } from './admin/admin.module';
import { ConfigModule } from '@nestjs/config';
import { MailModule } from './mail/mail.module';
import Joi from 'joi';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { RemembersModule } from './remembers/remembers.module';
import { WhatsappModule } from './whatsapp/whatsapp.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ChatModule } from './chat/chat.module';

@Module({
  imports: [
    UsersModule,
    AuthModule,
    PrismaModule,
    BusinessModule,
    ServicesModule,
    SchedulesModule,
    AppointmentsModule,
    ReviewsModule,
    EmployeesModule,
    PaymentsModule,
    AdminModule,
    MailModule,
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object({
        JWT_SECRET: Joi.string().required(),
        RESEND_API_KEY: Joi.string().required(),
        MAIL_FROM: Joi.string().required(),
        FRONTEND_URL: Joi.string().required(),
        // WhatsApp Cloud API (opcional: sin credenciales se usa solo email)
        WHATSAPP_API_VERSION: Joi.string().default('v21.0'),
        WHATSAPP_PHONE_NUMBER_ID: Joi.string().optional().allow(''),
        WHATSAPP_TOKEN: Joi.string().optional().allow(''),
        WHATSAPP_APP_SECRET: Joi.string().optional().allow(''),
        WHATSAPP_VERIFY_TOKEN: Joi.string().optional().allow(''),
        WHATSAPP_TEMPLATE_LANG: Joi.string().default('es'),
        WHATSAPP_TEMPLATE_REMINDER: Joi.string().default(
          'appointment_reminder',
        ),
        WHATSAPP_TEMPLATE_BOOKED: Joi.string().optional().allow(''),
        WHATSAPP_TEMPLATE_STATUS: Joi.string().optional().allow(''),
        WHATSAPP_TEMPLATE_MESSAGE: Joi.string().optional().allow(''),
        WHATSAPP_DEFAULT_COUNTRY_CODE: Joi.string()
          .pattern(/^\d{1,3}$/)
          .default('57'),
        REMINDER_HOURS_BEFORE: Joi.number().positive().default(24),
        // Cobro manual de planes (ver src/billing/billing.service.ts).
        BUSINESS_TRIAL_DAYS: Joi.number().integer().positive().default(30),
        BUSINESS_GRACE_DAYS: Joi.number().integer().min(0).default(3),
        BILLING_MONTHLY_PRICE: Joi.number()
          .integer()
          .min(0)
          .empty('')
          .optional(),
        BILLING_PAYMENT_INSTRUCTIONS: Joi.string().optional().allow(''),
        BILLING_WHATSAPP: Joi.string().optional().allow(''),
        CLIENT_CANCEL_MIN_HOURS: Joi.number().min(0).default(0),
        // Topes de reservas por cliente (0 = sin tope).
        MAX_ACTIVE_BOOKINGS_PER_BUSINESS: Joi.number()
          .integer()
          .min(0)
          .default(2),
        MAX_ACTIVE_BOOKINGS_TOTAL: Joi.number().integer().min(0).default(6),
        MAX_BOOKINGS_PER_DAY: Joi.number().integer().min(0).default(10),
        // 'log' imprime los correos en consola en vez de enviarlos
        MAIL_TRANSPORT: Joi.string().valid('resend', 'log').default('resend'),
        // Cookie de sesión: 'none' solo si front y back están en sitios
        // distintos (requiere HTTPS). Ver docs/despliegue.md.
        COOKIE_SAMESITE: Joi.string()
          .valid('lax', 'strict', 'none')
          .default('lax'),
        COOKIE_DOMAIN: Joi.string().optional().allow(''),
        // Proxies delante de la app: 1 = Cloud Run; 2 = Vercel → Cloud Run
        TRUST_PROXY_HOPS: Joi.number().integer().min(0).default(1),
      }),
      validationOptions: { allowUnknown: true },
    }),
    // Límite general por IP; las rutas sensibles (login, registro, reservas…)
    // lo endurecen con @Throttle y los webhooks lo saltan con @SkipThrottle.
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 120 }]),
    ScheduleModule.forRoot(),
    RemembersModule,
    NotificationsModule,
    WhatsappModule,
    ChatModule,
  ],
  controllers: [AppController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard, // Guard global
    },
    {
      // Sin este guard los decoradores @Throttle no tienen ningún efecto.
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter, // Filtro global de excepciones
    },
  ],
})
export class AppModule {}
