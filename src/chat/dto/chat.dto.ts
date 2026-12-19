import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const MESSAGE_MAX_LENGTH = 2000;

export class SendMessageDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MESSAGE_MAX_LENGTH)
  body: string;
}

export class ListConversationsQueryDto {
  // Un dueño o trabajador ve por defecto los chats de su negocio; con
  // as=client, los suyos como cliente de otros negocios.
  @IsOptional()
  @IsIn(['client', 'business'])
  as?: 'client' | 'business';
}

export class GetMessagesQueryDto {
  // Sondeo: solo los mensajes posteriores a este instante (ISO).
  @IsOptional()
  @IsDateString()
  after?: string;

  // Historial: los anteriores a este instante (ISO), para "cargar más".
  @IsOptional()
  @IsDateString()
  before?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 50;
}
