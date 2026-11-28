import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MinLength,
} from 'class-validator';

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  name?: string;

  // Permite "+57 300 123 4567", "300-123-4567", "(601) 234 5678", etc.
  @IsOptional()
  @IsString()
  @Matches(/^$|^\+?[\d\s()-]{7,20}$/, {
    message: 'El teléfono no tiene un formato válido',
  })
  phone?: string;

  // Consentimiento explícito para recibir recordatorios por WhatsApp.
  @IsOptional()
  @IsBoolean()
  whatsappOptIn?: boolean;
}
