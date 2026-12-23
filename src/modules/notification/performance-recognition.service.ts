import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DateTime } from 'luxon';
import {
  KpiTargetCadence,
  KpiTargetMetric,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { ApplicationConfiguration } from '../../config/configuration.js';
import { PrismaService } from '../../database/prisma.service.js';
import { writeActivity } from '../../shared/activity/activity-write.js';
import { runSerializableTransaction } from '../../shared/database/serializable-transaction.js';
import type { PrismaTransactionClient } from '../../shared/database/transaction-client.type.js';
import { createNotification } from '../../shared/notification/notification-write.js';
import {
  getBusinessPeriodKey,
  getBusinessPeriodWindow,
} from '../../shared/time/business-time.js';
import { organizationScope, scopeKey } from '../kpi/kpi-calculations.js';
import {
  compareTarget,
  completionCountsByPeriod,
} from '../kpi/kpi-calculations.js';
import {
  RECOGNITION_ACTIVITY,
  RECOGNITION_NOTIFICATION,
} from './notification.constant.js';

const targetAchievementSelect = {
  id: true,
  publicId: true,
  teamId: true,
  scopeKey: true,
  cadence: true,
  period: true,
  metric: true,
  target: true,
  team: {
    select: {
      id: true,
      name: true,
      adminId: true,
      admin: { select: { id: true, status: true } },
    },
  },
} satisfies Prisma.KpiTargetSelect;

type TargetAchievementRecord = Prisma.KpiTargetGetPayload<{
  select: typeof targetAchievementSelect;
}>;

export interface TaskCompletionRecognitionInput {
  /** Task public UUID. */
  taskId: string;
  actorId: string | null;
  source: 'DIRECT' | 'REVIEW';
  /** The submitting/assigned Member when the caller already resolved them. */
  memberId?: string;
}

export interface GoalReconciliationResult {
  evaluated: number;
  achieved: number;
  notifications: number;
}

@Injectable()
export class PerformanceRecognitionService {
  private readonly timezone: string;

  constructor(
    private readonly prisma: PrismaService,
    configService: ConfigService<ApplicationConfiguration, true>,
  ) {
    this.timezone =
      configService.get('app.businessTimezone', { infer: true }) ??
      'Asia/Dhaka';
  }

  /**
   * Called after a committed COMPLETED transition (direct completion or review
   * approval). Re-reads the Task so a rolled-back transition can never create a
   * recognition notification, then records completion feedback and evaluates
   * period goals in one serializable transaction.
   */
  async recordTaskCompletion(
    input: TaskCompletionRecognitionInput,
  ): Promise<{ achievedTargets: number }> {
    return runSerializableTransaction(this.prisma, async (tx) => {
      const task = await tx.task.findFirst({
        where: { publicId: input.taskId },
        select: {
          id: true,
          publicId: true,
          title: true,
          referenceCode: true,
          status: true,
          completedAt: true,
          teamId: true,
          team: {
            select: {
              id: true,
              name: true,
              adminId: true,
              admin: { select: { id: true, status: true } },
            },
          },
          assignments: {
            where: { unassignedAt: null },
            take: 1,
            select: {
              responsibleUser: {
                select: { id: true, name: true, status: true },
              },
            },
          },
        },
      });
      if (task?.status !== TaskStatus.COMPLETED || task.completedAt === null) {
        return { achievedTargets: 0 };
      }

      const member = input.memberId
        ? await tx.user.findUnique({
            where: { id: input.memberId },
            select: { id: true, name: true, status: true },
          })
        : (task.assignments[0]?.responsibleUser ?? null);
      const completedLabel = this.formatLocalDateTime(task.completedAt);

      if (input.source === 'DIRECT' && member?.status === UserStatus.ACTIVE) {
        const created = await createNotification(tx, {
          receiverId: member.id,
          actorId: input.actorId,
          type: RECOGNITION_NOTIFICATION.TASK_COMPLETED,
          title: 'Task completed successfully',
          body: `Great work! Task ${task.referenceCode} (${task.title}) was completed on ${completedLabel}, and your contribution has been recorded.`,
          targetType: 'TASK',
          targetId: task.id,
          dedupeKey: `task-completion:${task.id}:${member.id}`,
        });
        if (created) {
          await writeActivity(tx, {
            actorId: input.actorId,
            action: RECOGNITION_ACTIVITY.TASK_COMPLETION_RECOGNIZED,
            entityType: 'TASK',
            entityId: task.id,
            metadata: { source: 'DIRECT' },
          });
        }
      }

      const teamAdmin = task.team?.admin;
      if (
        teamAdmin?.status === UserStatus.ACTIVE &&
        teamAdmin.id !== input.actorId &&
        teamAdmin.id !== member?.id
      ) {
        await createNotification(tx, {
          receiverId: teamAdmin.id,
          actorId: input.actorId,
          type: RECOGNITION_NOTIFICATION.TEAM_TASK_COMPLETED,
          title: 'Team task completed',
          body: `${member?.name ?? 'A team member'} completed Task ${task.referenceCode} (${task.title}) on ${completedLabel}.`,
          targetType: 'TASK',
          targetId: task.id,
          dedupeKey: `team-task-completion:${task.id}:${teamAdmin.id}`,
        });
      }

      const monthKey = getBusinessPeriodKey(
        task.completedAt,
        KpiTargetCadence.MONTHLY,
        this.timezone,
      );
      const weekKey = getBusinessPeriodKey(
        task.completedAt,
        KpiTargetCadence.WEEKLY,
        this.timezone,
      );
      const scopes = task.teamId
        ? [organizationScope, scopeKey(task.teamId)]
        : [organizationScope];
      const targets = await tx.kpiTarget.findMany({
        where: {
          scopeKey: { in: scopes },
          OR: [
            { cadence: KpiTargetCadence.MONTHLY, period: monthKey },
            { cadence: KpiTargetCadence.WEEKLY, period: weekKey },
          ],
        },
        select: targetAchievementSelect,
      });

      let achievedTargets = 0;
      for (const target of targets) {
        const result = await this.evaluateTargetAchievement(
          tx,
          target,
          task.completedAt,
          {
            actorId: input.actorId,
            contributorId:
              member?.status === UserStatus.ACTIVE ? member.id : null,
          },
        );
        if (result.achieved) achievedTargets += 1;
      }
      return { achievedTargets };
    });
  }

  /**
   * Scheduled goal reconciliation for the current weekly/monthly period.
   * Catches targets configured after work was already completed and missed
   * events; dedupe keys guarantee one achievement per target/receiver/period.
   */
  async reconcileGoals(now = new Date()): Promise<GoalReconciliationResult> {
    const monthKey = getBusinessPeriodKey(
      now,
      KpiTargetCadence.MONTHLY,
      this.timezone,
    );
    const weekKey = getBusinessPeriodKey(
      now,
      KpiTargetCadence.WEEKLY,
      this.timezone,
    );
    return runSerializableTransaction(this.prisma, async (tx) => {
      const targets = await tx.kpiTarget.findMany({
        where: {
          OR: [
            { cadence: KpiTargetCadence.MONTHLY, period: monthKey },
            { cadence: KpiTargetCadence.WEEKLY, period: weekKey },
          ],
        },
        select: targetAchievementSelect,
      });
      let achieved = 0;
      let notifications = 0;
      for (const target of targets) {
        const result = await this.evaluateTargetAchievement(tx, target, now, {
          actorId: null,
          contributorId: null,
        });
        if (result.achieved) achieved += 1;
        notifications += result.notifications;
      }
      return { evaluated: targets.length, achieved, notifications };
    });
  }

  private async evaluateTargetAchievement(
    tx: PrismaTransactionClient,
    target: TargetAchievementRecord,
    now: Date,
    options: { actorId: string | null; contributorId: string | null },
  ): Promise<{ achieved: boolean; notifications: number }> {
    const targetValue = Number(target.target);
    const window = getBusinessPeriodWindow(
      target.period,
      target.cadence,
      this.timezone,
    );
    const rows = await tx.task.findMany({
      where: {
        ...(target.teamId ? { teamId: target.teamId } : {}),
        status: TaskStatus.COMPLETED,
        completedAt: {
          gte: window.start,
          lt: window.endExclusive,
          lte: now,
        },
      },
      select: { teamId: true, completedAt: true, dueAt: true },
    });
    const counts = completionCountsByPeriod(
      rows,
      this.timezone,
      target.cadence,
    );
    const key = `${scopeKey(target.teamId)}/${target.period}`;
    const comparison = compareTarget(
      target.metric,
      targetValue,
      counts.get(key),
      false,
    );
    if (
      comparison.met !== true ||
      comparison.actual === null ||
      comparison.actual === undefined
    ) {
      return { achieved: false, notifications: 0 };
    }

    const candidateIds = new Set<string>();
    if (target.teamId) {
      if (target.team?.admin.status === UserStatus.ACTIVE) {
        candidateIds.add(target.team.adminId);
      }
      const members = await tx.teamMember.findMany({
        where: { teamId: target.teamId },
        select: { memberId: true, member: { select: { status: true } } },
      });
      for (const member of members) {
        if (member.member.status === UserStatus.ACTIVE) {
          candidateIds.add(member.memberId);
        }
      }
    } else {
      const superAdmins = await tx.user.findMany({
        where: { role: UserRole.SUPER_ADMIN, status: UserStatus.ACTIVE },
        select: { id: true },
      });
      for (const admin of superAdmins) candidateIds.add(admin.id);
    }
    if (options.contributorId) candidateIds.add(options.contributorId);

    const activeRecipients = candidateIds.size
      ? await tx.user.findMany({
          where: {
            id: { in: [...candidateIds] },
            status: UserStatus.ACTIVE,
          },
          select: { id: true },
        })
      : [];

    const cadenceLabel =
      target.cadence === KpiTargetCadence.WEEKLY ? 'weekly' : 'monthly';
    const metricLabel =
      target.metric === KpiTargetMetric.COMPLETED_TASKS
        ? 'completed Tasks'
        : 'on-time completion';
    const actualLabel = this.formatMetric(target.metric, comparison.actual);
    const targetLabel = this.formatMetric(target.metric, targetValue);
    const scopeName = target.team?.name ?? 'Organization';
    const title =
      target.cadence === KpiTargetCadence.WEEKLY
        ? 'Weekly goal achieved!'
        : 'Monthly goal achieved!';
    const body = target.teamId
      ? `${scopeName} reached its ${cadenceLabel} ${metricLabel} goal for ${target.period}: ${actualLabel} against the target of ${targetLabel}.`
      : `The organization reached its ${cadenceLabel} ${metricLabel} goal for ${target.period}: ${actualLabel} against the target of ${targetLabel}.`;
    const dedupeBase = `goal-achieved:${target.scopeKey}:${target.cadence}:${target.period}:${target.metric}`;
    let notifications = 0;
    for (const recipient of activeRecipients) {
      const created = await createNotification(tx, {
        receiverId: recipient.id,
        actorId: options.actorId,
        type: RECOGNITION_NOTIFICATION.GOAL_ACHIEVED,
        title,
        body,
        targetType: target.teamId ? 'TEAM' : null,
        targetId: target.teamId ?? null,
        dedupeKey: `${dedupeBase}:${recipient.id}`,
      });
      if (created) notifications += 1;
    }
    if (notifications > 0) {
      await writeActivity(tx, {
        actorId: options.actorId,
        action: RECOGNITION_ACTIVITY.GOAL_ACHIEVED,
        entityType: 'KpiTarget',
        entityId: target.id,
        metadata: {
          cadence: target.cadence,
          metric: target.metric,
          target: targetValue,
          actual: comparison.actual,
        },
      });
    }
    return { achieved: true, notifications };
  }

  private formatMetric(metric: KpiTargetMetric, value: number): string {
    if (metric === KpiTargetMetric.ON_TIME_COMPLETION_RATE) {
      return `${Number(value.toFixed(2))}%`;
    }
    return `${Number(value.toFixed(2)).toLocaleString('en-US')} completed ${
      value === 1 ? 'Task' : 'Tasks'
    }`;
  }

  private formatLocalDateTime(date: Date): string {
    return DateTime.fromJSDate(date, { zone: 'utc' })
      .setZone(this.timezone)
      .toFormat('yyyy-LL-dd HH:mm');
  }
}
