import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SchedulesService } from './schedules.service';
import { CreateScheduleDto } from './dto/create-schedule.dto';
import { CreateEmployeeScheduleDto } from './dto/create-employee-schedule.dto';
import { CreateBusinessClosureDto } from './dto/create-business-closure.dto';
import { CreateEmployeeTimeOffDto } from './dto/create-employee-time-off.dto';
import { GetAvailabilityCalendarQueryDto } from './dto/get-availability-calendar-query.dto';
import { GetAvailabilityQueryDto } from './dto/get-availability-query.dto';
import { RolesGuard } from 'src/auth/guards/roles.guard';
import { Roles } from 'src/auth/decorators/roles.decorator';
import { Public } from 'src/auth/decorators/public.decorator';
import { GetUser } from 'src/auth/decorators/get-user.decorator';
import { AuthUser } from 'src/auth/types/auth-user.type';

@Controller('schedules')
export class SchedulesController {
  constructor(private readonly schedulesService: SchedulesService) {}

  // ─── Business ────────────────────────────────────────────────────

  @Post('business')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'BUSINESS_OWNER')
  createBusinessSchedule(
    @Body() dto: CreateScheduleDto,
    @GetUser() user: AuthUser,
  ) {
    return this.schedulesService.createBusinessSchedule(dto, user);
  }

  @Public()
  @Get('business/:businessId')
  getBusinessSchedules(@Param('businessId') businessId: string) {
    return this.schedulesService.getBusinessSchedules(businessId);
  }

  @Delete('business/:id')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'BUSINESS_OWNER')
  removeBusinessSchedule(@Param('id') id: string, @GetUser() user: AuthUser) {
    return this.schedulesService.removeBusinessSchedule(id, user);
  }

  // ─── Closures (vacaciones, festivos) ───────────────────────────────

  @Post('business/:businessId/closures')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'BUSINESS_OWNER')
  createClosure(
    @Param('businessId') businessId: string,
    @Body() dto: CreateBusinessClosureDto,
    @GetUser() user: AuthUser,
  ) {
    return this.schedulesService.createClosure(businessId, dto, user);
  }

  @Public()
  @Get('business/:businessId/closures')
  getClosures(@Param('businessId') businessId: string) {
    return this.schedulesService.getClosures(businessId);
  }

  @Delete('closures/:id')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'BUSINESS_OWNER')
  removeClosure(@Param('id') id: string, @GetUser() user: AuthUser) {
    return this.schedulesService.removeClosure(id, user);
  }

  // ─── Employee ─────────────────────────────────────────────────────

  @Post('employee')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'BUSINESS_OWNER')
  createEmployeeSchedule(
    @Body() dto: CreateEmployeeScheduleDto,
    @GetUser() user: AuthUser,
  ) {
    return this.schedulesService.createEmployeeSchedule(dto, user);
  }

  @Public()
  @Get('employee/:employeeId')
  getEmployeeSchedules(@Param('employeeId') employeeId: string) {
    return this.schedulesService.getEmployeeSchedules(employeeId);
  }

  @Delete('employee/:id')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'BUSINESS_OWNER')
  removeEmployeeSchedule(@Param('id') id: string, @GetUser() user: AuthUser) {
    return this.schedulesService.removeEmployeeSchedule(id, user);
  }

  // ─── Tiempo bloqueado de un trabajador ───────────────────────────

  // EMPLOYEE: solo su propio tiempo (se valida en el service).
  @Post('employee/:employeeId/time-off')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'BUSINESS_OWNER', 'EMPLOYEE')
  createTimeOff(
    @Param('employeeId') employeeId: string,
    @Body() dto: CreateEmployeeTimeOffDto,
    @GetUser() user: AuthUser,
  ) {
    return this.schedulesService.createTimeOff(employeeId, dto, user);
  }

  @Get('employee/:employeeId/time-off')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'BUSINESS_OWNER', 'EMPLOYEE')
  listTimeOff(
    @Param('employeeId') employeeId: string,
    @GetUser() user: AuthUser,
  ) {
    return this.schedulesService.listTimeOff(employeeId, user);
  }

  @Delete('time-off/:id')
  @UseGuards(RolesGuard)
  @Roles('ADMIN', 'BUSINESS_OWNER', 'EMPLOYEE')
  removeTimeOff(@Param('id') id: string, @GetUser() user: AuthUser) {
    return this.schedulesService.removeTimeOff(id, user);
  }

  // ─── Availability ─────────────────────────────────────────────────

  // Turnos libres de cada día de un rango, para pintar el calendario de
  // reservas sin pedir día por día.
  @Public()
  @Get('availability/:businessId/calendar')
  getAvailabilityCalendar(
    @Param('businessId') businessId: string,
    @Query() query: GetAvailabilityCalendarQueryDto,
  ) {
    return this.schedulesService.getAvailabilityCalendar(
      businessId,
      query.from,
      query.days,
      query.employeeId,
      query.durationMin,
    );
  }

  @Public()
  @Get('availability/:businessId')
  getAvailableSlots(
    @Param('businessId') businessId: string,
    @Query() query: GetAvailabilityQueryDto,
  ) {
    return this.schedulesService.getAvailableSlots(
      businessId,
      query.date,
      query.employeeId,
      query.durationMin,
    );
  }
}
