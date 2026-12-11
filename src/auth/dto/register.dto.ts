import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { BusinessInfoDto } from './business-info.dto';

// Roles que alguien puede elegir al registrarse. ADMIN y EMPLOYEE nunca se
// eligen: el admin se asigna a mano y a los empleados los invita un dueño.
export const SELF_SIGNUP_ROLES = ['CLIENT', 'BUSINESS_OWNER'] as const;
export type SelfSignupRole = (typeof SELF_SIGNUP_ROLES)[number];

export class RegisterDto {
  @IsEmail()
  email: string;

  @IsString()
  password: string;

  @IsString()
  name: string;

  @IsIn(SELF_SIGNUP_ROLES, {
    message: 'El rol debe ser CLIENT o BUSINESS_OWNER',
  })
  role: SelfSignupRole;

  // Solo se usa (y se exige) cuando role === BUSINESS_OWNER, para crear el
  // negocio en el mismo paso del registro.
  @IsOptional()
  @ValidateNested()
  @Type(() => BusinessInfoDto)
  business?: BusinessInfoDto;
}
