import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  KpiTargetCadence,
  KpiTargetMetric,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import {
  calendarWeekKey,
  isValidBusinessPeriod,
} from '../../shared/time/business-time.js';
import {
  calendarMonth,
  compareTarget,
  completionCountsByPeriod,
  monthWindow,
  periodWindow,
  scopeKey,
  summarizeAttainment,
  targetUnavailableReason,
} from './kpi-calculations.js';
import type {
  CreateKpiObjectiveDto,
  ReadKpiPeriodDto,
  ReadKpiWorkspaceDto,
  SetKpiTargetDto,
  UpdateKpiObjectiveDto,
} from './kpi.dto.js';

const publicTeam = { publicId: true, name: true } as const;
const scopeLabel = (team: { publicId: string; name: string } | null) =>
  team ? { id: team.publicId, name: team.name } : null;

function normalizeOptionalText(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

@Injectable()
export class KpiService {
  private readonly timezone: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.timezone = config.getOrThrow<string>('app.businessTimezone');
  }

  async read(viewer: OperixViewer, query: ReadKpiWorkspaceDto) {
    this.assertRole(viewer, false);
    const now = new Date();
    const currentPeriod = calendarMonth(now, this.timezone);
    const period = query.period ?? currentPeriod;
    const window = monthWindow(period, this.timezone);

    return this.prisma.$transaction(
      async (tx) => {
        const teamId = await this.resolveTeam(tx, viewer, query.teamId);
        const scope = this.targetScope(viewer, teamId);

        const [objectives, targets] = await Promise.all([
          tx.kpiObjective.findMany({
            where: scope,
            take: 101,
            orderBy: [{ createdAt: 'desc' }, { publicId: 'desc' }],
            select: {
              publicId: true,
              title: true,
              description: true,
              teamId: true,
              team: { select: publicTeam },
              tasks: {
                select: {
                  task: {
                    select: {
                      publicId: true,
                      title: true,
                      referenceCode: true,
                      teamId: true,
                      status: true,
                    },
                  },
                },
              },
            },
          }),
          tx.kpiTarget.findMany({
            where: {
              ...scope,
              cadence: KpiTargetCadence.MONTHLY,
              period: { in: window.periods },
            },
            orderBy: [{ period: 'asc' }, { teamId: 'asc' }, { metric: 'asc' }],
            select: {
              publicId: true,
              teamId: true,
              team: { select: publicTeam },
              period: true,
              cadence: true,
              metric: true,
              target: true,
            },
          }),
        ]);

        const measuredTargets = targets.filter(
          (target) => target.period <= currentPeriod,
        );
        const completionRows = measuredTargets.length
          ? await this.loadCompletionRows(tx, measuredTargets, {
              start: window.start,
              endExclusive: window.end,
              now,
            })
          : [];
        const counts = completionCountsByPeriod(
          completionRows,
          this.timezone,
          KpiTargetCadence.MONTHLY,
        );
        const comparisons = targets.map((target) => {
          const value = Number(target.target);
          const targetCounts = counts.get(
            `${scopeKey(target.teamId)}/${target.period}`,
          );
          const future = target.period > currentPeriod;
          const comparison = compareTarget(
            target.metric,
            value,
            targetCounts,
            future,
          );
          return {
            id: target.publicId,
            team: scopeLabel(target.team),
            period: target.period,
            cadence: target.cadence,
            metric: target.metric,
            target: value,
            ...comparison,
            unavailableReason: targetUnavailableReason(
              target.metric,
              targetCounts,
              future,
            ),
            goalAchieved: comparison.met === true,
          };
        });
        const selected = comparisons.filter(
          (target) => target.period === period,
        );
        const summary = summarizeAttainment(selected);
        const below = summary.measurable - summary.met;

        return {
          period,
          currentPeriod,
          currentWeek: calendarWeekKey(now, this.timezone),
          objectives: objectives.slice(0, 100).map((objective) => {
            const scopedTasks = objective.tasks
              .map(({ task }) => task)
              .filter(
                (task) =>
                  objective.teamId === null || task.teamId === objective.teamId,
              );
            const eligible = scopedTasks.filter(
              (task) =>
                task.status !== TaskStatus.CANCELLED &&
                task.status !== TaskStatus.DRAFT,
            );
            const completed = eligible.filter(
              (task) => task.status === TaskStatus.COMPLETED,
            ).length;
            return {
              id: objective.publicId,
              title: objective.title,
              description: objective.description,
              team: scopeLabel(objective.team),
              eligible: eligible.length,
              completed,
              progress: eligible.length
                ? Number(((100 * completed) / eligible.length).toFixed(2))
                : null,
              linkedTasks: scopedTasks.map((task) => ({
                id: task.publicId,
                title: task.title,
                referenceCode: task.referenceCode,
                status: task.status,
              })),
            };
          }),
          objectivesTruncated: objectives.length > 100,
          targets: selected,
          monthly: window.periods.map((month) => ({
            period: month,
            ...summarizeAttainment(
              comparisons.filter((target) => target.period === month),
            ),
          })),
          insights: this.buildInsights(selected, summary, period),
          recommendations: this.buildRecommendations(
            selected,
            summary,
            below,
            period,
            currentPeriod,
          ),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async readPeriods(viewer: OperixViewer, query: ReadKpiPeriodDto) {
    this.assertRole(viewer, false);
    const now = new Date();
    const cadence = query.cadence ?? KpiTargetCadence.MONTHLY;
    const currentPeriod =
      cadence === KpiTargetCadence.WEEKLY
        ? calendarWeekKey(now, this.timezone)
        : calendarMonth(now, this.timezone);
    const period = query.period ?? currentPeriod;
    if (!isValidBusinessPeriod(period, cadence)) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        cadence === KpiTargetCadence.WEEKLY
          ? 'Weekly KPI periods must use the ISO week format YYYY-Www.'
          : 'Monthly KPI periods must use the YYYY-MM format.',
      );
    }
    const window = periodWindow(period, cadence, this.timezone);

    return this.prisma.$transaction(
      async (tx) => {
        const teamId = await this.resolveTeam(tx, viewer, query.teamId);
        const scope = this.targetScope(viewer, teamId);
        const targets = await tx.kpiTarget.findMany({
          where: {
            ...scope,
            cadence,
            period: { in: window.periods },
          },
          orderBy: [{ period: 'asc' }, { teamId: 'asc' }, { metric: 'asc' }],
          select: {
            publicId: true,
            teamId: true,
            team: { select: publicTeam },
            period: true,
            cadence: true,
            metric: true,
            target: true,
          },
        });

        const measuredTargets = targets.filter(
          (target) => target.period <= currentPeriod,
        );
        const completionRows = measuredTargets.length
          ? await this.loadCompletionRows(tx, measuredTargets, {
              start: window.start,
              endExclusive: window.endExclusive,
              now,
            })
          : [];
        const counts = completionCountsByPeriod(
          completionRows,
          this.timezone,
          cadence,
        );
        const comparisons = targets.map((target) => {
          const value = Number(target.target);
          const targetCounts = counts.get(
            `${scopeKey(target.teamId)}/${target.period}`,
          );
          const future = target.period > currentPeriod;
          const comparison = compareTarget(
            target.metric,
            value,
            targetCounts,
            future,
          );
          return {
            id: target.publicId,
            team: scopeLabel(target.team),
            period: target.period,
            cadence: target.cadence,
            metric: target.metric,
            target: value,
            ...comparison,
            remaining:
              comparison.actual === null
                ? null
                : Math.max(0, Number((value - comparison.actual).toFixed(2))),
            unavailableReason: targetUnavailableReason(
              target.metric,
              targetCounts,
              future,
            ),
            goalAchieved: comparison.met === true,
          };
        });
        const selected = comparisons.filter(
          (target) => target.period === period,
        );
        const summary = summarizeAttainment(selected);
        const below = summary.measurable - summary.met;
        const history = window.periods.map((historyPeriod) => {
          const periodSummary = summarizeAttainment(
            comparisons.filter((target) => target.period === historyPeriod),
          );
          return {
            period: historyPeriod,
            ...periodSummary,
            goalAchieved:
              periodSummary.measurable > 0 &&
              periodSummary.measurable === periodSummary.configured &&
              periodSummary.met === periodSummary.measurable,
          };
        });

        return {
          cadence,
          period,
          currentPeriod,
          timezone: this.timezone,
          targets: selected,
          history,
          insights: this.buildInsights(selected, summary, period),
          recommendations: this.buildRecommendations(
            selected,
            summary,
            below,
            period,
            currentPeriod,
          ),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async createObjective(viewer: OperixViewer, input: CreateKpiObjectiveDto) {
    this.assertRole(viewer, true);
    return this.prisma.$transaction(async (tx) => {
      const teamId = await this.resolveTeam(tx, viewer, input.teamId);
      const tasks = await this.validateLinkedTasks(tx, input.taskIds, teamId);
      const objective = await tx.kpiObjective.create({
        data: {
          title: input.title,
          description: normalizeOptionalText(input.description),
          teamId,
          createdById: viewer.userId,
          tasks: { create: tasks.map(({ id }) => ({ taskId: id })) },
        },
        select: { id: true, publicId: true },
      });
      await tx.activityLog.create({
        data: {
          actorId: viewer.userId,
          action: 'KPI_OBJECTIVE_CREATED',
          entityType: 'KpiObjective',
          entityId: objective.id,
          entityPublicId: objective.publicId,
          metadata: {
            linkedTaskCount: tasks.length,
            hasDescription: normalizeOptionalText(input.description) !== null,
          },
        },
      });
      return { id: objective.publicId };
    });
  }

  async updateObjective(
    viewer: OperixViewer,
    objectiveId: string,
    input: UpdateKpiObjectiveDto,
  ) {
    this.assertRole(viewer, true);
    if (
      input.title === undefined &&
      input.description === undefined &&
      input.taskIds === undefined
    ) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        'Provide a title, description, or linked Tasks to update.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const objective = await tx.kpiObjective.findUnique({
        where: { publicId: objectiveId },
        select: { id: true, publicId: true, teamId: true },
      });
      if (!objective) {
        throw this.notFound('Objective not found.');
      }

      const changedFields: string[] = [];
      const data: Prisma.KpiObjectiveUpdateInput = {};
      if (input.title !== undefined) {
        data.title = input.title;
        changedFields.push('title');
      }
      if (input.description !== undefined) {
        data.description = normalizeOptionalText(input.description);
        changedFields.push('description');
      }
      const updated =
        Object.keys(data).length > 0
          ? await tx.kpiObjective.update({
              where: { id: objective.id },
              data,
              select: { publicId: true },
            })
          : { publicId: objective.publicId };

      let linkedTaskCount: number | null = null;
      if (input.taskIds !== undefined) {
        const tasks = await this.validateLinkedTasks(
          tx,
          input.taskIds,
          objective.teamId,
        );
        await tx.kpiObjectiveTask.deleteMany({
          where: { objectiveId: objective.id },
        });
        await tx.kpiObjectiveTask.createMany({
          data: tasks.map(({ id }) => ({
            objectiveId: objective.id,
            taskId: id,
          })),
        });
        linkedTaskCount = tasks.length;
        changedFields.push('taskIds');
      }

      await tx.activityLog.create({
        data: {
          actorId: viewer.userId,
          action: 'KPI_OBJECTIVE_UPDATED',
          entityType: 'KpiObjective',
          entityId: objective.id,
          entityPublicId: updated.publicId,
          metadata: {
            changedFields,
            ...(linkedTaskCount !== null ? { linkedTaskCount } : {}),
          },
        },
      });
      return { id: updated.publicId };
    });
  }

  async setTarget(viewer: OperixViewer, input: SetKpiTargetDto) {
    this.assertRole(viewer, true);
    const cadence = input.cadence ?? KpiTargetCadence.MONTHLY;
    if (!isValidBusinessPeriod(input.period, cadence)) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        cadence === KpiTargetCadence.WEEKLY
          ? 'Weekly KPI periods must use the ISO week format YYYY-Www.'
          : 'Monthly KPI periods must use the YYYY-MM format.',
      );
    }
    const now = new Date();
    const currentPeriod =
      cadence === KpiTargetCadence.WEEKLY
        ? calendarWeekKey(now, this.timezone)
        : calendarMonth(now, this.timezone);
    if (input.period < currentPeriod) {
      throw new AppException(
        HttpStatus.CONFLICT,
        APP_ERROR_CODE.CONFLICT,
        cadence === KpiTargetCadence.WEEKLY
          ? 'Targets for closed weeks cannot be changed.'
          : 'Targets for closed months cannot be changed.',
      );
    }
    const valid =
      input.metric === KpiTargetMetric.COMPLETED_TASKS
        ? Number.isInteger(input.target) &&
          input.target > 0 &&
          input.target <= 1_000_000
        : input.metric === KpiTargetMetric.ON_TIME_COMPLETION_RATE &&
          input.target > 0 &&
          input.target <= 100;
    if (!valid) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        'Completed Task targets must be positive whole numbers up to 1,000,000; on-time targets must be greater than 0 and at most 100.',
      );
    }
    return this.prisma.$transaction(async (tx) => {
      const teamId = await this.resolveTeam(tx, viewer, input.teamId);
      const identity = {
        scopeKey: scopeKey(teamId),
        cadence,
        period: input.period,
        metric: input.metric,
      };
      const values = { target: input.target, editedById: viewer.userId };
      const target = await tx.kpiTarget.upsert({
        where: { scopeKey_cadence_period_metric: identity },
        create: { ...identity, ...values, teamId },
        update: values,
        select: { id: true, publicId: true },
      });
      await tx.activityLog.create({
        data: {
          actorId: viewer.userId,
          action: 'KPI_TARGET_SET',
          entityType: 'KpiTarget',
          entityId: target.id,
          entityPublicId: target.publicId,
          metadata: {
            period: input.period,
            cadence,
            metric: input.metric,
            target: input.target,
          },
        },
      });
      return { id: target.publicId };
    });
  }

  private targetScope(viewer: OperixViewer, teamId: string | null) {
    if (teamId !== null) return { teamId };
    return viewer.role === UserRole.SUPER_ADMIN
      ? { teamId: null }
      : { team: { adminId: viewer.userId } };
  }

  private async loadCompletionRows(
    tx: Prisma.TransactionClient,
    targets: { teamId: string | null }[],
    window: { start: Date; endExclusive: Date; now: Date },
  ) {
    const includesOrganization = targets.some(
      (target) => target.teamId === null,
    );
    const teamIds = [
      ...new Set(
        targets.flatMap((target) => (target.teamId ? [target.teamId] : [])),
      ),
    ];
    return tx.task.findMany({
      where: {
        ...(includesOrganization ? {} : { teamId: { in: teamIds } }),
        status: TaskStatus.COMPLETED,
        completedAt: {
          gte: window.start,
          lt: window.endExclusive,
          lte: window.now,
        },
      },
      select: { teamId: true, completedAt: true, dueAt: true },
    });
  }

  private async validateLinkedTasks(
    tx: Prisma.TransactionClient,
    rawTaskIds: string[],
    teamId: string | null,
  ) {
    const ids = [...new Set(rawTaskIds.map((id) => id.toLowerCase()))];
    const tasks = await tx.task.findMany({
      where: {
        publicId: { in: ids },
        status: { not: TaskStatus.DRAFT },
        ...(teamId === null ? {} : { teamId }),
      },
      select: { id: true },
    });
    if (!ids.length || tasks.length !== ids.length) {
      throw this.notFound(
        'One or more linked Tasks are not available in this scope.',
      );
    }
    return tasks;
  }

  private buildInsights(
    selected: {
      metric: KpiTargetMetric;
      actual: number | null;
      unavailableReason: string | null;
    }[],
    summary: { configured: number; measurable: number; met: number },
    period: string,
  ) {
    const onTimeUnavailable = selected.some(
      (target) =>
        target.metric === KpiTargetMetric.ON_TIME_COMPLETION_RATE &&
        target.actual === null &&
        target.unavailableReason === 'NO_COMPLETED_WITH_DEADLINE',
    );
    return summary.configured
      ? [
          `${summary.met} of ${summary.measurable} measurable targets met for ${period}.`,
          ...(summary.configured > summary.measurable
            ? [
                `${summary.configured - summary.measurable} configured targets do not have a measurable result yet.`,
              ]
            : []),
          ...(onTimeUnavailable
            ? [
                'On-time completion is unavailable until completed Tasks in this period have recorded deadlines.',
              ]
            : []),
        ]
      : [];
  }

  private buildRecommendations(
    selected: {
      metric: KpiTargetMetric;
      actual: number | null;
    }[],
    summary: { configured: number; measurable: number; met: number },
    below: number,
    period: string,
    currentPeriod: string,
  ) {
    return [
      ...(below > 0
        ? ['Review targets below goal and check the related Team workload.']
        : []),
      ...(summary.configured > summary.measurable &&
      period <= currentPeriod &&
      selected.some(
        (target) =>
          target.metric === KpiTargetMetric.ON_TIME_COMPLETION_RATE &&
          target.actual === null,
      )
        ? [
            'Check whether completed work has recorded deadlines before interpreting on-time results.',
          ]
        : []),
    ];
  }

  private assertRole(viewer: OperixViewer, write: boolean) {
    if (
      viewer.status !== UserStatus.ACTIVE ||
      (viewer.role !== UserRole.SUPER_ADMIN &&
        (write || viewer.role !== UserRole.ADMIN))
    ) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        APP_ERROR_CODE.FORBIDDEN,
        'Access denied.',
      );
    }
  }

  private async resolveTeam(
    tx: Prisma.TransactionClient,
    viewer: OperixViewer,
    id?: string,
  ) {
    if (!id) return null;
    const team = await tx.team.findFirst({
      where: {
        publicId: id,
        ...(viewer.role === UserRole.ADMIN ? { adminId: viewer.userId } : {}),
      },
      select: { id: true },
    });
    if (!team) throw this.notFound('Team not found.');
    return team.id;
  }

  private notFound(message: string) {
    return new AppException(
      HttpStatus.NOT_FOUND,
      APP_ERROR_CODE.RESOURCE_NOT_FOUND,
      message,
    );
  }
}
