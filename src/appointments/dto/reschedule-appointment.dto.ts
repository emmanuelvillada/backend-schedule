import { IsDateString, IsOptional, IsString } from 'class-validator';

// Al menos uno de los dos. La duración de la cita no cambia.
export class RescheduleAppointmentDto {
  // Nuevo inicio, ISO 8601 con zona: "2026-12-20T15:00:00-05:00".
  @IsOptional()
  @IsDateString({ strict: true })
  startTime?: string;

  // Nuevo trabajador. Si se omite, se intenta mantener el actual.
  @IsOptional()
  @IsString()
  employeeId?: string;
}
