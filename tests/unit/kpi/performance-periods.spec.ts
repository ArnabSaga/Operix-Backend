import {
  KpiTargetCadence,
  KpiTargetMetric,
} from '../../../generated/prisma/enums.js';
import {
  completionCountsByPeriod,
  targetUnavailableReason,
} from '../../../src/modules/kpi/kpi-calculations.js';
import {
  calendarWeekKey,
  getBusinessPeriodHistory,
  getBusinessPeriodKey,
  getBusinessPeriodWindow,
  getBusinessWeekWindow,
  isValidBusinessPeriod,
} from '../../../src/shared/time/business-time.js';

const timezone = 'Asia/Dhaka';

describe('business reporting periods', () => {
  it('uses Monday 00:00 to next Monday 00:00 in Asia/Dhaka as half-open week windows', () => {
    // Sunday 2026-12-27 23:59 local belongs to the week starting Monday 21 Dec.
    const sundayLate = new Date('2026-12-27T17:59:00.000Z'); // 23:59 +06
    const window = getBusinessWeekWindow(sundayLate, timezone);
    expect(window.start.toISOString()).toBe('2026-12-20T18:00:00.000Z');
    expect(window.endExclusive.toISOString()).toBe('2026-12-27T18:00:00.000Z');
    expect(calendarWeekKey(sundayLate, timezone)).toBe('2026-W52');

    // Monday 2026-12-28 00:00 local is the next week.
    const mondayStart = new Date('2026-12-27T18:00:00.000Z');
    expect(calendarWeekKey(mondayStart, timezone)).toBe('2026-W53');
    expect(
      getBusinessWeekWindow(mondayStart, timezone).start.toISOString(),
    ).toBe('2026-12-27T18:00:00.000Z');
  });

  it('handles the December-to-January year boundary for weekly and monthly periods', () => {
    const jan1 = new Date('2026-12-31T18:00:00.000Z'); // 2027-01-01 00:00 +06
    expect(getBusinessPeriodKey(jan1, KpiTargetCadence.MONTHLY, timezone)).toBe(
      '2027-01',
    );
    expect(getBusinessPeriodKey(jan1, KpiTargetCadence.WEEKLY, timezone)).toBe(
      '2026-W53',
    );

    const monthlyHistory = getBusinessPeriodHistory(
      '2027-01',
      KpiTargetCadence.MONTHLY,
      6,
      timezone,
    );
    expect(monthlyHistory.periods).toEqual([
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
    ]);
    expect(monthlyHistory.start.toISOString()).toBe('2026-07-31T18:00:00.000Z');
    expect(monthlyHistory.endExclusive.toISOString()).toBe(
      '2027-01-31T18:00:00.000Z',
    );

    const weeklyHistory = getBusinessPeriodHistory(
      '2027-W01',
      KpiTargetCadence.WEEKLY,
      6,
      timezone,
    );
    expect(weeklyHistory.periods[weeklyHistory.periods.length - 1]).toBe(
      '2027-W01',
    );
    expect(weeklyHistory.periods).toHaveLength(6);
    expect(weeklyHistory.periods).toContain('2026-W53');
  });

  it('rejects malformed or non-existent periods and returns exact period windows', () => {
    expect(isValidBusinessPeriod('2026-12', KpiTargetCadence.MONTHLY)).toBe(
      true,
    );
    expect(isValidBusinessPeriod('2026-W53', KpiTargetCadence.WEEKLY)).toBe(
      true,
    );
    expect(isValidBusinessPeriod('2026-13', KpiTargetCadence.MONTHLY)).toBe(
      false,
    );
    expect(isValidBusinessPeriod('2025-W53', KpiTargetCadence.WEEKLY)).toBe(
      false,
    );
    expect(isValidBusinessPeriod('2026-W00', KpiTargetCadence.WEEKLY)).toBe(
      false,
    );

    const monthly = getBusinessPeriodWindow(
      '2026-12',
      KpiTargetCadence.MONTHLY,
      timezone,
    );
    expect(monthly.start.toISOString()).toBe('2026-11-30T18:00:00.000Z');
    expect(monthly.endExclusive.toISOString()).toBe('2026-12-31T18:00:00.000Z');

    const weekly = getBusinessPeriodWindow(
      '2026-W52',
      KpiTargetCadence.WEEKLY,
      timezone,
    );
    expect(weekly.start.toISOString()).toBe('2026-12-20T18:00:00.000Z');
    expect(weekly.endExclusive.toISOString()).toBe('2026-12-27T18:00:00.000Z');
  });

  it('buckets weekly completions by business week and keeps missing-deadline rates unavailable', () => {
    const counts = completionCountsByPeriod(
      [
        {
          teamId: 'team-a',
          completedAt: new Date('2026-12-27T17:59:59.000Z'),
          dueAt: new Date('2026-12-27T18:30:00.000Z'),
        },
        {
          teamId: 'team-a',
          completedAt: new Date('2026-12-27T18:00:00.000Z'),
          dueAt: null,
        },
      ],
      timezone,
      KpiTargetCadence.WEEKLY,
    );
    expect(counts.get('TEAM:team-a/2026-W52')).toEqual({
      completed: 1,
      withDeadline: 1,
      onTime: 1,
    });
    expect(counts.get('TEAM:team-a/2026-W53')).toEqual({
      completed: 1,
      withDeadline: 0,
      onTime: 0,
    });
    expect(
      targetUnavailableReason(
        KpiTargetMetric.ON_TIME_COMPLETION_RATE,
        counts.get('TEAM:team-a/2026-W53'),
      ),
    ).toBe('NO_COMPLETED_WITH_DEADLINE');
    expect(
      targetUnavailableReason(KpiTargetMetric.COMPLETED_TASKS, undefined, true),
    ).toBe('FUTURE_PERIOD');
  });
});
