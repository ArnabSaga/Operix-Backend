import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CONNECT_SEARCH_DEFAULT_PAGE_SIZE,
  CONNECT_SEARCH_MAX_PAGE_SIZE,
  CONNECT_SEARCH_QUERY_MAX_LENGTH,
} from '../connect.constant.js';
import type { ChatSearchSort } from '../connect.interface.js';

const SEARCH_SORTS: readonly ChatSearchSort[] = [
  'relevance',
  'newest',
  'oldest',
];

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * CONNECT-B4 message-search filters.
 *
 * `conversationId` is the public conversation UUID, which is also the only
 * public identifier a channel exposes (CONNECT-B2 returns `channel id` as the
 * conversation UUID). A separate channel parameter would create a second id
 * space for the same object, so it is deliberately absent.
 *
 * `senderId` is a public user UUID. An unknown sender yields an empty result
 * set rather than a 404 so the endpoint does not disclose account existence.
 *
 * `from` / `to` are absolute ISO 8601 instants compared against the stored
 * `createdAt` (UTC). A value without a timezone is interpreted as UTC, never as
 * the server's local zone. Both bounds are inclusive; for a calendar-day range
 * pass a full timestamp for the end bound.
 */
export class SearchMessagesQueryDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(CONNECT_SEARCH_QUERY_MAX_LENGTH)
  q?: string;

  @IsOptional()
  @Transform(trimString)
  @IsUUID('4')
  conversationId?: string;

  @IsOptional()
  @Transform(trimString)
  @IsUUID('4')
  senderId?: string;

  @IsOptional()
  @Transform(trimString)
  @IsISO8601()
  from?: string;

  @IsOptional()
  @Transform(trimString)
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsIn(SEARCH_SORTS)
  sort?: ChatSearchSort;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CONNECT_SEARCH_MAX_PAGE_SIZE)
  limit?: number = CONNECT_SEARCH_DEFAULT_PAGE_SIZE;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;
}
