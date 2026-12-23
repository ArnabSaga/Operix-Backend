import { DateTime } from 'luxon';
import {
  KpiTargetCadence,
  TaskRecurrenceFrequency,
} from '../../../generated/prisma/enums.js';

export interface RecurrenceAnchor {
  anchorLocalDay: number | null;
  anchorLocalWeekday: number | null;
  anchorLocalTime: string;
}

export function createRecurrenceAnchor(
  dueAt: Date,
  timezone: string,
  frequency: TaskRecurrenceFrequency,
): RecurrenceAnchor {
  const local = DateTime.fromJSDate(dueAt, { zone: 'utc' }).setZone(timezone);
  return {
    anchorLocalDay:
      frequency === TaskRecurrenceFrequency.MONTHLY ? local.day : null,
    anchorLocalWeekday:
      frequency === TaskRecurrenceFrequency.WEEKLY ? local.weekday : null,
    anchorLocalTime: local.toFormat('HH:mm:ss.SSS'),
  };
}

export function getOccurrenceKey(date: Date, timezone: string): string {
  return DateTime.fromJSDate(date, { zone: 'utc' })
    .setZone(timezone)
    .toFormat('yyyy-LL-dd');
}

export function isOccurrenceKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return DateTime.fromFormat(value, 'yyyy-LL-dd', { zone: 'utc' }).isValid;
}

export interface BusinessMonthWindow {
  /** First instant of the current business month. */
  start: Date;
  /** First instant of the next business month; exclusive upper bound. */
  endExclusive: Date;
}

/**
 * Current calendar-month window in the configured business timezone.
 *
 * Dashboard monthly metrics are query windows, never data resets: stored rows
 * keep their history and only the reporting window moves at the month boundary.
 */
export function getBusinessMonthWindow(
  now: Date,
  timezone: string,
): BusinessMonthWindow {
  const local = DateTime.fromJSDate(now, { zone: 'utc' }).setZone(timezone);
  const startOfMonth = local.startOf('month');

  return {
    start: startOfMonth.toUTC().toJSDate(),
    endExclusive: startOfMonth.plus({ months: 1 }).toUTC().toJSDate(),
  };
}

export interface BusinessPeriodWindow {
  /** First instant of the business period. */
  start: Date;
  /** First instant of the next business period; exclusive upper bound. */
  endExclusive: Date;
}

/**
 * Current ISO week window in the configured business timezone.
 *
 * Weeks run Monday 00:00 (inclusive) to the next Monday 00:00 (exclusive) in
 * `Asia/Dhaka`. The key is the ISO week `YYYY-Www`, matching the persisted
 * weekly KPI target period.
 */
export function getBusinessWeekWindow(
  now: Date,
  timezone: string,
): BusinessPeriodWindow {
  const local = DateTime.fromJSDate(now, { zone: 'utc' }).setZone(timezone);
  const startOfWeek = local.minus({ days: local.weekday - 1 }).startOf('day');

  return {
    start: startOfWeek.toUTC().toJSDate(),
    endExclusive: startOfWeek.plus({ days: 7 }).toUTC().toJSDate(),
  };
}

export function calendarWeekKey(date: Date, timezone: string): string {
  return DateTime.fromJSDate(date, { zone: 'utc' })
    .setZone(timezone)
    .toFormat("kkkk-'W'WW");
}

export function getBusinessMonthKey(date: Date, timezone: string): string {
  return DateTime.fromJSDate(date, { zone: 'utc' })
    .setZone(timezone)
    .toFormat('yyyy-MM');
}

export function getBusinessPeriodKey(
  date: Date,
  cadence: KpiTargetCadence,
  timezone: string,
): string {
  return cadence === KpiTargetCadence.WEEKLY
    ? calendarWeekKey(date, timezone)
    : DateTime.fromJSDate(date, { zone: 'utc' })
        .setZone(timezone)
        .toFormat('yyyy-MM');
}

export function getBusinessPeriodWindow(
  period: string,
  cadence: KpiTargetCadence,
  timezone: string,
): BusinessPeriodWindow {
  if (cadence === KpiTargetCadence.WEEKLY) {
    const start = DateTime.fromISO(period, { zone: timezone }).startOf('day');
    return {
      start: start.toUTC().toJSDate(),
      endExclusive: start.plus({ days: 7 }).toUTC().toJSDate(),
    };
  }

  const start = DateTime.fromISO(period, { zone: timezone }).startOf('month');
  return {
    start: start.toUTC().toJSDate(),
    endExclusive: start.plus({ months: 1 }).toUTC().toJSDate(),
  };
}

export function shiftBusinessPeriod(
  period: string,
  cadence: KpiTargetCadence,
  amount: number,
  timezone: string,
): string {
  const base = DateTime.fromISO(period, { zone: timezone });
  return (
    cadence === KpiTargetCadence.WEEKLY
      ? base.plus({ weeks: amount })
      : base.plus({ months: amount })
  ).toFormat(cadence === KpiTargetCadence.WEEKLY ? "kkkk-'W'WW" : 'yyyy-MM');
}

/**
 * Business period history ending at the selected period.
 *
 * Window start/end always cover the full history (`count` periods) plus the
 * selected period's exclusive end, so aggregation can be done in one query.
 */
export function getBusinessPeriodHistory(
  period: string,
  cadence: KpiTargetCadence,
  count: number,
  timezone: string,
): BusinessPeriodWindow & { periods: string[]; endOfSelected: Date } {
  const periods = Array.from({ length: count }, (_, index) =>
    shiftBusinessPeriod(period, cadence, index - (count - 1), timezone),
  );
  const first = getBusinessPeriodWindow(periods[0]!, cadence, timezone);
  const selected = getBusinessPeriodWindow(period, cadence, timezone);
  return {
    periods,
    start: first.start,
    endExclusive: selected.endExclusive,
    endOfSelected: selected.endExclusive,
  };
}

export function isValidBusinessPeriod(
  period: string,
  cadence: KpiTargetCadence,
): boolean {
  const pattern =
    cadence === KpiTargetCadence.WEEKLY
      ? /^\d{4}-W(0[1-9]|[1-4][0-9]|5[0-3])$/
      : /^(20[0-9]{2})-(0[1-9]|1[0-2])$/;
  if (!pattern.test(period)) return false;
  return DateTime.fromISO(period, { zone: 'utc' }).isValid;
}

export function getNextOccurrence(
  current: Date,
  timezone: string,
  frequency: TaskRecurrenceFrequency,
  anchor: RecurrenceAnchor,
): Date {
  const local = DateTime.fromJSDate(current, { zone: 'utc' }).setZone(timezone);
  const [hour, minute, second, millisecond] = anchor.anchorLocalTime
    .split(/[:.]/)
    .map(Number);

  if (frequency === TaskRecurrenceFrequency.WEEKLY) {
    const target = local.plus({ weeks: 1 }).set({
      hour,
      minute,
      second,
      millisecond,
    });
    return target.toUTC().toJSDate();
  }

  const nextMonth = local.plus({ months: 1 }).startOf('month');
  const day = Math.min(
    anchor.anchorLocalDay ?? local.day,
    nextMonth.daysInMonth!,
  );
  return nextMonth
    .set({ day, hour, minute, second, millisecond })
    .toUTC()
    .toJSDate();
}

export function getNextFutureOccurrence(
  from: Date,
  now: Date,
  timezone: string,
  frequency: TaskRecurrenceFrequency,
  anchor: RecurrenceAnchor,
): Date {
  let candidate = from;
  while (candidate <= now) {
    candidate = getNextOccurrence(candidate, timezone, frequency, anchor);
  }
  return candidate;
}
