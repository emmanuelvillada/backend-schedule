import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Max,
  Min,
} from 'class-validator';
import { SubscriptionPaymentMethod } from '@prisma/client';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || undefined : value;

// Pago recibido por fuera de la plataforma (comprobante por WhatsApp).
// Extiende la vigencia `days` días, contando desde el vencimiento actual o
// desde hoy si ya venció.
export class RecordPaymentDto {
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  amount: number;

  @IsEnum(SubscriptionPaymentMethod)
  method: SubscriptionPaymentMethod;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(400)
  days?: number = 30;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  reference?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  notes?: string;
}
