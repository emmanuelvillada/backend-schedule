import { Module } from '@nestjs/common';
import { BusinessService } from './business.service';
import { BusinessController } from './business.controller';
import { StorageModule } from 'src/storage/storage.module';
import { BillingModule } from 'src/billing/billing.module';

@Module({
  imports: [StorageModule, BillingModule],
  controllers: [BusinessController],
  providers: [BusinessService],
  exports: [BusinessService],
})
export class BusinessModule {}
