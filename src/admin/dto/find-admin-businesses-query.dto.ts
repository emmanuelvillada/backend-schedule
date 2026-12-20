import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { BusinessApprovalStatus } from '@prisma/client';

export const SUBSCRIPTION_FILTERS = ['active', 'expiring', 'expired'] as const;
export type SubscriptionFilter = (typeof SUBSCRIPTION_FILTERS)[number];

export class FindAdminBusinessesQueryDto {
  @IsOptional()
  @IsString()
  search?: string; // busca en name y email del dueño

  // PENDING = solicitudes por revisar.
  @IsOptional()
  @IsEnum(BusinessApprovalStatus)
  approvalStatus?: BusinessApprovalStatus;

  // active = vigente; expiring = vence en los próximos 7 días; expired = vencido.
  @IsOptional()
  @IsIn(SUBSCRIPTION_FILTERS)
  subscription?: SubscriptionFilter;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
