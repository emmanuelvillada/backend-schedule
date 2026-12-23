import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import { RolesGuard } from 'src/auth/guards/roles.guard';
import { Roles } from 'src/auth/decorators/roles.decorator';
import { GetUser } from 'src/auth/decorators/get-user.decorator';
import { AuthUser } from 'src/auth/types/auth-user.type';
import { FindAdminBusinessesQueryDto } from './dto/find-admin-businesses-query.dto';
import { FindAdminUsersQueryDto } from './dto/find-admin-users-query.dto';
import { UpdateActiveStatusDto } from './dto/update-active-status.dto';
import { ApproveBusinessDto } from './dto/approve-business.dto';
import { RejectBusinessDto } from './dto/reject-business.dto';
import { UpdateSubscriptionDto } from './dto/update-subscription.dto';
import { RecordPaymentDto } from './dto/record-payment.dto';
import { PaymentsSummaryQueryDto } from './dto/payments-summary-query.dto';

@Controller('admin')
@UseGuards(RolesGuard)
@Roles('ADMIN')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('businesses')
  listBusinesses(@Query() query: FindAdminBusinessesQueryDto) {
    return this.adminService.listBusinesses(query);
  }

  @Patch('businesses/:id/status')
  setBusinessActive(
    @Param('id') id: string,
    @Body() dto: UpdateActiveStatusDto,
  ) {
    return this.adminService.setBusinessActive(id, dto.isActive);
  }

  @Patch('businesses/:id/approve')
  approveBusiness(@Param('id') id: string, @Body() dto: ApproveBusinessDto) {
    return this.adminService.approveBusiness(id, dto.days);
  }

  @Patch('businesses/:id/reject')
  rejectBusiness(@Param('id') id: string, @Body() dto: RejectBusinessDto) {
    return this.adminService.rejectBusiness(id, dto.reason);
  }

  @Patch('businesses/:id/subscription')
  updateSubscription(
    @Param('id') id: string,
    @Body() dto: UpdateSubscriptionDto,
  ) {
    return this.adminService.updateSubscription(id, dto);
  }

  // ─── Cobro manual de planes ──────────────────────────────────────

  @Get('billing/settings')
  billingSettings() {
    return this.adminService.billingSettings();
  }

  @Get('payments')
  paymentsSummary(@Query() query: PaymentsSummaryQueryDto) {
    return this.adminService.paymentsSummary(query.month);
  }

  @Delete('payments/:paymentId')
  voidPayment(@Param('paymentId') paymentId: string) {
    return this.adminService.voidPayment(paymentId);
  }

  @Get('businesses/:id/payments')
  listBusinessPayments(@Param('id') id: string) {
    return this.adminService.listBusinessPayments(id);
  }

  @Post('businesses/:id/payments')
  recordPayment(
    @Param('id') id: string,
    @Body() dto: RecordPaymentDto,
    @GetUser() admin: AuthUser,
  ) {
    return this.adminService.recordPayment(id, dto, admin);
  }

  @Post('businesses/:id/billing-contact')
  markBillingContact(@Param('id') id: string) {
    return this.adminService.markBillingContact(id);
  }

  @Get('users')
  listUsers(@Query() query: FindAdminUsersQueryDto) {
    return this.adminService.listUsers(query);
  }

  @Patch('users/:id/status')
  setUserActive(
    @Param('id') id: string,
    @Body() dto: UpdateActiveStatusDto,
    @GetUser() admin: AuthUser,
  ) {
    return this.adminService.setUserActive(id, dto.isActive, admin);
  }
}
