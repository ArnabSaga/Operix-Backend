import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  CONNECT_MESSAGE_DEFAULT_PAGE_SIZE,
  CONNECT_MESSAGE_MAX_PAGE_SIZE,
} from '../connect.constant.js';

const SEQUENCE_PATTERN = /^[1-9]\d{0,18}$/;

/**
 * Conversation-local sequence cursors are decimal strings, never numbers.
 * `before` walks older history and `after` walks newer history; they are
 * mutually exclusive and the service rejects a request that sets both.
 */
export class ListMessagesQueryDto {
  @IsOptional()
  @IsString()
  @Matches(SEQUENCE_PATTERN, {
    message: 'before must be a positive decimal sequence.',
  })
  before?: string;

  @IsOptional()
  @IsString()
  @Matches(SEQUENCE_PATTERN, {
    message: 'after must be a positive decimal sequence.',
  })
  after?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CONNECT_MESSAGE_MAX_PAGE_SIZE)
  limit?: number = CONNECT_MESSAGE_DEFAULT_PAGE_SIZE;
}
