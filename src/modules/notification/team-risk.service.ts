import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DateTime } from 'luxon';
import {
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import type { ApplicationConfiguration } from '../../config/configuration.js';
import { PrismaService } from '../../database/prisma.service.js';
import { writeActivity } from '../../shared/activity/activity-write.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { runSerializableTransaction } from '../../shared/database/serializable-transaction.js';
import type { PrismaTransactionClient } from '../../shared/database/transaction-client.type.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import { createNotification } from '../../shared/notification/notification-write.js';
import { RISK_ACTIVITY, RISK_NOTIFICATION } from './notification.constant.js';

const TERMINAL_STATUSES = [
  TaskStatus.DRAFT,
  TaskStatus.COMPLETED,
  TaskStatus.CANCELLED,
];

export interface AdminRiskTeam {
  id: string;
  name: string;
  overdueTasks: number;
  activeTasks: number;
  overduePercent: number | null;
  atRisk: boolean;
  episodeId: string;
  episodeStartedAt: Date;
  lastEvaluatedAt: Date;
}

export interface AdminRiskTeamsResponse {
  teams: AdminRiskTeam[];
  generatedAt: Date;
}

export interface RiskReconciliationResult {
  activeTeams: number;
  detected: number;
  resolved: number;
  teamNotifications: number;
  overdueNotifications: number;
  overdueResolved: number;
}

interface RiskEpisodeRecord {
  id: string;
  publicId: string;
  teamId: string;
  startedAt: Date;
  lastOverdueTasks: number;
}

@Injectable()
export class TeamRiskService {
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
   * Scheduled reconciliation: database-authoritative Team risk episodes and
   * overdue notifications. Idempotent across repeated runs and unique keys make
   * concurrent runs safe.
   */
  async reconcile(now = new Date()): Promise<RiskReconciliationResult> {
    return runSerializableTransaction(this.prisma, async (tx) =>
      this.reconcileInTransaction(tx, now),
    );
  }

  /**
   * Login-hydration read for an Admin's currently administered Teams.
   *
   * Risk itself is always computed live from the canonical derived-overdue
   * rule. Episode persistence is lazily synced here so the login alert can
   * distinguish a new risk episode from the same unresolved one even if the
   * scheduled reconciliation has not run yet.
   */
  async getAdminRiskTeams(
    viewer: OperixViewer,
    now = new Date(),
  ): Promise<AdminRiskTeamsResponse> {
    if (viewer.role !== UserRole.ADMIN || viewer.status !== UserStatus.ACTIVE) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        APP_ERROR_CODE.FORBIDDEN,
        'Access denied.',
      );
    }

    return runSerializableTransaction(this.prisma, async (tx) => {
      const teams = await tx.team.findMany({
        where: { adminId: viewer.userId },
        select: { id: true, publicId: true, name: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      if (teams.length === 0) {
        return { teams: [], generatedAt: now };
      }

      const teamIds = teams.map((team) => team.id);
      const [overdueGroups, activeGroups, episodes] = await Promise.all([
        tx.task.groupBy({
          by: ['teamId'],
          where: {
            teamId: { in: teamIds },
            dueAt: { lt: now },
            status: { notIn: TERMINAL_STATUSES },
          },
          _count: { _all: true },
        }),
        tx.task.groupBy({
          by: ['teamId'],
          where: {
            teamId: { in: teamIds },
            status: { notIn: TERMINAL_STATUSES },
          },
          _count: { _all: true },
        }),
        tx.teamRiskEpisode.findMany({
          where: { teamId: { in: teamIds }, active: true },
          select: {
            id: true,
            publicId: true,
            teamId: true,
            startedAt: true,
            lastOverdueTasks: true,
          },
        }),
      ]);
      const overdueByTeam = toCountMap(overdueGroups);
      const activeByTeam = toCountMap(activeGroups);
      const episodeByTeam = new Map(
        episodes.map((episode) => [episode.teamId, episode]),
      );
      const result: AdminRiskTeam[] = [];

      for (const team of teams) {
        const overdueTasks = overdueByTeam.get(team.id) ?? 0;
        const activeTasks = activeByTeam.get(team.id) ?? 0;
        const existing = episodeByTeam.get(team.id);

        if (overdueTasks === 0) {
          if (existing) {
            await tx.teamRiskEpisode.update({
              where: { id: existing.id },
              data: {
                active: false,
                activeEpisodeKey: null,
                resolvedAt: now,
                lastEvaluatedAt: now,
                lastOverdueTasks: 0,
              },
            });
            await this.resolveTeamRiskNotifications(
              tx,
              team.id,
              now,
              'OVERDUE_CLEARED',
            );
            await writeActivity(tx, {
              actorId: null,
              action: RISK_ACTIVITY.TEAM_RISK_RESOLVED,
              entityType: 'TEAM',
              entityId: team.id,
              metadata: { lastOverdueTasks: existing.lastOverdueTasks },
            });
          }
          continue;
        }

        let episode = existing;
        if (!episode) {
          episode = await tx.teamRiskEpisode.create({
            data: {
              teamId: team.id,
              activeEpisodeKey: team.id,
              startedAt: now,
              lastEvaluatedAt: now,
              lastOverdueTasks: overdueTasks,
              active: true,
            },
            select: {
              id: true,
              publicId: true,
              teamId: true,
              startedAt: true,
              lastOverdueTasks: true,
            },
          });
          await writeActivity(tx, {
            actorId: null,
            action: RISK_ACTIVITY.TEAM_RISK_DETECTED,
            entityType: 'TEAM',
            entityId: team.id,
            metadata: { overdueTasks, activeTasks },
          });
        } else {
          await tx.teamRiskEpisode.update({
            where: { id: episode.id },
            data: { lastEvaluatedAt: now, lastOverdueTasks: overdueTasks },
          });
        }

        await this.ensureAdminRiskNotification(
          tx,
          {
            id: team.id,
            publicId: team.publicId,
            name: team.name,
            overdueTasks,
          },
          episode,
          viewer.userId,
          now,
        );
        result.push({
          id: team.publicId,
          name: team.name,
          overdueTasks,
          activeTasks,
          overduePercent:
            activeTasks > 0
              ? Number(((overdueTasks / activeTasks) * 100).toFixed(2))
              : null,
          atRisk: true,
          episodeId: episode.publicId,
          episodeStartedAt: episode.startedAt,
          lastEvaluatedAt: now,
        });
      }

      result.sort(
        (left, right) =>
          right.overdueTasks - left.overdueTasks ||
          left.name.localeCompare(right.name),
      );
      return { teams: result, generatedAt: now };
    });
  }

  private async reconcileInTransaction(
    tx: PrismaTransactionClient,
    now: Date,
  ): Promise<RiskReconciliationResult> {
    const [overdueGroups, activeGroups, activeEpisodes] = await Promise.all([
      tx.task.groupBy({
        by: ['teamId'],
        where: {
          teamId: { not: null },
          dueAt: { lt: now },
          status: { notIn: TERMINAL_STATUSES },
        },
        _count: { _all: true },
      }),
      tx.task.groupBy({
        by: ['teamId'],
        where: {
          teamId: { not: null },
          status: { notIn: TERMINAL_STATUSES },
        },
        _count: { _all: true },
      }),
      tx.teamRiskEpisode.findMany({
        where: { active: true },
        select: {
          id: true,
          publicId: true,
          teamId: true,
          startedAt: true,
          lastOverdueTasks: true,
        },
      }),
    ]);

    const overdueByTeam = toCountMap(overdueGroups);
    const activeByTeam = toCountMap(activeGroups);
    const episodeByTeam = new Map(
      activeEpisodes.map((episode) => [episode.teamId, episode]),
    );
    const teamIds = [
      ...new Set([...overdueByTeam.keys(), ...episodeByTeam.keys()]),
    ];
    const teams =
      teamIds.length === 0
        ? []
        : await tx.team.findMany({
            where: { id: { in: teamIds } },
            select: {
              id: true,
              publicId: true,
              name: true,
              adminId: true,
              admin: {
                select: { id: true, status: true, name: true },
              },
            },
          });

    let detected = 0;
    let resolved = 0;
    let teamNotifications = 0;
    for (const team of teams) {
      const overdueTasks = overdueByTeam.get(team.id) ?? 0;
      const activeTasks = activeByTeam.get(team.id) ?? 0;
      const existing = episodeByTeam.get(team.id);

      if (overdueTasks === 0) {
        if (existing) {
          await tx.teamRiskEpisode.update({
            where: { id: existing.id },
            data: {
              active: false,
              activeEpisodeKey: null,
              resolvedAt: now,
              lastEvaluatedAt: now,
              lastOverdueTasks: 0,
            },
          });
          await this.resolveTeamRiskNotifications(
            tx,
            team.id,
            now,
            'OVERDUE_CLEARED',
          );
          await writeActivity(tx, {
            actorId: null,
            action: RISK_ACTIVITY.TEAM_RISK_RESOLVED,
            entityType: 'TEAM',
            entityId: team.id,
            metadata: { lastOverdueTasks: existing.lastOverdueTasks },
          });
          resolved += 1;
        }
        continue;
      }

      let episode = existing;
      if (!episode) {
        episode = await tx.teamRiskEpisode.create({
          data: {
            teamId: team.id,
            activeEpisodeKey: team.id,
            startedAt: now,
            lastEvaluatedAt: now,
            lastOverdueTasks: overdueTasks,
            active: true,
          },
          select: {
            id: true,
            publicId: true,
            teamId: true,
            startedAt: true,
            lastOverdueTasks: true,
          },
        });
        await writeActivity(tx, {
          actorId: null,
          action: RISK_ACTIVITY.TEAM_RISK_DETECTED,
          entityType: 'TEAM',
          entityId: team.id,
          metadata: { overdueTasks, activeTasks },
        });
        detected += 1;
      } else {
        await tx.teamRiskEpisode.update({
          where: { id: episode.id },
          data: { lastEvaluatedAt: now, lastOverdueTasks: overdueTasks },
        });
      }

      if (team.admin.status === UserStatus.ACTIVE) {
        const created = await this.createAdminRiskNotification(
          tx,
          {
            id: team.id,
            publicId: team.publicId,
            name: team.name,
            overdueTasks,
          },
          episode,
          team.adminId,
        );
        if (created) teamNotifications += 1;
        await this.resolveTeamRiskNotifications(
          tx,
          team.id,
          now,
          'ADMIN_CHANGED',
          team.adminId,
        );
      } else {
        await this.resolveTeamRiskNotifications(
          tx,
          team.id,
          now,
          'ADMIN_UNAVAILABLE',
        );
      }
    }

    const overdue = await this.reconcileMemberOverdueNotifications(tx, now);
    return {
      activeTeams: overdueByTeam.size,
      detected,
      resolved,
      teamNotifications,
      overdueNotifications: overdue.created,
      overdueResolved: overdue.resolved,
    };
  }

  private async reconcileMemberOverdueNotifications(
    tx: PrismaTransactionClient,
    now: Date,
  ): Promise<{ created: number; resolved: number }> {
    const [overdueTasks, existing] = await Promise.all([
      tx.task.findMany({
        where: {
          dueAt: { lt: now },
          status: { notIn: TERMINAL_STATUSES },
          assignments: { some: { unassignedAt: null } },
        },
        select: {
          id: true,
          referenceCode: true,
          title: true,
          dueAt: true,
          assignments: {
            where: { unassignedAt: null },
            select: {
              responsibleUser: {
                select: { id: true, status: true },
              },
            },
          },
        },
      }),
      tx.notification.findMany({
        where: {
          type: RISK_NOTIFICATION.TASK_OVERDUE,
          resolvedAt: null,
        },
        select: {
          id: true,
          receiverId: true,
          targetId: true,
          dedupeKey: true,
        },
      }),
    ]);

    const desired = new Map<
      string,
      {
        receiverId: string;
        dedupeKey: string;
        task: {
          id: string;
          referenceCode: string;
          title: string;
          dueAt: Date;
        };
      }
    >();
    for (const task of overdueTasks) {
      if (task.dueAt === null) continue;
      for (const assignment of task.assignments) {
        const receiver = assignment.responsibleUser;
        if (receiver.status !== UserStatus.ACTIVE) continue;
        desired.set(`${task.id}:${receiver.id}`, {
          receiverId: receiver.id,
          dedupeKey: `task-overdue:${task.id}:${receiver.id}:${task.dueAt.getTime()}`,
          task: {
            id: task.id,
            referenceCode: task.referenceCode,
            title: task.title,
            dueAt: task.dueAt,
          },
        });
      }
    }

    const staleIds: string[] = [];
    const activeKeys = new Set<string>();
    for (const notification of existing) {
      const key = `${notification.targetId ?? ''}:${notification.receiverId}`;
      const expected = desired.get(key);
      if (!expected) {
        staleIds.push(notification.id);
        continue;
      }
      if (expected.dedupeKey !== notification.dedupeKey) {
        staleIds.push(notification.id);
      } else {
        activeKeys.add(expected.dedupeKey);
      }
    }
    if (staleIds.length > 0) {
      await tx.notification.updateMany({
        where: { id: { in: staleIds } },
        data: {
          resolvedAt: now,
          resolution: 'OVERDUE_CHANGED',
          dedupeKey: null,
        },
      });
    }

    let created = 0;
    for (const item of desired.values()) {
      if (activeKeys.has(item.dedupeKey)) continue;
      const wasCreated = await createNotification(tx, {
        receiverId: item.receiverId,
        actorId: null,
        type: RISK_NOTIFICATION.TASK_OVERDUE,
        title: 'Task overdue',
        body: `Task ${item.task.referenceCode} (${item.task.title}) was due on ${this.formatLocalDateTime(item.task.dueAt)} and is now overdue.`,
        targetType: 'TASK',
        targetId: item.task.id,
        dedupeKey: item.dedupeKey,
      });
      if (wasCreated) {
        created += 1;
        await writeActivity(tx, {
          actorId: null,
          action: RISK_ACTIVITY.TASK_OVERDUE_NOTIFIED,
          entityType: 'TASK',
          entityId: item.task.id,
          metadata: { dueAt: item.task.dueAt.toISOString() },
        });
      }
    }

    return { created, resolved: staleIds.length };
  }

  private async ensureAdminRiskNotification(
    tx: PrismaTransactionClient,
    team: { id: string; publicId: string; name: string; overdueTasks: number },
    episode: RiskEpisodeRecord,
    adminId: string,
    now: Date,
  ) {
    await this.createAdminRiskNotification(tx, team, episode, adminId);
    await this.resolveTeamRiskNotifications(
      tx,
      team.id,
      now,
      'ADMIN_CHANGED',
      adminId,
    );
  }

  private async createAdminRiskNotification(
    tx: PrismaTransactionClient,
    team: { id: string; publicId: string; name: string; overdueTasks: number },
    episode: RiskEpisodeRecord,
    adminId: string,
  ): Promise<boolean> {
    return createNotification(tx, {
      receiverId: adminId,
      actorId: null,
      type: RISK_NOTIFICATION.TEAM_AT_RISK,
      title: 'Team at risk: overdue tasks',
      body: `${team.name} currently has ${team.overdueTasks} overdue ${
        team.overdueTasks === 1 ? 'Task' : 'Tasks'
      }. Review the outstanding assignments and coordinate with your Members.`,
      targetType: 'TEAM_RISK',
      targetId: team.id,
      dedupeKey: `team-risk:${episode.publicId}:${adminId}`,
    });
  }

  private async resolveTeamRiskNotifications(
    tx: PrismaTransactionClient,
    teamId: string,
    now: Date,
    resolution: string,
    keepReceiverId?: string,
  ) {
    await tx.notification.updateMany({
      where: {
        targetType: 'TEAM_RISK',
        targetId: teamId,
        resolvedAt: null,
        ...(keepReceiverId ? { receiverId: { not: keepReceiverId } } : {}),
      },
      data: { resolvedAt: now, resolution, dedupeKey: null },
    });
  }

  private formatLocalDateTime(date: Date): string {
    return DateTime.fromJSDate(date, { zone: 'utc' })
      .setZone(this.timezone)
      .toFormat('yyyy-LL-dd HH:mm');
  }
}

function toCountMap(
  rows: readonly { teamId: string | null; _count: { _all: number } }[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) {
    if (row.teamId) map.set(row.teamId, row._count._all);
  }
  return map;
}
