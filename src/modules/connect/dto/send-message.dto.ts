import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';
import {
  CONNECT_CLIENT_MESSAGE_ID_MAX_LENGTH,
  CONNECT_MESSAGE_MAX_LENGTH,
} from '../connect.constant.js';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class SendMessageDto {
  @Transform(trimString)
  @IsString()
  @Length(1, CONNECT_MESSAGE_MAX_LENGTH)
  body!: string;

  /**
   * Required idempotency key scoped to the author. A retry with the same key
   * and body returns the original message; a retry with different content is a
   * conflict, never a second message.
   */
  @Transform(trimString)
  @IsString()
  @Length(1, CONNECT_CLIENT_MESSAGE_ID_MAX_LENGTH)
  clientMessageId!: string;
}
