import type {
  ManagementReportStatus,
  TaskPriority,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import type { SafeActivityResponse } from '../activity/activity.interface.js';
import type { SafeNotificationResponse } from '../notification/notification.interface.js';
import type {
  PerformanceMetrics,
  PriorityCounts,
  StatusCounts,
  WorkloadMetrics,
} from '../performance/performance.interface.js';

export interface DashboardContext {
  role: UserRole;
  asOf: Date;
}

export interface DashboardResponseBase {
  role: UserRole;
  context: DashboardContext;
}

/**
 * Previous-period executive counts (UI-FIDELITY-P2-C).
 *
 * These are reconstructed from `TaskStatusHistory` plus the terminal timestamps,
 * never guessed: a task that already had `completedAt`/`cancelledAt` before the
 * baseline is terminal at the baseline; every other task takes the last status it
 * recorded at or before the baseline (defaulting to PENDING when it had none).
 *
 * `overdueTasks` uses the canonical derived rule at the baseline instant
 * (`dueAt < baseline` and not terminal then), so it is a condition, not a status.
 */
export interface DashboardKpiComparisonCounts {
  totalTasks: number;
  completedTasks: number;
  inProgressTasks: number;
  overdueTasks: number;
}

export interface DashboardKpiComparisonResponse extends DashboardResponseBase {
  /** Rolling window length in days. Fixed server-side so the client cannot widen it. */
  windowDays: number;
  /** The instant the previous counts describe (`asOf - windowDays`). */
  baselineAt: Date;
  previous: DashboardKpiComparisonCounts;
}

export type ReportStatusCounts = Record<ManagementReportStatus, number>;

export interface ManagementReportBreakdown {
  period: string;
  start: Date;
  endExclusive: Date;
  timezone: string;
  total: number;
  counts: ReportStatusCounts;
}

export interface SuperAdminDashboardOverview extends DashboardResponseBase {
  kpis: {
    totalAdmins: number;
    totalMembers: number;
    totalTasks: number;
    activeTasks: number;
    completedTasks: number;
    cancelledTasks: number;
    overdueTasks: number;
    taskReviewQueue: number;
    revisionRequiredTasks: number;
    pendingManagementReports: number;
    revisionRequiredManagementReports: number;
    completionRate: number | null;
  };
  taskStatusCounts: StatusCounts;
  managementReportStatusCounts: ReportStatusCounts;
  managementReportBreakdown?: ManagementReportBreakdown;
  recentActivity: SafeActivityResponse[];
}

export interface AdminDashboardOverview extends DashboardResponseBase {
  kpis: {
    totalMembers: number;
    totalTeamTasks: number;
    activeTeamTasks: number;
    completedTasks: number;
    overdueTasks: number;
    reviewQueueTasks: number;
    revisionRequiredTasks: number;
    dueSoonTasks: number;
    scopedCompletionRate: number | null;
    myDraftReports: number;
    mySubmittedReports: number;
    myRevisionRequiredReports: number;
  };
  taskStatusCounts: StatusCounts;
  recentActivity: SafeActivityResponse[];
}

export interface MemberDashboardOverview extends DashboardResponseBase {
  kpis: {
    myActiveTasks: number;
    overdueTasks: number;
    dueSoonTasks: number;
    revisionRequiredTasks: number;
    completedTasks: number;
    completionRate: number | null;
    onTimeRate: number | null;
    averageCompletionMinutes: number | null;
    unreadNotificationCount: number;
  };
  taskStatusCounts: StatusCounts;
  recentNotifications: SafeNotificationResponse[];
}

export type DashboardOverviewResponse =
  | SuperAdminDashboardOverview
  | AdminDashboardOverview
  | MemberDashboardOverview;

/**
 * Current-state workload above never resets. These counters describe activity
 * inside the current business month and restart naturally through the query
 * window at each month boundary.
 */
export interface MemberMonthlyThroughput {
  assigned: number;
  completed: number;
  onTime: number;
  overdueCreated: number;
}

export interface TeamMonthlyThroughput {
  assigned: number;
  completed: number;
  reviewsCompleted: number;
}

export interface TeamWorkloadRow {
  teamId: string;
  teamName: string;
  adminId: string;
  memberCount: number;
  activeMemberCount: number;
  activeTasks: number;
  overdueTasks: number;
  reviewQueueTasks: number;
  revisionRequiredTasks: number;
  statusCounts: StatusCounts;
  monthly: TeamMonthlyThroughput;
}

export interface MemberWorkloadRow {
  memberId: string;
  name: string;
  employeeId: string | null;
  designation: string | null;
  status: UserStatus;
  teamId: string | null;
  teamName: string | null;
  activeTasks: number;
  overdueTasks: number;
  statusCounts: StatusCounts;
  activePriorityCounts: PriorityCounts;
  monthly: MemberMonthlyThroughput;
}

export interface WorkloadPaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedMemberWorkload {
  data: MemberWorkloadRow[];
  meta: WorkloadPaginationMeta;
}

export interface SuperAdminDashboardWorkload extends DashboardResponseBase {
  byTeam: TeamWorkloadRow[];
  byMember: PaginatedMemberWorkload;
}

export interface AdminTeamSummaryWorkload {
  performance: Pick<
    PerformanceMetrics,
    | 'totalTasks'
    | 'eligibleTasks'
    | 'completedTasks'
    | 'cancelledTasks'
    | 'completionRate'
  >;
  workload: WorkloadMetrics;
  reviewQueueTasks: number;
  revisionRequiredTasks: number;
}

export interface AdminDashboardWorkload extends DashboardResponseBase {
  teamSummary: AdminTeamSummaryWorkload;
  byMember: PaginatedMemberWorkload;
}

export interface MemberDashboardWorkload extends DashboardResponseBase {
  self: MemberWorkloadRow;
}

export type DashboardWorkloadResponse =
  | SuperAdminDashboardWorkload
  | AdminDashboardWorkload
  | MemberDashboardWorkload;

export interface CompletionTrendPoint {
  date: string;
  completedTasks: number;
}

export interface DashboardTrendsResponse extends DashboardResponseBase {
  completionTrend: CompletionTrendPoint[];
}

export interface DashboardOperationalSnapshot {
  role: Extract<UserRole, 'SUPER_ADMIN' | 'ADMIN'>;
  asOf: Date;
  periodStart?: Date;
  days: number;
  overview: SuperAdminDashboardOverview | AdminDashboardOverview;
  workload: SuperAdminDashboardWorkload | AdminDashboardWorkload;
  trends: DashboardTrendsResponse;
}

export interface DashboardTaskMetricSource {
  id: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
}

/* ==========================================================================
   Top Contributors (UI-D05-C3-B1)
   ========================================================================== */

/**
 * Which population the ranking was computed over.
 *
 * `SELF` is not a one-person ranking: a Member never receives ranked entries,
 * only their own contribution, so no organization-wide or team-wide ordering
 * can be inferred from the payload.
 */
export type DashboardTopContributorScope = 'ORGANIZATION' | 'TEAM' | 'SELF';

export interface DashboardTopContributorWindow {
  key: string;
  days: number;
  /** Local business midnight, converted to UTC. */
  start: Date;
  /** The captured request timestamp; the window never includes the future. */
  endExclusive: Date;
}

export interface DashboardTopContributorPolicy {
  key: string;
  version: number;
  minimumCompletedTasks: number;
}

export interface DashboardTopContributorContribution {
  completedTasks: number;
  onTimeCompletedTasks: number;
  completedWithDeadline: number;
  revisionsRequested: number;
}

export interface DashboardTopContributorEntry extends DashboardTopContributorContribution {
  /** Position in the ranked list (1..3), after the deterministic sort. */
  rank: number;
  /** `User.publicId`. The internal cuid is never exposed. */
  memberId: string;
  name: string;
  status: UserStatus;
  teamName: string | null;
}

/**
 * A Member's own contribution. No `rank` field exists here on purpose: this
 * shape cannot express "where you placed", so it cannot leak a ranking.
 */
export type DashboardTopContributorSelf = DashboardTopContributorContribution;

export interface DashboardTopContributorsResponse extends DashboardResponseBase {
  window: DashboardTopContributorWindow;
  policy: DashboardTopContributorPolicy;
  scope: DashboardTopContributorScope;
  /** Complete eligible population, counted before the three-place limit. */
  eligibleMemberCount: number;
  entries: DashboardTopContributorEntry[];
  self: DashboardTopContributorSelf | null;
}
