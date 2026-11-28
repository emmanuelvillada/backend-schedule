import {
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsOptional,
  IsString,
} from 'class-validator';

export class CreateAppointmentDto {
  // Instante real en ISO 8601 con zona: "2026-03-15T10:00:00-05:00" o su
  // equivalente UTC "2026-03-15T15:00:00.000Z".
  @IsDateString({ strict: true })
  startTime: string;

  @IsString()
  businessId: string;

  // Solo lo usan dueños/admins para reservar a nombre de otro cliente.
  // Para un CLIENT se ignora y se usa su propio id.
  @IsOptional()
  @IsString()
  clientId?: string;

  @IsOptional()
  @IsString()
  employeeId?: string;

  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  serviceIds: string[]; // Se calculará endTime con la suma de duraciones
}
