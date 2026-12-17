import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';
import {
  ASSISTANT_MESSAGE_MAX_LENGTH,
  ASSISTANT_MESSAGE_MIN_LENGTH,
} from '../assistant-conversation.constant.js';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * Only the user's message content is accepted. Role, owner, user and system
 * prompt fields are never part of this DTO and are rejected by the global
 * validation pipe (`forbidNonWhitelisted`).
 */
export class SendAssistantMessageDto {
  @Transform(trimString)
  @IsString()
  @MinLength(ASSISTANT_MESSAGE_MIN_LENGTH)
  @MaxLength(ASSISTANT_MESSAGE_MAX_LENGTH)
  content!: string;
}
