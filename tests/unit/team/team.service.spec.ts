import { HttpStatus } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import {
  UserRole,
  UserStatus,
  TaskStatus,
} from '../../../generated/prisma/enums';
import { PrismaService } from '../../../src/database/prisma.service';
import {
  TEAM_ACTIVITY,
  TEAM_ERROR_CODE,
  TEAM_NOTIFICATION,
} from '../../../src/modules/team/team.constant';
import { TeamService } from '../../../src/modules/team/team.service';
import { createSubscriptionStub } from '../../support/connect/subscription.stub';
import { buildTeamScopeWhere } from '../../../src/modules/team/team-scope.policy';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

const jestApi = import.meta.jest;

const viewer: OperixViewer = {
  userId: 'super-admin',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
  scope: {
    type: 'GLOBAL',
  },
};

function expectAppException(
  error: unknown,
  input: {
    status: number;
    code: string;
  },
): void {
  const exception = error as {
    getStatus: () => number;
    getResponse: () => unknown;
  };

  expect(exception.getStatus()).toBe(input.status);
  expect(exception.getResponse()).toMatchObject({
    code: input.code,
  });
}

function createKnownRequestError(code: string): Error {
  return new Prisma.PrismaClientKnownRequestError('Prisma error', {
    code,
    clientVersion: 'test',
  });
}

describe('team scope policy', () => {
  it('scopes Admin viewers to their own teams', () => {
    expect(
      buildTeamScopeWhere({
        ...viewer,
        userId: 'admin-a',
        role: UserRole.ADMIN,
        scope: {
          type: 'ADMIN',
          teamIds: ['team-a'],
        },
      }),
    ).toEqual({
      id: {
        in: ['team-a'],
      },
    });
  });
});

describe('TeamService', () => {
  it('rejects assigning an already assigned Member', async () => {
    const tx = {
      team: {
        findUnique: jestApi.fn().mockResolvedValue({
          id: 'team-a',
          adminId: 'admin-a',
          admin: {
            role: UserRole.ADMIN,
            status: UserStatus.ACTIVE,
          },
        }),
      },
      user: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'member-a',
          status: UserStatus.ACTIVE,
          teamMembership: {
            id: 'membership-a',
          },
        }),
      },
    };
    const prisma = {
      $transaction: jestApi.fn(
        (callback: (transaction: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new TeamService(
      prisma as unknown as PrismaService,
      createSubscriptionStub(),
    );

    try {
      await service.assignMember(viewer, 'team-a', {
        memberId: 'member-a',
      });
      throw new Error('Expected assignment to fail.');
    } catch (error) {
      expectAppException(error, {
        status: HttpStatus.CONFLICT,
        code: TEAM_ERROR_CODE.MEMBER_ALREADY_ASSIGNED,
      });
    }
  });

  it('writes assignment activity and notification in the supplied transaction', async () => {
    const tx = {
      teamMember: {
        create: jestApi.fn().mockResolvedValue({ id: 'membership-a' }),
      },
      activityLog: {
        create: jestApi.fn().mockResolvedValue({ id: 'activity-a' }),
      },
      notification: {
        create: jestApi.fn().mockResolvedValue({ id: 'notification-a' }),
      },
      team: {
        findUnique: jestApi.fn().mockResolvedValue({
          id: 'team-a',
          adminId: 'admin-a',
          admin: {
            role: UserRole.ADMIN,
            status: UserStatus.ACTIVE,
          },
        }),
        findUniqueOrThrow: jestApi.fn().mockResolvedValue({
          id: 'team-a',
          publicId: 'team-a',
          name: 'Team A',
          adminId: 'admin-a',
          admin: { publicId: 'admin-a' },
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        }),
      },
      user: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'member-a',
          status: UserStatus.ACTIVE,
          teamMembership: null,
        }),
      },
    };
    const prisma = {
      $transaction: jestApi.fn(
        (callback: (transaction: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new TeamService(
      prisma as unknown as PrismaService,
      createSubscriptionStub(),
    );

    await service.assignMember(viewer, 'team-a', {
      memberId: 'member-a',
    });

    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: {
        action: TEAM_ACTIVITY.MEMBER_ASSIGNED_TO_TEAM,
        actorId: viewer.userId,
        entityType: 'TEAM',
        entityId: 'team-a',
        metadata: undefined,
        ipAddress: null,
        requestId: null,
        userAgent: null,
      },
    });
    expect(tx.notification.create).toHaveBeenCalledWith({
      data: {
        actorId: viewer.userId,
        body: 'You have been assigned to a team.',
        receiverId: 'member-a',
        targetId: 'team-a',
        targetType: 'TEAM',
        title: 'Team assignment updated',
        type: TEAM_NOTIFICATION.MEMBER_ASSIGNED_TO_TEAM,
      },
    });
  });

  it('deletes the old membership before creating the new membership on transfer', async () => {
    const order: string[] = [];
    const tx = {
      teamMember: {
        delete: jestApi.fn().mockImplementation(() => {
          order.push('delete');
          return Promise.resolve({ id: 'membership-a' });
        }),
        create: jestApi.fn().mockImplementation(() => {
          order.push('create');
          return Promise.resolve({ id: 'membership-b' });
        }),
      },
      activityLog: {
        create: jestApi.fn().mockResolvedValue({ id: 'activity-a' }),
      },
      notification: {
        create: jestApi.fn().mockResolvedValue({ id: 'notification-a' }),
      },
      team: {
        findUnique: jestApi.fn().mockResolvedValue({
          id: 'team-b',
          adminId: 'admin-b',
          admin: {
            role: UserRole.ADMIN,
            status: UserStatus.ACTIVE,
          },
        }),
        findUniqueOrThrow: jestApi.fn().mockResolvedValue({
          id: 'team-b',
          publicId: 'team-b',
          name: 'Team B',
          adminId: 'admin-b',
          admin: { publicId: 'admin-b' },
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        }),
      },
      user: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'member-a',
          teamMembership: {
            id: 'membership-a',
            teamId: 'team-a',
            team: {
              adminId: 'admin-a',
            },
          },
        }),
      },
    };
    const prisma = {
      $transaction: jestApi.fn(
        (callback: (transaction: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new TeamService(
      prisma as unknown as PrismaService,
      createSubscriptionStub(),
    );

    await service.transferMember(viewer, 'member-a', 'team-b');

    expect(order).toEqual(['delete', 'create']);
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: {
        action: TEAM_ACTIVITY.MEMBER_TRANSFERRED,
        actorId: viewer.userId,
        entityId: 'member-a',
        entityType: 'USER',
        metadata: undefined,
        ipAddress: null,
        requestId: null,
        userAgent: null,
      },
    });
  });

  it('maps concurrent assignment uniqueness races to MEMBER_ALREADY_ASSIGNED', async () => {
    const tx = {
      teamMember: {
        create: jestApi
          .fn()
          .mockRejectedValue(createKnownRequestError('P2002')),
      },
      team: {
        findUnique: jestApi.fn().mockResolvedValue({
          id: 'team-a',
          adminId: 'admin-a',
          admin: {
            role: UserRole.ADMIN,
            status: UserStatus.ACTIVE,
          },
        }),
      },
      user: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'member-a',
          status: UserStatus.ACTIVE,
          teamMembership: null,
        }),
      },
    };
    const prisma = {
      $transaction: jestApi.fn(
        (callback: (transaction: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new TeamService(
      prisma as unknown as PrismaService,
      createSubscriptionStub(),
    );

    try {
      await service.assignMember(viewer, 'team-a', {
        memberId: 'member-a',
      });
      throw new Error('Expected assignment to fail.');
    } catch (error) {
      expectAppException(error, {
        status: HttpStatus.CONFLICT,
        code: TEAM_ERROR_CODE.MEMBER_ALREADY_ASSIGNED,
      });
    }
  });

  it('maps transfer races to MEMBER_ASSIGNMENT_CHANGED', async () => {
    const tx = {
      teamMember: {
        delete: jestApi
          .fn()
          .mockRejectedValue(createKnownRequestError('P2025')),
      },
      user: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'member-a',
          teamMembership: {
            id: 'membership-a',
            teamId: 'team-a',
            team: {
              adminId: 'admin-a',
            },
          },
        }),
      },
      team: {
        findUnique: jestApi.fn().mockResolvedValue({
          id: 'team-b',
          adminId: 'admin-b',
          admin: {
            role: UserRole.ADMIN,
            status: UserStatus.ACTIVE,
          },
        }),
      },
    };
    const prisma = {
      $transaction: jestApi.fn(
        (callback: (transaction: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new TeamService(
      prisma as unknown as PrismaService,
      createSubscriptionStub(),
    );

    try {
      await service.transferMember(viewer, 'member-a', 'team-b');
      throw new Error('Expected transfer to fail.');
    } catch (error) {
      expectAppException(error, {
        status: HttpStatus.CONFLICT,
        code: TEAM_ERROR_CODE.MEMBER_ASSIGNMENT_CHANGED,
      });
    }
  });

  describe('getTeamDirectory', () => {
    const scoped = [{ id: 't1' }, { id: 't2' }];
    const page = [
      {
        id: 't1',
        publicId: 'team-1',
        name: 'Operations',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-03T00:00:00.000Z'),
        admin: { publicId: 'admin-1', name: 'Rohit Sharma' },
      },
      {
        id: 't2',
        publicId: 'team-2',
        name: 'Inventory',
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
        updatedAt: new Date('2026-01-04T00:00:00.000Z'),
        admin: { publicId: 'admin-2', name: 'Priya Mehta' },
      },
    ];

    const buildService = () => {
      const prisma = {
        team: {
          findMany: jestApi
            .fn()
            .mockResolvedValueOnce(scoped)
            .mockResolvedValueOnce(page),
        },
        teamMember: {
          groupBy: jestApi.fn().mockResolvedValue([
            { teamId: 't1', _count: { _all: 4 } },
            { teamId: 't2', _count: { _all: 2 } },
          ]),
        },
        kpiObjective: {
          groupBy: jestApi
            .fn()
            .mockResolvedValue([{ teamId: 't1', _count: { _all: 3 } }]),
        },
        task: {
          groupBy: jestApi.fn().mockImplementation((args: unknown) => {
            const where = (args as { where: Record<string, unknown> }).where;
            const status = where.status;
            const statusIn =
              typeof status === 'object' && status !== null
                ? (status as { in?: unknown }).in
                : undefined;
            if (
              Array.isArray(statusIn) &&
              statusIn.includes(TaskStatus.SUBMITTED)
            ) {
              return Promise.resolve([{ teamId: 't1', _count: { _all: 1 } }]);
            }
            if (status === TaskStatus.REVISION_REQUIRED) {
              return Promise.resolve([]);
            }
            if (where.dueAt) {
              return Promise.resolve([{ teamId: 't1', _count: { _all: 2 } }]);
            }
            return Promise.resolve([
              { teamId: 't1', _count: { _all: 5 } },
              { teamId: 't2', _count: { _all: 3 } },
            ]);
          }),
        },
      };
      return {
        prisma,
        service: new TeamService(
          prisma as unknown as PrismaService,
          createSubscriptionStub(),
        ),
      };
    };

    it('aggregates complete scoped counts and never samples a page', async () => {
      const { service, prisma } = buildService();

      const result = await service.getTeamDirectory(viewer, {
        page: 1,
        limit: 20,
      });

      expect(result.scope).toBe('ORGANIZATION');
      expect(result.meta.total).toBe(2);
      expect(result.data).toEqual([
        {
          id: 'team-1',
          name: 'Operations',
          adminId: 'admin-1',
          adminName: 'Rohit Sharma',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-01-03T00:00:00.000Z'),
          memberCount: 4,
          activeTasks: 5,
          overdueTasks: 2,
          reviewQueueTasks: 1,
          revisionRequiredTasks: 0,
          objectiveCount: 3,
        },
        {
          id: 'team-2',
          name: 'Inventory',
          adminId: 'admin-2',
          adminName: 'Priya Mehta',
          createdAt: new Date('2026-01-02T00:00:00.000Z'),
          updatedAt: new Date('2026-01-04T00:00:00.000Z'),
          memberCount: 2,
          activeTasks: 3,
          overdueTasks: 0,
          reviewQueueTasks: 0,
          revisionRequiredTasks: 0,
          objectiveCount: 0,
        },
      ]);
      expect(result.totals).toEqual({
        teamCount: 2,
        memberCount: 6,
        activeTasks: 8,
        overdueTasks: 2,
        teamsAtRisk: 1,
      });
      expect(prisma.team.findMany).toHaveBeenCalledTimes(2);
      // Every aggregate is restricted to the same scoped Team id set.
      expect(prisma.teamMember.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ where: { teamId: { in: ['t1', 't2'] } } }),
      );
      expect(prisma.kpiObjective.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ where: { teamId: { in: ['t1', 't2'] } } }),
      );
    });

    it('scopes an Admin directory to their own teams', async () => {
      const adminViewer: OperixViewer = {
        ...viewer,
        userId: 'admin-1',
        role: UserRole.ADMIN,
        scope: { type: 'ADMIN', teamIds: ['t1'] },
      };
      const { service } = buildService();

      const result = await service.getTeamDirectory(adminViewer, {
        page: 1,
        limit: 20,
      });

      expect(result.scope).toBe('TEAMS');
    });

    it('returns an explicit empty directory when the scope has no teams', async () => {
      const prisma = {
        team: { findMany: jestApi.fn().mockResolvedValue([]) },
      };
      const service = new TeamService(
        prisma as unknown as PrismaService,
        createSubscriptionStub(),
      );

      const result = await service.getTeamDirectory(
        {
          ...viewer,
          role: UserRole.ADMIN,
          scope: { type: 'ADMIN', teamIds: [] },
        },
        { page: 1, limit: 20 },
      );

      expect(result).toEqual({
        scope: 'TEAMS',
        data: [],
        meta: { page: 1, limit: 20, total: 0, totalPages: 0 },
        totals: {
          teamCount: 0,
          memberCount: 0,
          activeTasks: 0,
          overdueTasks: 0,
          teamsAtRisk: 0,
        },
      });
    });
  });
});
