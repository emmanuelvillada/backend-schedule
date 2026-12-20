import {
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateAppointmentDto {
  // Instante real en ISO 8601 con zona: "2026-03-15T10:00:00-05:00" o su
  // equivalente UTC "2026-03-15T15:00:00.000Z".
  @IsDateString({ strict: true })
  startTime: string;

  @IsString()
  businessId: string;

  // Los campos de cliente los usan solo el dueño (en su negocio) y el admin
  // para agendar a nombre de otra persona. Para un CLIENT se ignoran.
  // Prioridad: clientId > clientEmail (si tiene cuenta) > guestName/guestPhone.
  @IsOptional()
  @IsString()
  clientId?: string;

  // Si el cliente ya tiene cuenta con ese correo, la cita queda en su cuenta
  // (la ve y recibe los avisos). Si no, se usa guestName/guestPhone.
  @IsOptional()
  @IsEmail()
  clientEmail?: string;

  // Cliente sin cuenta que llegó o llamó.
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  guestName?: string;

  @IsOptional()
  @Matches(/^\+?[\d\s-]{7,20}$/, {
    message: 'guestPhone no es un teléfono válido',
  })
  guestPhone?: string;

  @IsOptional()
  @IsString()
  employeeId?: string;

  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  serviceIds: string[]; // Se calculará endTime con la suma de duraciones
}
