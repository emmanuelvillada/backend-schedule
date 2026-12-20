import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RejectBusinessDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
