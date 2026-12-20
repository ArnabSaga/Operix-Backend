import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { DashboardTrendDays } from '../dashboard.constant.js';

function parseTrendDays(value: unknown): unknown {
  if (value === undefined || value === null || value === '') {
    return value;
  }

  const numeric = Number(value);

  return Number.isNaN(numeric) ? value : numeric;
}

function trimString(value: unknown): unknown {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  }
  return value;
}

export class DashboardTrendQueryDto {
  @IsOptional()
  @Transform(({ value }) => parseTrendDays(value))
  @IsEnum(DashboardTrendDays)
  days?: DashboardTrendDays;

  /**
   * Optional Team scope for the Team KPI page (UI-KPI-T1).
   *
   * The server resolves the requested Team against the caller's normal Team
   * scope and narrows the task predicate; an out-of-scope or unknown Team is a
   * 404, never a silently empty chart. A Member may not request a Team window.
   */
  @IsOptional()
  @Transform(({ value }) => trimString(value))
  @IsString()
  @MaxLength(64)
  teamId?: string;
}
