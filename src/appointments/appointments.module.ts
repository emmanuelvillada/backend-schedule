import { Module } from '@nestjs/common';
import { AppointmentsService } from './appointments.service';
import { AppointmentsController } from './appointments.controller';
import { SchedulesModule } from 'src/schedules/schedules.module';
import { NotificationsModule } from 'src/notifications/notifications.module';

@Module({
  imports: [SchedulesModule, NotificationsModule],
  controllers: [AppointmentsController],
  providers: [AppointmentsService],
})
export class AppointmentsModule {}
