import { Transform } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CONNECT_RECIPIENT_DEFAULT_LIMIT,
  CONNECT_RECIPIENT_MAX_LIMIT,
} from '../connect.constant.js';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const toInteger = ({ value }: { value: unknown }): unknown => {
  if (typeof value === 'string') {
    return Number.parseInt(value, 10);
  }
  return value;
};

export class ListRecipientQueryDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @Transform(toInteger)
  @IsInt()
  @Min(1)
  @Max(CONNECT_RECIPIENT_MAX_LIMIT)
  limit?: number = CONNECT_RECIPIENT_DEFAULT_LIMIT;
}
