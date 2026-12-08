import { DateTime } from 'luxon';
import { KpiTargetMetric } from '../../../generated/prisma/enums.js';

export const calendarMonth = (date: Date, timezone: string) =>
  DateTime.fromJSDate(date, { zone: timezone }).toFormat('yyyy-MM');

export function monthWindow(period: string, timezone: string) {
  const month = DateTime.fromISO(period, { zone: timezone }).startOf('month');
  return {
    periods: Array.from({ length: 6 }, (_, index) =>
      month.minus({ months: 5 - index }).toFormat('yyyy-MM'),
    ),
    start: month.minus({ months: 5 }).toJSDate(),
    end: month.plus({ months: 1 }).toJSDate(),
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

export function completionCountsByMonth(
  tasks: {
    teamId: string | null;
    completedAt: Date | null;
    dueAt: Date | null;
  }[],
  timezone: string,
) {
  const counts = new Map<string, CompletionCounts>();
  for (const { teamId, completedAt, dueAt } of tasks) {
    if (!completedAt) continue;
    const month = calendarMonth(completedAt, timezone);
    const scopes =
      teamId === null
        ? [organizationScope]
        : [organizationScope, scopeKey(teamId)];
    for (const scope of scopes) {
      const key = `${scope}/${month}`;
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
