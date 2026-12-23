import { IsOptional, Matches } from 'class-validator';

export class PaymentsSummaryQueryDto {
  // Mes a consultar (hora Colombia). Por defecto, el mes actual.
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month debe ser YYYY-MM' })
  month?: string;
}
