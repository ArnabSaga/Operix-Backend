export const DASHBOARD_RECENT_LIMIT = 5;

export const DASHBOARD_DUE_SOON_WINDOW_DAYS = 7;

/**
 * Executive KPI comparison window (UI-FIDELITY-P2-C).
 *
 * The owner's reference labels the delta "vs last 7 days", so the baseline is the
 * instant exactly seven 24-hour periods before the request. The value is fixed
 * here and never accepted from the client: a caller must not be able to widen the
 * comparison to a window whose history would flatter the number.
 */
export const DASHBOARD_KPI_COMPARISON_WINDOW_DAYS = 7;

export enum DashboardTrendDays {
  SEVEN = 7,
  THIRTY = 30,
  NINETY = 90,
}

/**
 * Top Contributors reporting window (UI-D05-C3-B1).
 *
 * Deliberately the same local-calendar convention as the Completion Trend
 * buckets: `startOfZonedTrendWindow(days, now, timezone)` resolves to the start
 * of the local business day `days - 1` days ago, and `endExclusive` is the
 * captured request timestamp. The window therefore contains `days` local
 * calendar days **including today's partial day**; it is not 30 working days
 * and it is not a rolling 720-hour span.
 *
 * `key` and `days` are kept in one object so the wire label can never drift
 * from the number that produced it.
 */
export const DASHBOARD_TOP_CONTRIBUTOR_WINDOW = {
  key: 'LAST_30_DAYS',
  days: 30,
} as const;

/**
 * A ranked list is a podium, not a table: three places, no more.
 * The limit is applied **after** the complete eligible population is sorted,
 * so place 4 is never mistaken for an arbitrary page boundary.
 */
export const DASHBOARD_TOP_CONTRIBUTOR_LIMIT = 3;

/**
 * Eligibility floor: at least one completion inside the window.
 *
 * A member with no completed work in the window has no evidence of
 * contribution, so the leaderboard omits them rather than ranking a zero.
 * This is intentionally the lowest possible floor: a higher threshold would
 * silently erase real contributors, and no such business rule exists.
 */
export const DASHBOARD_TOP_CONTRIBUTOR_MIN_COMPLETED_TASKS = 1;

/**
 * Ranking policy identity.
 *
 * `COMPLETED_TASKS` is a contribution-volume policy, not an employee
 * performance score. It has no weights, no coefficients, no difficulty model
 * and no percentage output - none of those inputs exist in the data model.
 * Versioning it means a future policy change is a contract change, not a
 * silent reinterpretation of an existing leaderboard.
 */
export const DASHBOARD_TOP_CONTRIBUTOR_POLICY = {
  key: 'COMPLETED_TASKS',
  version: 1,
} as const;

export type DashboardTopContributorPolicyKey =
  (typeof DASHBOARD_TOP_CONTRIBUTOR_POLICY)['key'];
