import {
  IsInt,
  IsOptional,
  Matches,
  Max,
  Min,
  NotEquals,
} from 'class-validator';

// Exactamente uno de los dos:
// - addDays: suma (o resta, si es negativo) días a la vigencia. Si ya venció,
//   cuenta desde hoy, para que "+30" siempre signifique "30 días de servicio".
// - endsAt: fija la fecha exacta de vencimiento ("YYYY-MM-DD", el negocio
//   opera hasta el final de ese día, hora de Colombia).
export class UpdateSubscriptionDto {
  @IsOptional()
  @IsInt()
  @NotEquals(0)
  @Min(-3650)
  @Max(3650)
  addDays?: number;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'endsAt debe ser YYYY-MM-DD' })
  endsAt?: string;
}
