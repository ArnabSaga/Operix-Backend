import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { ChatChannelVisibility } from '../../../../generated/prisma/enums.js';
import {
  CONNECT_CHANNEL_DESCRIPTION_MAX_LENGTH,
  CONNECT_CHANNEL_NAME_MAX_LENGTH,
} from '../connect.constant.js';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateChannelDto {
  @Transform(trimString)
  @IsString()
  @Length(1, CONNECT_CHANNEL_NAME_MAX_LENGTH)
  name!: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @Length(1, CONNECT_CHANNEL_DESCRIPTION_MAX_LENGTH)
  description?: string;

  @IsEnum(ChatChannelVisibility)
  visibility!: ChatChannelVisibility;

  /** Required for TEAM visibility and forbidden for every other visibility. */
  @IsOptional()
  @IsUUID('4')
  teamId?: string;
}
