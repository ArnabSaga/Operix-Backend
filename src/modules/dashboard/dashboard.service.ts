import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  ManagementReportStatus,
  TaskReviewAction,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import type { ApplicationConfiguration } from '../../config/configuration.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import {
  createPaginationMeta,
  normalizePagination,
} from '../../shared/pagination/pagination.helper.js';
import {
  getBusinessMonthKey,
  getBusinessMonthWindow,
} from '../../shared/time/business-time.js';
import type { BusinessMonthWindow } from '../../shared/time/business-time.js';
import { ActivityService } from '../activity/activity.service.js';
import { NotificationService } from '../notification/notification.service.js';
import { TeamRiskService } from '../notification/team-risk.service.js';
import {
  calculatePerformanceMetrics,
  calculateWorkloadMetrics,
} from '../performance/performance.calculator.js';
import { performanceTaskSelect } from '../performance/performance.select.js';
import { buildPerformanceMemberScopeWhere } from '../performance/policies/performance-scope.policy.js';
import { isTaskOverdue } from '../task/task.mapper.js';
import { TEAM_ERROR_CODE } from '../team/team.constant.js';
import { buildTeamScopeWhere } from '../team/team-scope.policy.js';
import {
  buildZonedCompletionTrend,
  calculateTaskKpis,
  calculateTopContributorTotals,
  createEmptyReportStatusCounts,
  createEmptyTopContributorContribution,
  createTaskStatusCountsFromTasks,
  isTaskDueSoon,
  selectTopContributorRanking,
  startOfZonedTrendWindow,
} from './dashboard.calculator.js';
import type {
  DashboardTopContributorCandidate,
  DashboardTopContributorCompletionSource,
  DashboardTopContributorRevisionSource,
} from './dashboard.calculator.js';
import {
  DASHBOARD_RECENT_LIMIT,
  DASHBOARD_TOP_CONTRIBUTOR_LIMIT,
  DASHBOARD_TOP_CONTRIBUTOR_MIN_COMPLETED_TASKS,
  DASHBOARD_TOP_CONTRIBUTOR_POLICY,
  DASHBOARD_TOP_CONTRIBUTOR_WINDOW,
  DASHBOARD_KPI_COMPARISON_WINDOW_DAYS,
  DashboardTrendDays,
} from './dashboard.constant.js';
import type {
  AdminDashboardOverview,
  AdminDashboardWorkload,
  DashboardContext,
  DashboardOverviewResponse,
  DashboardOperationalSnapshot,
  DashboardTaskMetricSource,
  DashboardTopContributorScope,
  DashboardTopContributorsResponse,
  DashboardTrendsResponse,
  DashboardKpiComparisonCounts,
  DashboardKpiComparisonResponse,
  DashboardWorkloadResponse,
  MemberDashboardOverview,
  MemberDashboardWorkload,
  MemberMonthlyThroughput,
  MemberWorkloadRow,
  PaginatedMemberWorkload,
  ReportStatusCounts,
  SuperAdminDashboardOverview,
  SuperAdminDashboardWorkload,
  TeamMonthlyThroughput,
  TeamWorkloadRow,
} from './dashboard.interface.js';
import type { DashboardTrendQueryDto } from './dto/dashboard-trend-query.dto.js';
import type { DashboardWorkloadQueryDto } from './dto/dashboard-workload-query.dto.js';

const TASK_REVIEW_QUEUE_STATUSES = new Set<TaskStatus>([
  TaskStatus.SUBMITTED,
  TaskStatus.RESUBMITTED,
]);

type DashboardMember = Prisma.UserGetPayload<{
  select: typeof dashboardMemberSelect;
}>;

const dashboardMemberSelect = {
  id: true,
  publicId: true,
  name: true,
  employeeId: true,
  designation: true,
  status: true,
  teamMembership: {
    select: {
      teamId: true,
      team: {
        select: {
          publicId: true,
          name: true,
        },
      },
    },
  },
} as const;

const dashboardTeamSelect = {
  id: true,
  publicId: true,
  name: true,
  adminId: true,
  admin: { select: { publicId: true } },
} as const;

@Injectable()
export class DashboardService {
  private readonly businessTimezone: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly activityService: ActivityService,
    private readonly notificationService: NotificationService,
    configService: ConfigService<ApplicationConfiguration, true>,
    private readonly teamRiskService?: TeamRiskService,
  ) {
    this.businessTimezone = configService.get('app.businessTimezone', {
      infer: true,
    });
  }

  async getAtRiskTeams(viewer: OperixViewer, now = new Date()) {
    if (!this.teamRiskService) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        APP_ERROR_CODE.FORBIDDEN,
        'Team risk service is unavailable.',
      );
    }
    return this.teamRiskService.getAdminRiskTeams(viewer, now);
  }

  async getOverview(viewer: OperixViewer): Promise<DashboardOverviewResponse> {
    const now = new Date();

    if (viewer.role === UserRole.SUPER_ADMIN) {
      return this.getSuperAdminOverview(viewer, now);
    }

    if (viewer.role === UserRole.ADMIN) {
      return this.getAdminOverview(viewer, now);
    }

    return this.getMemberOverview(viewer, now);
  }

  /**
   * Previous-period executive counts for the four KPI cards
   * (UI-FIDELITY-P2-C).
   *
   * A live task snapshot cannot say what a status *was*, so this reconstructs the
   * baseline from the immutable status log:
   *
   * - the population is every task that already existed at the baseline
   *   (`createdAt < baselineAt`) inside the viewer's normal scope;
   * - a task with `completedAt`/`cancelledAt` at or before the baseline is
   *   terminal then, which is stronger evidence than any log row;
   * - otherwise the last `TaskStatusHistory.toStatus` at or before the baseline
   *   is the status, defaulting to `PENDING` (the creation state) when none was
   *   recorded;
   * - `overdueTasks` applies the canonical rule *at the baseline instant*.
   *
   * The window is fixed server-side, and no count is backfilled or invented: the
   * caller compares these numbers with the current cards and, when a denominator
   * is zero, the UI shows an absence state instead of a percentage.
   */
  async getKpiComparison(
    viewer: OperixViewer,
  ): Promise<DashboardKpiComparisonResponse> {
    const now = new Date();
    const windowDays = DASHBOARD_KPI_COMPARISON_WINDOW_DAYS;
    const baselineAt = new Date(now.getTime() - windowDays * 86_400_000);
    const scope = this.buildTaskScopeWhere(viewer);

    const tasks = await this.prisma.task.findMany({
      where: { AND: [scope, { createdAt: { lt: baselineAt } }] },
      select: {
        id: true,
        dueAt: true,
        completedAt: true,
        cancelledAt: true,
      },
    });

    const terminalStatuses = new Set<TaskStatus>([
      TaskStatus.DRAFT,
      TaskStatus.COMPLETED,
      TaskStatus.CANCELLED,
    ]);

    const statusAtBaseline = new Map<string, TaskStatus>();
    if (tasks.length > 0) {
      const history = await this.prisma.taskStatusHistory.findMany({
        where: {
          changedAt: { lte: baselineAt },
          task: {
            is: { AND: [scope, { createdAt: { lt: baselineAt } }] },
          },
        },
        select: { taskId: true, toStatus: true },
        orderBy: { changedAt: 'asc' },
      });
      // Ascending order means the last write for a task is its latest status.
      for (const row of history) {
        statusAtBaseline.set(row.taskId, row.toStatus);
      }
    }

    const previous: DashboardKpiComparisonCounts = {
      totalTasks: tasks.length,
      completedTasks: 0,
      inProgressTasks: 0,
      overdueTasks: 0,
    };

    for (const task of tasks) {
      let status: TaskStatus;
      if (task.completedAt && task.completedAt <= baselineAt) {
        status = TaskStatus.COMPLETED;
      } else if (task.cancelledAt && task.cancelledAt <= baselineAt) {
        status = TaskStatus.CANCELLED;
      } else {
        status = statusAtBaseline.get(task.id) ?? TaskStatus.PENDING;
      }

      if (status === TaskStatus.COMPLETED) previous.completedTasks += 1;
      if (status === TaskStatus.IN_PROGRESS) previous.inProgressTasks += 1;
      if (
        task.dueAt &&
        task.dueAt < baselineAt &&
        !terminalStatuses.has(status)
      ) {
        previous.overdueTasks += 1;
      }
    }

    return {
      role: viewer.role,
      context: this.createContext(viewer, now),
      windowDays,
      baselineAt,
      previous,
    };
  }

  async getWorkload(
    viewer: OperixViewer,
    query: DashboardWorkloadQueryDto,
  ): Promise<DashboardWorkloadResponse> {
    const now = new Date();
    if (viewer.role === UserRole.SUPER_ADMIN) {
      return this.getSuperAdminWorkload(viewer, query, now);
    }

    if (viewer.role === UserRole.ADMIN) {
      return this.getAdminWorkload(viewer, query, now);
    }

    return this.getMemberWorkload(viewer, now);
  }

  async getTrends(
    viewer: OperixViewer,
    query: DashboardTrendQueryDto,
  ): Promise<DashboardTrendsResponse> {
    const now = new Date();
    const days = query.days ?? DashboardTrendDays.THIRTY;
    const start = startOfZonedTrendWindow(days, now, this.businessTimezone);
    const teamId = query.teamId
      ? await this.resolveTrendTeamId(viewer, query.teamId)
      : null;
    const tasks = await this.prisma.task.findMany({
      where: {
        AND: [
          this.buildTaskScopeWhere(viewer),
          ...(teamId ? [{ teamId }] : []),
          {
            completedAt: {
              gte: start,
              lte: now,
            },
          },
        ],
      },
      select: {
        completedAt: true,
      },
    });

    return {
      role: viewer.role,
      completionTrend: buildZonedCompletionTrend(
        tasks,
        days,
        now,
        this.businessTimezone,
      ),
      context: this.createContext(viewer, now),
    };
  }

  /**
   * Top Contributors leaderboard (UI-D05-C3-B1).
   *
   * Policy `COMPLETED_TASKS` v1: members ranked by the number of eligible
   * tasks they completed inside the reporting window. This is a
   * contribution-volume list, **not** a performance score. There is no
   * weighting, no coefficient, no difficulty model and no percentage output,
   * because none of those inputs exist in the data model.
   *
   * Attribution uses the established current-assignment V1 convention
   * (`taskAssignment.unassignedAt === null`). It deliberately does **not** use
   * `TaskStatusHistory.changedById`: on review approval that column holds the
   * reviewing Admin, not the contributing Member, so actor-based attribution
   * would credit managers for member work.
   *
   * The population is never paginated. `workload.byMember` and
   * `/performance/members` are pages, and a rank read off a page is an
   * inference rather than a measurement.
   */
  async getTopContributors(
    viewer: OperixViewer,
  ): Promise<DashboardTopContributorsResponse> {
    const now = new Date();
    const scope = this.resolveTopContributorScope(viewer);
    const windowStart = startOfZonedTrendWindow(
      DASHBOARD_TOP_CONTRIBUTOR_WINDOW.days,
      now,
      this.businessTimezone,
    );
    const window = { start: windowStart, endExclusive: now };
    const responseBase = {
      role: viewer.role,
      context: this.createContext(viewer, now),
      window: {
        key: DASHBOARD_TOP_CONTRIBUTOR_WINDOW.key,
        days: DASHBOARD_TOP_CONTRIBUTOR_WINDOW.days,
        start: window.start,
        endExclusive: window.endExclusive,
      },
      policy: {
        key: DASHBOARD_TOP_CONTRIBUTOR_POLICY.key,
        version: DASHBOARD_TOP_CONTRIBUTOR_POLICY.version,
        minimumCompletedTasks: DASHBOARD_TOP_CONTRIBUTOR_MIN_COMPLETED_TASKS,
      },
      scope,
    } satisfies Omit<
      DashboardTopContributorsResponse,
      'eligibleMemberCount' | 'entries' | 'self'
    >;

    /*
      Phase 1: the complete authorized candidate population.

      `buildPerformanceMemberScopeWhere` is the single existing definition of
      "which MEMBER accounts may this viewer assess?" - Super Admin sees every
      Member, an Admin sees exactly their current team scope, a Member sees
      only themselves. Reusing it means the leaderboard cannot drift away from
      the authorization rules the performance module already enforces.
    */
    const members = await this.prisma.user.findMany({
      where: buildPerformanceMemberScopeWhere(viewer),
      select: {
        id: true,
        publicId: true,
        name: true,
        status: true,
        teamMembership: {
          select: {
            team: { select: { name: true } },
          },
        },
      },
    });

    const candidates: DashboardTopContributorCandidate[] = members.map(
      (member) => ({
        id: member.id,
        publicId: member.publicId,
        name: member.name,
        status: member.status,
        teamName: member.teamMembership?.team.name ?? null,
      }),
    );

    if (candidates.length === 0) {
      // Nothing is authorized to rank, so no contribution query is issued at
      // all. A Member always resolves to exactly one candidate, so this branch
      // is reachable only for a role with an empty team scope.
      return {
        ...responseBase,
        eligibleMemberCount: 0,
        entries: [],
        self: scope === 'SELF' ? createEmptyTopContributorContribution() : null,
      };
    }

    const memberIds = candidates.map((candidate) => candidate.id);
    const taskScopeWhere = this.buildTopContributorTaskScopeWhere(viewer);

    /*
      Phase 2: completions and revision events, concurrently, once each.

      Both queries are bounded by the authorized member population *and* by the
      viewer's task scope, and both run before the ranking is applied.
    */
    const [completionRows, revisionRows] = await Promise.all([
      this.prisma.task.findMany({
        where: {
          AND: [
            taskScopeWhere,
            {
              status: TaskStatus.COMPLETED,
              completedAt: { gte: window.start, lt: window.endExclusive },
              assignments: {
                some: {
                  responsibleUserId: { in: memberIds },
                  unassignedAt: null,
                },
              },
            },
          ],
        },
        select: {
          completedAt: true,
          dueAt: true,
          assignments: {
            where: { unassignedAt: null },
            select: { responsibleUserId: true },
          },
        },
      }),
      this.prisma.taskReview.findMany({
        where: {
          action: TaskReviewAction.REQUEST_REVISION,
          reviewedAt: { gte: window.start, lt: window.endExclusive },
          submission: {
            submittedById: { in: memberIds },
            task: { is: taskScopeWhere },
          },
        },
        select: {
          reviewedAt: true,
          submission: { select: { submittedById: true } },
        },
      }),
    ]);

    const completions: DashboardTopContributorCompletionSource[] =
      completionRows.map((row) => ({
        completedAt: row.completedAt,
        dueAt: row.dueAt,
        responsibleUserIds: row.assignments.map(
          (assignment) => assignment.responsibleUserId,
        ),
      }));

    const revisions: DashboardTopContributorRevisionSource[] = revisionRows.map(
      (row) => ({
        submittedById: row.submission.submittedById,
        reviewedAt: row.reviewedAt,
      }),
    );

    const totalsByMemberId = calculateTopContributorTotals(
      completions,
      revisions,
      window,
    );

    if (scope === 'SELF') {
      /*
        A Member never receives ranked entries. `entries` stays empty and the
        payload carries only their own totals, so no organization-wide or
        team-wide ordering can be inferred from the response.
      */
      const self =
        totalsByMemberId.get(viewer.userId) ??
        createEmptyTopContributorContribution();

      return {
        ...responseBase,
        eligibleMemberCount:
          self.completedTasks >= DASHBOARD_TOP_CONTRIBUTOR_MIN_COMPLETED_TASKS
            ? 1
            : 0,
        entries: [],
        self,
      };
    }

    const { eligibleMemberCount, entries } = selectTopContributorRanking({
      candidates,
      totalsByMemberId,
      minimumCompletedTasks: DASHBOARD_TOP_CONTRIBUTOR_MIN_COMPLETED_TASKS,
      limit: DASHBOARD_TOP_CONTRIBUTOR_LIMIT,
    });

    return {
      ...responseBase,
      eligibleMemberCount,
      entries,
      self: null,
    };
  }

  private resolveTopContributorScope(
    viewer: OperixViewer,
  ): DashboardTopContributorScope {
    if (viewer.role === UserRole.SUPER_ADMIN) return 'ORGANIZATION';
    if (viewer.role === UserRole.ADMIN) return 'TEAM';

    return 'SELF';
  }

  /**
   * Task-scope predicate applied to both the completion and the revision
   * query (D-2).
   *
   * An Admin ranking is restricted to tasks that belong to the Admin's
   * authorized teams. GLOBAL/teamless tasks are excluded on purpose: the Admin
   * Dashboard KPIs already count only team-scoped work, and a leaderboard that
   * silently included work the rest of that dashboard cannot see would make
   * the two surfaces disagree. A Super Admin already reads every task, so
   * GLOBAL work is included there.
   *
   * A Member needs no task filter: the member-id predicate already restricts
   * the query to work they are currently responsible for.
   */
  private buildTopContributorTaskScopeWhere(
    viewer: OperixViewer,
  ): Prisma.TaskWhereInput {
    if (viewer.role === UserRole.ADMIN) {
      return this.buildAdminTaskWhere(this.getAdminTeamIds(viewer));
    }

    return {};
  }

  async getWorkloadForExport(
    viewer: OperixViewer,
    now: Date,
    takeMembers: number,
  ): Promise<DashboardWorkloadResponse> {
    if (viewer.role === UserRole.SUPER_ADMIN) {
      const [teams, members] = await Promise.all([
        this.loadTeamWorkloadRows({}, now),
        this.loadAllMemberWorkloadRows(
          {
            role: UserRole.MEMBER,
          },
          now,
          takeMembers,
        ),
      ]);

      return {
        role: viewer.role,
        byTeam: teams,
        byMember: members,
        context: this.createContext(viewer, now),
      };
    }

    if (viewer.role === UserRole.ADMIN) {
      const teamIds = this.getAdminTeamIds(viewer);
      const taskWhere = this.buildAdminTaskWhere(teamIds);
      const [tasks, byMember] = await Promise.all([
        this.loadTasksForMetrics(taskWhere),
        this.loadAllMemberWorkloadRows(
          {
            role: UserRole.MEMBER,
            teamMembership: {
              teamId: {
                in: teamIds,
              },
            },
          },
          now,
          takeMembers,
        ),
      ]);
      const performance = calculatePerformanceMetrics(tasks, []);
      const workload = calculateWorkloadMetrics(tasks, now);

      return {
        role: viewer.role,
        teamSummary: {
          performance: {
            totalTasks: performance.totalTasks,
            eligibleTasks: performance.eligibleTasks,
            completedTasks: performance.completedTasks,
            cancelledTasks: performance.cancelledTasks,
            completionRate: performance.completionRate,
          },
          workload,
          reviewQueueTasks: tasks.filter((task) =>
            TASK_REVIEW_QUEUE_STATUSES.has(task.status),
          ).length,
          revisionRequiredTasks: tasks.filter(
            (task) => task.status === TaskStatus.REVISION_REQUIRED,
          ).length,
        },
        byMember,
        context: this.createContext(viewer, now),
      };
    }

    return this.getMemberWorkload(viewer, now);
  }

  async getTrendsForExport(
    viewer: OperixViewer,
    days: DashboardTrendDays,
    now: Date,
  ): Promise<DashboardTrendsResponse> {
    const start = startOfZonedTrendWindow(days, now, this.businessTimezone);
    const tasks = await this.prisma.task.findMany({
      where: {
        AND: [
          this.buildTaskScopeWhere(viewer),
          {
            completedAt: {
              gte: start,
              lte: now,
            },
          },
        ],
      },
      select: {
        completedAt: true,
      },
    });

    return {
      role: viewer.role,
      completionTrend: buildZonedCompletionTrend(
        tasks,
        days,
        now,
        this.businessTimezone,
      ),
      context: this.createContext(viewer, now),
    };
  }

  async getOperationalSnapshot(
    viewer: OperixViewer,
    days: DashboardTrendDays,
    memberLimit: number,
  ): Promise<DashboardOperationalSnapshot> {
    const now = new Date();

    if (viewer.role === UserRole.SUPER_ADMIN) {
      const [overview, workload, trends] = await Promise.all([
        this.getSuperAdminOverview(viewer, now),
        this.getSuperAdminWorkload(
          viewer,
          { page: 1, limit: memberLimit },
          now,
        ),
        this.getTrendsForExport(viewer, days, now),
      ]);

      return { role: viewer.role, asOf: now, days, overview, workload, trends };
    }

    if (viewer.role === UserRole.ADMIN) {
      const [overview, workload, trends] = await Promise.all([
        this.getAdminOverview(viewer, now),
        this.getAdminWorkload(viewer, { page: 1, limit: memberLimit }, now),
        this.getTrendsForExport(viewer, days, now),
      ]);

      return { role: viewer.role, asOf: now, days, overview, workload, trends };
    }

    throw new AppException(
      HttpStatus.FORBIDDEN,
      APP_ERROR_CODE.FORBIDDEN,
      'You do not have access to this resource.',
    );
  }

  async getAiOperationalSnapshot(
    viewer: OperixViewer,
    days: number,
    memberLimit: number,
    timezone: string,
  ): Promise<DashboardOperationalSnapshot> {
    const now = new Date();
    const periodStart = startOfZonedTrendWindow(days, now, timezone);

    if (viewer.role === UserRole.SUPER_ADMIN) {
      const [overview, workload, resolvedTrends] = await Promise.all([
        this.getSuperAdminOverview(viewer, now),
        this.getSuperAdminWorkload(
          viewer,
          { page: 1, limit: memberLimit },
          now,
        ),
        this.getAiTrends(viewer, days, now, timezone),
      ]);
      return {
        role: viewer.role,
        asOf: now,
        periodStart,
        days,
        overview,
        workload,
        trends: resolvedTrends,
      };
    }

    if (viewer.role === UserRole.ADMIN) {
      const [overview, workload, resolvedTrends] = await Promise.all([
        this.getAdminOverview(viewer, now),
        this.getAdminWorkload(viewer, { page: 1, limit: memberLimit }, now),
        this.getAiTrends(viewer, days, now, timezone),
      ]);
      return {
        role: viewer.role,
        asOf: now,
        periodStart,
        days,
        overview,
        workload,
        trends: resolvedTrends,
      };
    }

    throw new AppException(
      HttpStatus.FORBIDDEN,
      APP_ERROR_CODE.FORBIDDEN,
      'You do not have access to this resource.',
    );
  }

  private async getAiTrends(
    viewer: OperixViewer,
    days: number,
    now: Date,
    timezone: string,
  ): Promise<DashboardTrendsResponse> {
    const start = startOfZonedTrendWindow(days, now, timezone);
    const tasks = await this.prisma.task.findMany({
      where: {
        AND: [
          this.buildTaskScopeWhere(viewer),
          { completedAt: { gte: start, lte: now } },
        ],
      },
      select: { completedAt: true },
    });
    return {
      role: viewer.role,
      completionTrend: buildZonedCompletionTrend(tasks, days, now, timezone),
      context: this.createContext(viewer, now),
    };
  }

  private async getSuperAdminOverview(
    viewer: OperixViewer,
    now: Date,
  ): Promise<SuperAdminDashboardOverview> {
    const monthWindow = getBusinessMonthWindow(now, this.businessTimezone);
    const [
      totalAdmins,
      totalMembers,
      tasks,
      monthlyReportStatusCounts,
      pendingManagementReports,
      revisionRequiredManagementReports,
      recentActivity,
    ] = await Promise.all([
      this.prisma.user.count({ where: { role: UserRole.ADMIN } }),
      this.prisma.user.count({ where: { role: UserRole.MEMBER } }),
      this.loadTasksForMetrics({}),
      this.loadReportStatusCounts({
        createdAt: {
          gte: monthWindow.start,
          lt: monthWindow.endExclusive,
        },
      }),
      this.prisma.managementReport.count({
        where: { status: ManagementReportStatus.SUBMITTED },
      }),
      this.prisma.managementReport.count({
        where: { status: ManagementReportStatus.REVISION_REQUIRED },
      }),
      this.activityService.listPreview(viewer, DASHBOARD_RECENT_LIMIT),
    ]);
    const kpis = calculateTaskKpis(tasks, now);
    const managementReportBreakdown = {
      period: getBusinessMonthKey(now, this.businessTimezone),
      start: monthWindow.start,
      endExclusive: monthWindow.endExclusive,
      timezone: this.businessTimezone,
      total: Object.values(monthlyReportStatusCounts).reduce(
        (total, count) => total + count,
        0,
      ),
      counts: monthlyReportStatusCounts,
    };

    return {
      role: viewer.role,
      kpis: {
        totalAdmins,
        totalMembers,
        totalTasks: kpis.totalTasks,
        activeTasks: kpis.activeTasks,
        completedTasks: kpis.completedTasks,
        cancelledTasks: kpis.cancelledTasks,
        overdueTasks: kpis.overdueTasks,
        taskReviewQueue: kpis.reviewQueueTasks,
        revisionRequiredTasks: kpis.revisionRequiredTasks,
        pendingManagementReports,
        revisionRequiredManagementReports,
        completionRate: kpis.completionRate,
      },
      taskStatusCounts: kpis.statusCounts,
      // The breakdown is scoped to the current business month. Pending-review
      // KPIs above stay live so unfinished reports never disappear on the 1st.
      managementReportStatusCounts: monthlyReportStatusCounts,
      managementReportBreakdown,
      recentActivity,
      context: this.createContext(viewer, now),
    };
  }

  private async getAdminOverview(
    viewer: OperixViewer,
    now: Date,
  ): Promise<AdminDashboardOverview> {
    const teamIds = this.getAdminTeamIds(viewer);
    const taskWhere = this.buildAdminTaskWhere(teamIds);
    const [totalMembers, tasks, reportStatusCounts, recentActivity] =
      await Promise.all([
        this.prisma.teamMember.count({
          where: {
            teamId: {
              in: teamIds,
            },
          },
        }),
        this.loadTasksForMetrics(taskWhere),
        this.loadReportStatusCounts({ adminId: viewer.userId }),
        this.activityService.listPreview(viewer, DASHBOARD_RECENT_LIMIT),
      ]);
    const kpis = calculateTaskKpis(tasks, now);

    return {
      role: viewer.role,
      kpis: {
        totalMembers,
        totalTeamTasks: kpis.totalTasks,
        activeTeamTasks: kpis.activeTasks,
        completedTasks: kpis.completedTasks,
        overdueTasks: kpis.overdueTasks,
        reviewQueueTasks: kpis.reviewQueueTasks,
        revisionRequiredTasks: kpis.revisionRequiredTasks,
        dueSoonTasks: tasks.filter((task) => isTaskDueSoon(task, now)).length,
        scopedCompletionRate: kpis.completionRate,
        myDraftReports: reportStatusCounts[ManagementReportStatus.DRAFT],
        mySubmittedReports:
          reportStatusCounts[ManagementReportStatus.SUBMITTED],
        myRevisionRequiredReports:
          reportStatusCounts[ManagementReportStatus.REVISION_REQUIRED],
      },
      taskStatusCounts: kpis.statusCounts,
      recentActivity,
      context: this.createContext(viewer, now),
    };
  }

  private async getMemberOverview(
    viewer: OperixViewer,
    now: Date,
  ): Promise<MemberDashboardOverview> {
    const [tasks, unread, recentNotifications] = await Promise.all([
      this.loadTasksForMetrics(this.buildMemberTaskWhere(viewer.userId)),
      this.notificationService.getUnreadCount(viewer),
      this.notificationService.listPreview(viewer, DASHBOARD_RECENT_LIMIT),
    ]);
    const performance = calculatePerformanceMetrics(tasks, []);
    const workload = calculateWorkloadMetrics(tasks, now);

    return {
      role: viewer.role,
      kpis: {
        myActiveTasks: workload.activeTasks,
        overdueTasks: workload.overdueTasks,
        dueSoonTasks: tasks.filter((task) => isTaskDueSoon(task, now)).length,
        revisionRequiredTasks: tasks.filter(
          (task) => task.status === TaskStatus.REVISION_REQUIRED,
        ).length,
        completedTasks: performance.completedTasks,
        completionRate: performance.completionRate,
        onTimeRate: performance.onTimeRate,
        averageCompletionMinutes: performance.averageCompletionMinutes,
        unreadNotificationCount: unread.count,
      },
      taskStatusCounts: workload.statusCounts,
      recentNotifications,
      context: this.createContext(viewer, now),
    };
  }

  private async getSuperAdminWorkload(
    viewer: OperixViewer,
    query: DashboardWorkloadQueryDto,
    now: Date,
  ): Promise<SuperAdminDashboardWorkload> {
    const [teams, members] = await Promise.all([
      this.loadTeamWorkloadRows({}, now),
      this.loadPaginatedMemberWorkloadRows(
        {
          role: UserRole.MEMBER,
        },
        query,
        now,
      ),
    ]);

    return {
      role: viewer.role,
      byTeam: teams,
      byMember: members,
      context: this.createContext(viewer, now),
    };
  }

  private async getAdminWorkload(
    viewer: OperixViewer,
    query: DashboardWorkloadQueryDto,
    now: Date,
  ): Promise<AdminDashboardWorkload> {
    const teamIds = this.getAdminTeamIds(viewer);
    const taskWhere = this.buildAdminTaskWhere(teamIds);
    const [tasks, byMember] = await Promise.all([
      this.loadTasksForMetrics(taskWhere),
      this.loadPaginatedMemberWorkloadRows(
        {
          role: UserRole.MEMBER,
          teamMembership: {
            teamId: {
              in: teamIds,
            },
          },
        },
        query,
        now,
      ),
    ]);
    const performance = calculatePerformanceMetrics(tasks, []);
    const workload = calculateWorkloadMetrics(tasks, now);

    return {
      role: viewer.role,
      teamSummary: {
        performance: {
          totalTasks: performance.totalTasks,
          eligibleTasks: performance.eligibleTasks,
          completedTasks: performance.completedTasks,
          cancelledTasks: performance.cancelledTasks,
          completionRate: performance.completionRate,
        },
        workload,
        reviewQueueTasks: tasks.filter((task) =>
          TASK_REVIEW_QUEUE_STATUSES.has(task.status),
        ).length,
        revisionRequiredTasks: tasks.filter(
          (task) => task.status === TaskStatus.REVISION_REQUIRED,
        ).length,
      },
      byMember,
      context: this.createContext(viewer, now),
    };
  }

  private async getMemberWorkload(
    viewer: OperixViewer,
    now: Date,
  ): Promise<MemberDashboardWorkload> {
    const member = await this.prisma.user.findUnique({
      where: {
        id: viewer.userId,
      },
      select: dashboardMemberSelect,
    });

    const [self] = await this.buildMemberWorkloadRows(
      member ? [member] : [],
      now,
    );

    return {
      role: viewer.role,
      self:
        self ??
        this.createEmptyMemberWorkload({
          id: viewer.userId,
          publicId: '',
          name: '',
          employeeId: null,
          designation: null,
          status: viewer.status,
          teamMembership: null,
        }),
      context: this.createContext(viewer, now),
    };
  }

  private async loadTeamWorkloadRows(
    where: Prisma.TeamWhereInput,
    now: Date,
  ): Promise<TeamWorkloadRow[]> {
    const teams = await this.prisma.team.findMany({
      where,
      select: dashboardTeamSelect,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });

    if (teams.length === 0) {
      return [];
    }

    const teamIds = teams.map((team) => team.id);
    const monthWindow = getBusinessMonthWindow(now, this.businessTimezone);
    const [
      memberRows,
      tasks,
      monthlyAssignments,
      monthlyCompletions,
      monthlyReviews,
    ] = await Promise.all([
      this.prisma.teamMember.findMany({
        where: {
          teamId: {
            in: teamIds,
          },
        },
        select: {
          teamId: true,
          member: {
            select: {
              status: true,
            },
          },
        },
      }),
      this.prisma.task.findMany({
        where: {
          status: { not: TaskStatus.DRAFT },
          teamId: {
            in: teamIds,
          },
        },
        select: {
          teamId: true,
          ...performanceTaskSelect,
        },
      }),
      this.prisma.taskAssignment.findMany({
        where: {
          assignedAt: {
            gte: monthWindow.start,
            lt: monthWindow.endExclusive,
          },
          task: {
            status: { not: TaskStatus.DRAFT },
            teamId: {
              in: teamIds,
            },
          },
        },
        select: {
          task: {
            select: {
              teamId: true,
            },
          },
        },
      }),
      this.prisma.task.findMany({
        where: {
          teamId: {
            in: teamIds,
          },
          completedAt: {
            gte: monthWindow.start,
            lt: monthWindow.endExclusive,
          },
        },
        select: {
          teamId: true,
        },
      }),
      this.prisma.taskReview.findMany({
        where: {
          reviewedAt: {
            gte: monthWindow.start,
            lt: monthWindow.endExclusive,
          },
          submission: {
            task: {
              teamId: {
                in: teamIds,
              },
            },
          },
        },
        select: {
          submission: {
            select: {
              task: {
                select: {
                  teamId: true,
                },
              },
            },
          },
        },
      }),
    ]);

    return teams.map((team) => {
      const teamMembers = memberRows.filter(
        (member) => member.teamId === team.id,
      );
      const teamTasks = tasks.filter((task) => task.teamId === team.id);
      const workload = calculateWorkloadMetrics(teamTasks, now);
      const monthly: TeamMonthlyThroughput = {
        assigned: monthlyAssignments.filter(
          (assignment) => assignment.task.teamId === team.id,
        ).length,
        completed: monthlyCompletions.filter((task) => task.teamId === team.id)
          .length,
        reviewsCompleted: monthlyReviews.filter(
          (review) => review.submission.task.teamId === team.id,
        ).length,
      };

      return {
        teamId: team.publicId,
        teamName: team.name,
        adminId: team.admin.publicId,
        memberCount: teamMembers.length,
        activeMemberCount: teamMembers.filter(
          (member) => member.member.status === UserStatus.ACTIVE,
        ).length,
        activeTasks: workload.activeTasks,
        overdueTasks: workload.overdueTasks,
        reviewQueueTasks: teamTasks.filter((task) =>
          TASK_REVIEW_QUEUE_STATUSES.has(task.status),
        ).length,
        revisionRequiredTasks: teamTasks.filter(
          (task) => task.status === TaskStatus.REVISION_REQUIRED,
        ).length,
        statusCounts: workload.statusCounts,
        monthly,
      };
    });
  }

  private async loadPaginatedMemberWorkloadRows(
    where: Prisma.UserWhereInput,
    query: DashboardWorkloadQueryDto,
    now: Date,
  ) {
    const normalized = normalizePagination(query);
    const members = await this.prisma.user.findMany({
      where,
      select: dashboardMemberSelect,
    });
    const rows = await this.buildMemberWorkloadRows(members, now);
    const sorted = rows.sort(compareMemberWorkloadRows);
    const data = sorted.slice(
      normalized.skip,
      normalized.skip + normalized.take,
    );

    return {
      data,
      meta: createPaginationMeta({
        page: normalized.page,
        limit: normalized.limit,
        total: sorted.length,
      }),
    };
  }

  private async loadAllMemberWorkloadRows(
    where: Prisma.UserWhereInput,
    now: Date,
    take: number,
  ): Promise<PaginatedMemberWorkload> {
    const members = await this.prisma.user.findMany({
      where,
      select: dashboardMemberSelect,
      take,
    });
    const rows = await this.buildMemberWorkloadRows(members, now);
    const sorted = rows.sort(compareMemberWorkloadRows);

    return {
      data: sorted,
      meta: createPaginationMeta({
        page: 1,
        limit: sorted.length,
        total: sorted.length,
      }),
    };
  }

  private async buildMemberWorkloadRows(
    members: DashboardMember[],
    now: Date,
  ): Promise<MemberWorkloadRow[]> {
    if (members.length === 0) {
      return [];
    }

    /*
      Current-assignment attribution is intentional for V1.
      Reassignment performance-credit semantics must be decided before
      Task reassignment is introduced.
    */
    const memberIds = members.map((member) => member.id);
    const monthWindow = getBusinessMonthWindow(now, this.businessTimezone);
    const [assignments, monthlyAssignments, monthlyTasks] = await Promise.all([
      this.prisma.taskAssignment.findMany({
        where: {
          responsibleUserId: {
            in: memberIds,
          },
          unassignedAt: null,
        },
        select: {
          responsibleUserId: true,
          task: {
            select: performanceTaskSelect,
          },
        },
      }),
      // Assignment events inside the month, including tasks reassigned away
      // afterwards. Current-state workload below stays live and is unaffected.
      this.prisma.taskAssignment.findMany({
        where: {
          responsibleUserId: {
            in: memberIds,
          },
          assignedAt: {
            gte: monthWindow.start,
            lt: monthWindow.endExclusive,
          },
        },
        select: {
          responsibleUserId: true,
        },
      }),
      this.prisma.task.findMany({
        where: {
          assignments: {
            some: {
              responsibleUserId: {
                in: memberIds,
              },
              unassignedAt: null,
            },
          },
          OR: [
            {
              completedAt: {
                gte: monthWindow.start,
                lt: monthWindow.endExclusive,
              },
            },
            {
              createdAt: {
                gte: monthWindow.start,
                lt: monthWindow.endExclusive,
              },
            },
          ],
        },
        select: {
          createdAt: true,
          completedAt: true,
          dueAt: true,
          status: true,
          assignments: {
            where: {
              unassignedAt: null,
            },
            select: {
              responsibleUserId: true,
            },
          },
        },
      }),
    ]);
    const tasksByMemberId = new Map<string, DashboardTaskMetricSource[]>();

    for (const assignment of assignments) {
      const existing = tasksByMemberId.get(assignment.responsibleUserId) ?? [];
      existing.push(assignment.task);
      tasksByMemberId.set(assignment.responsibleUserId, existing);
    }

    const monthlyByMemberId = buildMemberMonthlyThroughput(
      monthlyTasks,
      monthWindow,
      now,
    );
    const assignedByMemberId = new Map<string, number>();

    for (const assignment of monthlyAssignments) {
      assignedByMemberId.set(
        assignment.responsibleUserId,
        (assignedByMemberId.get(assignment.responsibleUserId) ?? 0) + 1,
      );
    }

    return members.map((member) => {
      const tasks = tasksByMemberId.get(member.id) ?? [];
      const workload = calculateWorkloadMetrics(tasks, now);
      const monthly = monthlyByMemberId.get(member.id) ?? emptyMemberMonthly();

      return {
        memberId: member.publicId,
        name: member.name,
        employeeId: member.employeeId,
        designation: member.designation,
        status: member.status,
        teamId: member.teamMembership?.team.publicId ?? null,
        teamName: member.teamMembership?.team.name ?? null,
        activeTasks: workload.activeTasks,
        overdueTasks: workload.overdueTasks,
        statusCounts: workload.statusCounts,
        activePriorityCounts: workload.activePriorityCounts,
        monthly: {
          ...monthly,
          assigned: assignedByMemberId.get(member.id) ?? 0,
        },
      };
    });
  }

  private async loadTasksForMetrics(
    where: Prisma.TaskWhereInput,
  ): Promise<DashboardTaskMetricSource[]> {
    return this.prisma.task.findMany({
      where,
      select: performanceTaskSelect,
    });
  }

  private async loadReportStatusCounts(
    where: Prisma.ManagementReportWhereInput,
  ): Promise<ReportStatusCounts> {
    const counts = createEmptyReportStatusCounts();
    const rows = await this.prisma.managementReport.groupBy({
      by: ['status'],
      where,
      _count: {
        status: true,
      },
    });

    for (const row of rows) {
      counts[row.status] = row._count.status;
    }

    return counts;
  }

  /**
   * Resolves an optional Team window for `/dashboard/trends` (UI-KPI-T1).
   *
   * Membership is checked against the canonical Team scope policy, so an Admin
   * can only trend a Team they own and a Member is rejected outright. The
   * internal Team id is returned and the task predicate still passes through the
   * caller's normal task scope, so the two filters cannot disagree.
   */
  private async resolveTrendTeamId(
    viewer: OperixViewer,
    teamPublicId: string,
  ): Promise<string> {
    if (viewer.role === UserRole.MEMBER) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        APP_ERROR_CODE.FORBIDDEN,
        'You do not have access to this resource.',
      );
    }

    const team = await this.prisma.team.findFirst({
      where: {
        publicId: teamPublicId,
        AND: [buildTeamScopeWhere(viewer)],
      },
      select: { id: true },
    });

    if (!team) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        TEAM_ERROR_CODE.TEAM_NOT_FOUND,
        'Team not found.',
      );
    }

    return team.id;
  }

  private buildTaskScopeWhere(viewer: OperixViewer): Prisma.TaskWhereInput {
    if (viewer.role === UserRole.SUPER_ADMIN) {
      return { status: { not: TaskStatus.DRAFT } };
    }

    if (viewer.role === UserRole.ADMIN) {
      return this.buildAdminTaskWhere(this.getAdminTeamIds(viewer));
    }

    return this.buildMemberTaskWhere(viewer.userId);
  }

  private buildAdminTaskWhere(teamIds: string[]): Prisma.TaskWhereInput {
    return {
      status: { not: TaskStatus.DRAFT },
      teamId: {
        in: teamIds,
      },
    };
  }

  private buildMemberTaskWhere(memberId: string): Prisma.TaskWhereInput {
    return {
      status: { not: TaskStatus.DRAFT },
      assignments: {
        some: {
          responsibleUserId: memberId,
          unassignedAt: null,
        },
      },
    };
  }

  private getAdminTeamIds(viewer: OperixViewer): string[] {
    return viewer.scope.type === 'ADMIN' ? viewer.scope.teamIds : [];
  }

  private createContext(viewer: OperixViewer, now: Date): DashboardContext {
    return {
      role: viewer.role,
      asOf: now,
    };
  }

  private createEmptyMemberWorkload(
    member: DashboardMember,
  ): MemberWorkloadRow {
    const workload = calculateWorkloadMetrics([], new Date());

    return {
      memberId: member.publicId,
      name: member.name,
      employeeId: member.employeeId,
      designation: member.designation,
      status: member.status,
      teamId: member.teamMembership?.team.publicId ?? null,
      teamName: member.teamMembership?.team.name ?? null,
      activeTasks: workload.activeTasks,
      overdueTasks: workload.overdueTasks,
      statusCounts: createTaskStatusCountsFromTasks([]),
      activePriorityCounts: workload.activePriorityCounts,
      monthly: emptyMemberMonthly(),
    };
  }
}

function compareMemberWorkloadRows(
  left: MemberWorkloadRow,
  right: MemberWorkloadRow,
): number {
  return (
    right.activeTasks - left.activeTasks ||
    right.overdueTasks - left.overdueTasks ||
    left.name.localeCompare(right.name) ||
    left.memberId.localeCompare(right.memberId)
  );
}

interface MonthlyMemberTaskSource {
  createdAt: Date;
  completedAt: Date | null;
  dueAt: Date | null;
  status: TaskStatus;
  assignments: { responsibleUserId: string }[];
}

function buildMemberMonthlyThroughput(
  tasks: MonthlyMemberTaskSource[],
  window: BusinessMonthWindow,
  now: Date,
): Map<string, MemberMonthlyThroughput> {
  const result = new Map<string, MemberMonthlyThroughput>();

  for (const task of tasks) {
    const completedInWindow =
      task.completedAt !== null &&
      task.completedAt >= window.start &&
      task.completedAt < window.endExclusive;
    const createdInWindow =
      task.createdAt >= window.start && task.createdAt < window.endExclusive;
    const overdueCreated = createdInWindow && isTaskOverdue(task, now);

    for (const assignment of task.assignments) {
      const entry =
        result.get(assignment.responsibleUserId) ?? emptyMemberMonthly();

      if (completedInWindow && task.completedAt !== null) {
        entry.completed += 1;

        if (task.dueAt !== null && task.completedAt <= task.dueAt) {
          entry.onTime += 1;
        }
      }

      if (overdueCreated) {
        entry.overdueCreated += 1;
      }

      result.set(assignment.responsibleUserId, entry);
    }
  }

  return result;
}

function emptyMemberMonthly(): MemberMonthlyThroughput {
  return {
    assigned: 0,
    completed: 0,
    onTime: 0,
    overdueCreated: 0,
  };
}
