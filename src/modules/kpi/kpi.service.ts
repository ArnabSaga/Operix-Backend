import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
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
  calendarMonth,
  compareTarget,
  completionCountsByMonth,
  monthWindow,
  scopeKey,
  summarizeAttainment,
} from './kpi-calculations.js';
import type {
  CreateKpiObjectiveDto,
  ReadKpiWorkspaceDto,
  SetKpiTargetDto,
} from './kpi.dto.js';

const publicTeam = { publicId: true, name: true } as const;
const scopeLabel = (team: { publicId: string; name: string } | null) =>
  team ? { id: team.publicId, name: team.name } : null;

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
        const scope =
          teamId !== null
            ? { teamId }
            : viewer.role === UserRole.SUPER_ADMIN
              ? { teamId: null }
              : { team: { adminId: viewer.userId } };

        const [objectives, targets] = await Promise.all([
          tx.kpiObjective.findMany({
            where: scope,
            take: 101,
            orderBy: [{ createdAt: 'desc' }, { publicId: 'desc' }],
            select: {
              publicId: true,
              title: true,
              teamId: true,
              team: { select: publicTeam },
              tasks: {
                select: { task: { select: { teamId: true, status: true } } },
              },
            },
          }),
          tx.kpiTarget.findMany({
            where: { ...scope, period: { in: window.periods } },
            orderBy: [{ period: 'asc' }, { teamId: 'asc' }, { metric: 'asc' }],
            select: {
              publicId: true,
              teamId: true,
              team: { select: publicTeam },
              period: true,
              metric: true,
              target: true,
            },
          }),
        ]);

        const measuredTargets = targets.filter(
          (target) => target.period <= currentPeriod,
        );
        const completionRows = measuredTargets.length
          ? await tx.task.findMany({
              where: {
                ...(measuredTargets.some((target) => target.teamId === null)
                  ? {}
                  : {
                      teamId: {
                        in: [
                          ...new Set(
                            measuredTargets.flatMap(
                              (target) => target.teamId ?? [],
                            ),
                          ),
                        ],
                      },
                    }),
                status: TaskStatus.COMPLETED,
                completedAt: { gte: window.start, lt: window.end, lte: now },
              },
              select: { teamId: true, completedAt: true, dueAt: true },
            })
          : [];
        const counts = completionCountsByMonth(completionRows, this.timezone);
        const comparisons = targets.map((target) => {
          const value = Number(target.target);
          return {
            id: target.publicId,
            team: scopeLabel(target.team),
            period: target.period,
            metric: target.metric,
            target: value,
            ...compareTarget(
              target.metric,
              value,
              counts.get(`${scopeKey(target.teamId)}/${target.period}`),
              target.period > currentPeriod,
            ),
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
          objectives: objectives.slice(0, 100).map((objective) => {
            const eligible = objective.tasks
              .map(({ task }) => task)
              .filter(
                (task) =>
                  task.status !== TaskStatus.CANCELLED &&
                  (objective.teamId === null ||
                    task.teamId === objective.teamId),
              );
            const completed = eligible.filter(
              (task) => task.status === TaskStatus.COMPLETED,
            ).length;
            return {
              id: objective.publicId,
              title: objective.title,
              team: scopeLabel(objective.team),
              eligible: eligible.length,
              completed,
              progress: eligible.length
                ? Number(((100 * completed) / eligible.length).toFixed(2))
                : null,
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
          insights: summary.configured
            ? [
                `${summary.met} of ${summary.measurable} measurable targets met for ${period}.`,
                ...(summary.configured > summary.measurable
                  ? [
                      `${summary.configured - summary.measurable} configured targets do not have a measurable result yet.`,
                    ]
                  : []),
              ]
            : [],
          recommendations: [
            ...(below > 0
              ? [
                  'Review targets below goal and check the related Team workload.',
                ]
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
          ],
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async createObjective(viewer: OperixViewer, input: CreateKpiObjectiveDto) {
    this.assertRole(viewer, true);
    return this.prisma.$transaction(async (tx) => {
      const teamId = await this.resolveTeam(tx, viewer, input.teamId);
      const ids = [...new Set(input.taskIds.map((id) => id.toLowerCase()))];
      const tasks = await tx.task.findMany({
        where: {
          publicId: { in: ids },
          ...(teamId === null ? {} : { teamId }),
        },
        select: { id: true },
      });
      if (!ids.length || tasks.length !== ids.length) {
        throw this.notFound(
          'One or more linked Tasks are not available in this scope.',
        );
      }
      const objective = await tx.kpiObjective.create({
        data: {
          title: input.title,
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
          metadata: { linkedTaskCount: tasks.length },
        },
      });
      return { id: objective.publicId };
    });
  }

  async setTarget(viewer: OperixViewer, input: SetKpiTargetDto) {
    this.assertRole(viewer, true);
    if (input.period < calendarMonth(new Date(), this.timezone)) {
      throw new AppException(
        HttpStatus.CONFLICT,
        APP_ERROR_CODE.CONFLICT,
        'Targets for closed months cannot be changed.',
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
        period: input.period,
        metric: input.metric,
      };
      const values = { target: input.target, editedById: viewer.userId };
      const target = await tx.kpiTarget.upsert({
        where: { scopeKey_period_metric: identity },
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
            metric: input.metric,
            target: input.target,
          },
        },
      });
      return { id: target.publicId };
    });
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
