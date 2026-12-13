import { Transform } from 'class-transformer';
import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  CONNECT_SUMMARY_RANGE,
  CONNECT_SUMMARY_RANGES,
  type ConnectSummaryRange,
} from '../connect-summary.constant.js';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * A date-only or zone-less value would be interpreted in the host's local
 * timezone, so every CUSTOM bound must state an absolute offset.
 */
const ISO_WITH_ZONE_PATTERN = /(?:Z|[+-]\d{2}:\d{2})$/i;

/**
 * CONNECT-AI1 summary range selection.
 *
 * `LAST_50` is the default. `from`/`to` are validated only for `CUSTOM`; the
 * service rejects them for every other range instead of silently ignoring them.
 * Both custom bounds are inclusive and must be absolute instants.
 */
export class SummarizeConversationDto {
  @IsOptional()
  @IsIn(CONNECT_SUMMARY_RANGES)
  range: ConnectSummaryRange = CONNECT_SUMMARY_RANGE.LAST_50;

  @ValidateIf(
    (dto: SummarizeConversationDto) =>
      dto.range === CONNECT_SUMMARY_RANGE.CUSTOM,
  )
  @Transform(trimString)
  @IsString()
  @MaxLength(64)
  @Matches(ISO_WITH_ZONE_PATTERN, {
    message: 'from must include a UTC offset or Z.',
  })
  @IsISO8601({ strict: true })
  from?: string;

  @ValidateIf(
    (dto: SummarizeConversationDto) =>
      dto.range === CONNECT_SUMMARY_RANGE.CUSTOM,
  )
  @Transform(trimString)
  @IsString()
  @MaxLength(64)
  @Matches(ISO_WITH_ZONE_PATTERN, {
    message: 'to must include a UTC offset or Z.',
  })
  @IsISO8601({ strict: true })
  to?: string;
}
