import { Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsEnum,
  IsOptional,
  IsUUID,
  Matches,
} from 'class-validator';
import { AppointmentStatus } from '@prisma/client';

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

// Todos los filtros son opcionales: sin ninguno se devuelven todas las citas
// (compatibilidad con clientes viejos). Las fechas son días de calendario en
// la hora del negocio, ambos inclusive.
export class FindBusinessAppointmentsQueryDto {
  @IsOptional()
  @Matches(DATE_REGEX, { message: 'from debe ser YYYY-MM-DD' })
  from?: string;

  @IsOptional()
  @Matches(DATE_REGEX, { message: 'to debe ser YYYY-MM-DD' })
  to?: string;

  @IsOptional()
  @IsUUID()
  employeeId?: string;

  // Uno o varios, separados por coma: ?status=PENDING,CONFIRMED
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').filter(Boolean) : value,
  )
  @IsArray()
  @ArrayNotEmpty()
  @IsEnum(AppointmentStatus, { each: true })
  status?: AppointmentStatus[];
}
