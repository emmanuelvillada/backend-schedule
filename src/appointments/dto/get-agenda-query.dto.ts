import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';

export class GetAgendaQueryDto {
  // Primer día ("YYYY-MM-DD", hora del negocio). Por defecto, hoy.
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date debe ser YYYY-MM-DD' })
  date?: string;

  // Cuántos días desde `date`: 1 = vista de día, 7 = vista de semana.
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(14)
  days?: number = 1;

  @IsOptional()
  @IsUUID()
  employeeId?: string;
}
