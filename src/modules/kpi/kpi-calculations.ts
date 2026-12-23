import { DateTime } from 'luxon';
import {
  KpiTargetCadence,
  KpiTargetMetric,
} from '../../../generated/prisma/enums.js';
import {
  getBusinessPeriodHistory,
  getBusinessPeriodKey,
} from '../../shared/time/business-time.js';

export const calendarMonth = (date: Date, timezone: string) =>
  DateTime.fromJSDate(date, { zone: timezone }).toFormat('yyyy-MM');

export function monthWindow(period: string, timezone: string) {
  const history = getBusinessPeriodHistory(
    period,
    KpiTargetCadence.MONTHLY,
    6,
    timezone,
  );
  return {
    periods: history.periods,
    start: history.start,
    end: history.endExclusive,
  };
}

export function periodWindow(
  period: string,
  cadence: KpiTargetCadence,
  timezone: string,
) {
  const history = getBusinessPeriodHistory(period, cadence, 6, timezone);
  return {
    periods: history.periods,
    start: history.start,
    endExclusive: history.endExclusive,
  };
}

export interface CompletionCounts {
  completed: number;
  withDeadline: number;
  onTime: number;
}

const emptyCounts = (): CompletionCounts => ({
  completed: 0,
  withDeadline: 0,
  onTime: 0,
});

export const organizationScope = 'ORG';
export const scopeKey = (teamId: string | null) =>
  teamId === null ? organizationScope : `TEAM:${teamId}`;

export function completionCountsByPeriod(
  tasks: {
    teamId: string | null;
    completedAt: Date | null;
    dueAt: Date | null;
  }[],
  timezone: string,
  cadence: KpiTargetCadence,
) {
  const counts = new Map<string, CompletionCounts>();
  for (const { teamId, completedAt, dueAt } of tasks) {
    if (!completedAt) continue;
    const period = getBusinessPeriodKey(completedAt, cadence, timezone);
    const scopes =
      teamId === null
        ? [organizationScope]
        : [organizationScope, scopeKey(teamId)];
    for (const scope of scopes) {
      const key = `${scope}/${period}`;
      const current = counts.get(key) ?? emptyCounts();
      current.completed++;
      if (dueAt) {
        current.withDeadline++;
        if (completedAt <= dueAt) current.onTime++;
      }
      counts.set(key, current);
    }
  }
  return counts;
}

export function completionCountsByMonth(
  tasks: {
    teamId: string | null;
    completedAt: Date | null;
    dueAt: Date | null;
  }[],
  timezone: string,
) {
  return completionCountsByPeriod(tasks, timezone, KpiTargetCadence.MONTHLY);
}

const round = (value: number) => Number(value.toFixed(2));

export function compareTarget(
  metric: KpiTargetMetric,
  target: number,
  counts: CompletionCounts = emptyCounts(),
  future = false,
) {
  const actual = future
    ? null
    : metric === KpiTargetMetric.COMPLETED_TASKS
      ? counts.completed
      : counts.withDeadline
        ? round((100 * counts.onTime) / counts.withDeadline)
        : null;
  return {
    actual,
    variance: actual === null ? null : round(actual - target),
    attainment: actual === null ? null : round((100 * actual) / target),
    met: actual === null ? null : actual >= target,
  };
}

export type KpiUnavailableReason =
  'FUTURE_PERIOD' | 'NO_COMPLETED_WITH_DEADLINE';

export function targetUnavailableReason(
  metric: KpiTargetMetric,
  counts: CompletionCounts = emptyCounts(),
  future = false,
): KpiUnavailableReason | null {
  if (future) return 'FUTURE_PERIOD';
  if (
    metric === KpiTargetMetric.ON_TIME_COMPLETION_RATE &&
    counts.withDeadline === 0
  ) {
    return 'NO_COMPLETED_WITH_DEADLINE';
  }
  return null;
}

export function summarizeAttainment(rows: { met: boolean | null }[]) {
  const measurable = rows.filter((row) => row.met !== null).length;
  const met = rows.filter((row) => row.met === true).length;
  return {
    configured: rows.length,
    measurable,
    met,
    percent: measurable ? round((100 * met) / measurable) : null,
  };
}
