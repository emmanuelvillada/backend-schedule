import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

/** Disponibilidad de varios días seguidos (p. ej. un mes del calendario). */
export class GetAvailabilityCalendarQueryDto {
  @IsDateString(
    { strict: true },
    { message: 'from debe tener formato YYYY-MM-DD' },
  )
  from: string;

  // Hasta dos meses: alcanza para el mes visible más sus días de relleno.
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(62)
  days?: number = 31;

  @IsOptional()
  @IsString()
  employeeId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(600)
  durationMin?: number = 30;
}
