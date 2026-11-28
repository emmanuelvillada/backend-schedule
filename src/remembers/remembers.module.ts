import { Module } from '@nestjs/common';
import { RemembersService } from './remembers.service';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [NotificationsModule],
  providers: [RemembersService],
})
export class RemembersModule {}
