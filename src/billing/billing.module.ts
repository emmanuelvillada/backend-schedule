import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { BillingService } from './billing.service';
import { BillingRemindersService } from './billing-reminders.service';

@Module({
  imports: [NotificationsModule, WhatsappModule],
  providers: [BillingService, BillingRemindersService],
  exports: [BillingService],
})
export class BillingModule {}
