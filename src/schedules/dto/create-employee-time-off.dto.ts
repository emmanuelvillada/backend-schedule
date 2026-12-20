import { IsDateString, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateEmployeeTimeOffDto {
  // Instantes ISO 8601 con zona: "2026-12-20T12:00:00-05:00".
  @IsDateString({ strict: true })
  startTime: string;

  @IsDateString({ strict: true })
  endTime: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}
