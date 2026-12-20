import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

/**
 * Multipart body for the historical Task import command.
 *
 * Only the literal strings `true` and `false` are accepted. Any other value is
 * left untouched so `@IsBoolean` rejects the request with a 400 instead of
 * silently coercing an operator typo into `false`. An absent field or an empty
 * value means "not acknowledged", which keeps the default on the safe side.
 */
function parseAcknowledgement({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  if (value === true || value === 'true') {
    return true;
  }

  if (value === false || value === 'false') {
    return false;
  }

  return value;
}

export class ImportHistoricalTasksDto {
  @IsOptional()
  @Transform(parseAcknowledgement)
  @IsBoolean()
  acknowledgeCrossTeamHistory?: boolean;
}
