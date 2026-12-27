import {
  ManagementReportStatus,
  TaskStatus,
} from '../../../generated/prisma/enums.js';
import { DateTime } from 'luxon';
import {
  calculatePerformanceMetrics,
  calculateWorkloadMetrics,
  createEmptyStatusCounts,
} from '../performance/performance.calculator.js';
import type {
  CompletionTrendPoint,
  DashboardTaskMetricSource,
  DashboardTopContributorContribution,
  DashboardTopContributorEntry,
  ReportStatusCounts,
} from './dashboard.interface.js';
import { DASHBOARD_DUE_SOON_WINDOW_DAYS } from './dashboard.constant.js';

const ACTIVE_EXCLUDED_STATUSES = new Set<TaskStatus>([
  TaskStatus.DRAFT,
  TaskStatus.COMPLETED,
  TaskStatus.CANCELLED,
]);

const REVIEW_QUEUE_STATUSES = new Set<TaskStatus>([
  TaskStatus.SUBMITTED,
  TaskStatus.RESUBMITTED,
]);

export function createEmptyReportStatusCounts(): ReportStatusCounts {
  return Object.fromEntries(
    Object.values(ManagementReportStatus).map((status) => [status, 0]),
  ) as ReportStatusCounts;
}

export function calculateTaskKpis(
  allTasks: DashboardTaskMetricSource[],
  now: Date,
) {
  const tasks = allTasks.filter((task) => task.status !== TaskStatus.DRAFT);
  const performance = calculatePerformanceMetrics(tasks, []);
  const workload = calculateWorkloadMetrics(tasks, now);

  return {
    totalTasks: performance.totalTasks,
    activeTasks: workload.activeTasks,
    completedTasks: performance.completedTasks,
    cancelledTasks: performance.cancelledTasks,
    overdueTasks: workload.overdueTasks,
    reviewQueueTasks: tasks.filter((task) =>
      REVIEW_QUEUE_STATUSES.has(task.status),
    ).length,
    revisionRequiredTasks: tasks.filter(
      (task) => task.status === TaskStatus.REVISION_REQUIRED,
    ).length,
    completionRate: performance.completionRate,
    statusCounts: workload.statusCounts,
  };
}

export function isTaskDueSoon(
  task: Pick<DashboardTaskMetricSource, 'dueAt' | 'status'>,
  now: Date,
): boolean {
  const dueSoonEnd = new Date(
    now.getTime() + DASHBOARD_DUE_SOON_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  );

  return (
    task.dueAt !== null &&
    task.dueAt >= now &&
    task.dueAt < dueSoonEnd &&
    !ACTIVE_EXCLUDED_STATUSES.has(task.status)
  );
}

export function buildZonedCompletionTrend(
  completedTasks: { completedAt: Date | null }[],
  days: number,
  now: Date,
  timezone: string,
): CompletionTrendPoint[] {
  const end = DateTime.fromJSDate(now, { zone: 'utc' }).setZone(timezone);
  const start = end.startOf('day').minus({ days: days - 1 });
  const buckets = Array.from({ length: days }, (_, index) => ({
    date: start.plus({ days: index }).toFormat('yyyy-LL-dd'),
    completedTasks: 0,
  }));
  const bucketByDate = new Map(buckets.map((bucket) => [bucket.date, bucket]));

  for (const task of completedTasks) {
    if (task.completedAt === null) continue;
    const date = DateTime.fromJSDate(task.completedAt, { zone: 'utc' })
      .setZone(timezone)
      .toFormat('yyyy-LL-dd');
    const bucket = bucketByDate.get(date);
    if (bucket) bucket.completedTasks += 1;
  }

  return buckets;
}

export function startOfZonedTrendWindow(
  days: number,
  now: Date,
  timezone: string,
): Date {
  return DateTime.fromJSDate(now, { zone: 'utc' })
    .setZone(timezone)
    .startOf('day')
    .minus({ days: days - 1 })
    .toUTC()
    .toJSDate();
}

export function createTaskStatusCountsFromTasks(
  tasks: Pick<DashboardTaskMetricSource, 'status'>[],
) {
  const counts = createEmptyStatusCounts();

  for (const task of tasks) {
    counts[task.status] += 1;
  }

  return counts;
}

/* ==========================================================================
   Top Contributors (UI-D05-C3-B1)
   ==========================================================================
   Pure functions only: no Prisma, no NestJS, no clock. The window and the row
   data are always passed in, so every boundary and tie-break is directly
   unit-testable and the HTTP layer cannot change the ranking by accident.
   ========================================================================== */

/**
 * A leaderboard candidate.
 *
 * `id` is the internal user id and exists only to join the aggregate; it is
 * never serialized. `publicId` is the identity the response carries.
 */
export interface DashboardTopContributorCandidate {
  id: string;
  publicId: string;
  name: string;
  status: DashboardTopContributorEntry['status'];
  teamName: string | null;
}

export interface DashboardTopContributorWindowInput {
  start: Date;
  endExclusive: Date;
}

/**
 * One completed task, reduced to exactly what the ranking needs.
 *
 * `responsibleUserIds` carries the task's **active** assignments only. The
 * partial unique index on `task_assignment` guarantees at most one, and this
 * aggregate refuses to credit a task that somehow carries more than one, so a
 * single completion can never be counted twice.
 */
export interface DashboardTopContributorCompletionSource {
  completedAt: Date | null;
  dueAt: Date | null;
  responsibleUserIds: string[];
}

/**
 * One revision-request review event.
 *
 * Attributed to the **submitter**, never to the reviewer: on approval the
 * status-history actor is the reviewing Admin, so actor-based attribution
 * would credit managers instead of contributors.
 */
export interface DashboardTopContributorRevisionSource {
  submittedById: string;
  reviewedAt: Date | null;
}

export interface DashboardTopContributorScoredCandidate {
  candidate: DashboardTopContributorCandidate;
  totals: DashboardTopContributorContribution;
}

export function createEmptyTopContributorContribution(): DashboardTopContributorContribution {
  return {
    completedTasks: 0,
    onTimeCompletedTasks: 0,
    completedWithDeadline: 0,
    revisionsRequested: 0,
  };
}

function isValidDate(value: Date | null): value is Date {
  return value !== null && !Number.isNaN(value.getTime());
}

function isInsideWindow(
  value: Date,
  window: DashboardTopContributorWindowInput,
): boolean {
  const time = value.getTime();

  return (
    !Number.isNaN(value.getTime()) &&
    !Number.isNaN(window.start.getTime()) &&
    !Number.isNaN(window.endExclusive.getTime()) &&
    time >= window.start.getTime() &&
    time < window.endExclusive.getTime()
  );
}

/**
 * Aggregates contribution totals per member.
 *
 * On-time semantics mirror `calculatePerformanceMetrics` exactly: a completion
 * is on time only when the task has a deadline and `completedAt <= dueAt`.
 * A deadline-less task is never on time and never counts towards
 * `completedWithDeadline`, so it cannot inflate the ratio's denominator.
 */
export function calculateTopContributorTotals(
  completions: DashboardTopContributorCompletionSource[],
  revisions: DashboardTopContributorRevisionSource[],
  window: DashboardTopContributorWindowInput,
): Map<string, DashboardTopContributorContribution> {
  const totalsByMemberId = new Map<
    string,
    DashboardTopContributorContribution
  >();

  const entryFor = (memberId: string) => {
    const existing = totalsByMemberId.get(memberId);

    if (existing) return existing;

    const created = createEmptyTopContributorContribution();
    totalsByMemberId.set(memberId, created);

    return created;
  };

  for (const completion of completions) {
    if (!isValidDate(completion.completedAt)) continue;
    if (!isInsideWindow(completion.completedAt, window)) continue;
    // Exactly one active responsible member: zero means the task is
    // unattributed (historical import, released task), more than one would
    // mean double-crediting a single task. Both are skipped, never invented.
    const memberId =
      completion.responsibleUserIds.length === 1
        ? completion.responsibleUserIds[0]
        : undefined;

    if (memberId === undefined) continue;

    const entry = entryFor(memberId);

    entry.completedTasks += 1;

    if (completion.dueAt !== null && isValidDate(completion.dueAt)) {
      entry.completedWithDeadline += 1;

      if (completion.completedAt.getTime() <= completion.dueAt.getTime()) {
        entry.onTimeCompletedTasks += 1;
      }
    }
  }

  for (const revision of revisions) {
    if (!isValidDate(revision.reviewedAt)) continue;
    if (!isInsideWindow(revision.reviewedAt, window)) continue;

    entryFor(revision.submittedById).revisionsRequested += 1;
  }

  return totalsByMemberId;
}

function compareIdentifiers(left: string, right: string): number {
  if (left === right) return 0;

  // Byte-ordered on purpose: the final tie-break must be identical in every
  // environment rather than depending on locale collation.
  return left < right ? -1 : 1;
}

/**
 * The complete, deterministic ordering.
 *
 * 1. more completions first          - the ranking metric
 * 2. more on-time completions first  - punctuality among equal volume
 * 3. fewer revision requests first   - quality among equal volume + punctuality
 * 4. name ascending                  - locale collation, matching workload rows
 * 5. publicId ascending              - total order, so two identically named
 *                                      members always render in one fixed order
 *
 * Steps 4 and 5 are deterministic tie-breaks, not performance judgements.
 */
export function compareTopContributorScores(
  left: DashboardTopContributorScoredCandidate,
  right: DashboardTopContributorScoredCandidate,
): number {
  return (
    right.totals.completedTasks - left.totals.completedTasks ||
    right.totals.onTimeCompletedTasks - left.totals.onTimeCompletedTasks ||
    left.totals.revisionsRequested - right.totals.revisionsRequested ||
    left.candidate.name.localeCompare(right.candidate.name) ||
    compareIdentifiers(left.candidate.publicId, right.candidate.publicId)
  );
}

export interface DashboardTopContributorRanking {
  /** Every member that passed the eligibility floor, before the limit. */
  eligibleMemberCount: number;
  entries: DashboardTopContributorEntry[];
}

export function selectTopContributorRanking(input: {
  candidates: DashboardTopContributorCandidate[];
  totalsByMemberId: Map<string, DashboardTopContributorContribution>;
  minimumCompletedTasks: number;
  limit: number;
}): DashboardTopContributorRanking {
  const minimum = Math.max(0, input.minimumCompletedTasks);
  const scored: DashboardTopContributorScoredCandidate[] = [];

  for (const candidate of input.candidates) {
    const totals =
      input.totalsByMemberId.get(candidate.id) ??
      createEmptyTopContributorContribution();

    if (totals.completedTasks < minimum) continue;

    scored.push({ candidate, totals });
  }

  scored.sort(compareTopContributorScores);

  const eligibleMemberCount = scored.length;
  const limit = Math.max(0, Math.trunc(input.limit));

  // Ranks are contiguous positions in the final list. Absent places are
  // omitted, never padded with a placeholder member.
  const entries = scored.slice(0, limit).map((item, index) => ({
    rank: index + 1,
    memberId: item.candidate.publicId,
    name: item.candidate.name,
    status: item.candidate.status,
    teamName: item.candidate.teamName,
    ...item.totals,
  }));

  return { eligibleMemberCount, entries };
}
