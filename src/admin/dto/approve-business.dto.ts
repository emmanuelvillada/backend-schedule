import { IsInt, IsOptional, Max, Min } from 'class-validator';

export class ApproveBusinessDto {
  // Días de vigencia desde hoy. Por defecto BUSINESS_TRIAL_DAYS (30).
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  days?: number;
}
