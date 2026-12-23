// auth/auth.module.ts
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './jwt.strategy';
import { GoogleStrategy } from './google.strategy';
import { StringValue } from 'ms';
import { MailService } from 'src/mail/mail.service';
import { BillingModule } from 'src/billing/billing.module';

@Module({
  imports: [
    BillingModule,
    PassportModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET,
      // Por defecto igual que la cookie (7 días); sin valor, firmar el JWT falla
      signOptions: {
        expiresIn: (process.env.JWT_EXPIRES_IN || '7d') as StringValue,
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy, GoogleStrategy, MailService],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}
