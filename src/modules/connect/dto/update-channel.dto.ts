import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length } from 'class-validator';
import {
  CONNECT_CHANNEL_DESCRIPTION_MAX_LENGTH,
  CONNECT_CHANNEL_NAME_MAX_LENGTH,
} from '../connect.constant.js';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * Visibility and Team scope are intentionally not editable in V1: changing
 * either would silently invalidate the existing membership rows.
 */
export class UpdateChannelDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(1, CONNECT_CHANNEL_NAME_MAX_LENGTH)
  name?: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(1, CONNECT_CHANNEL_DESCRIPTION_MAX_LENGTH)
  description?: string;
}
