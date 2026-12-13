import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { BusinessCategory } from '@prisma/client';

// Datos mínimos para crear un negocio: los usa el registro de un dueño y el
// paso de cliente a dueño (POST /auth/become-business-owner). El resto del
// perfil (teléfono, fotos, horario) se completa después.
export class BusinessInfoDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsString()
  description: string;

  @IsEnum(BusinessCategory)
  category: BusinessCategory;

  // Se rellena sola con la dirección del pin del mapa (editable).
  @IsOptional()
  @IsString()
  @MaxLength(200)
  address?: string;

  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;
}
