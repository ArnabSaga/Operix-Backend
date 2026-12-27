import { ConfigService } from '@nestjs/config';
import {
  KpiTargetMetric,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import type { PrismaService } from '../../../src/database/prisma.service.js';
import {
  compareTarget,
  completionCountsByMonth,
  summarizeAttainment,
} from '../../../src/modules/kpi/kpi-calculations.js';
import { KpiService } from '../../../src/modules/kpi/kpi.service.js';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface.js';

const chief: OperixViewer = {
  userId: 'chief-private',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'GLOBAL' },
};
const admin: OperixViewer = {
  ...chief,
  userId: 'admin-private',
  role: UserRole.ADMIN,
  scope: { type: 'ADMIN', teamIds: ['a-private'] },
};

const asyncMock = <T>(value: T) =>
  import.meta.jest.fn((...args: unknown[]) => {
    void args;
    return Promise.resolve(value);
  });

function fixture() {
  const tx = {
    team: {
      findFirst: asyncMock<{ id: string } | null>(null),
    },
    task: {
      findMany: asyncMock<unknown[]>([]),
    },
    kpiObjective: {
      findMany: asyncMock<unknown[]>([]),
      create: asyncMock({
        id: 'objective-private',
        publicId: 'objective-public',
      }),
    },
    kpiTarget: {
      findMany: asyncMock<unknown[]>([]),
      upsert: asyncMock({ id: 'target-private', publicId: 'target-public' }),
    },
    activityLog: {
      create: asyncMock(undefined),
    },
  };
  const prisma = {
    $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
  };
  return {
    tx,
    service: new KpiService(
      prisma as unknown as PrismaService,
      new ConfigService({ app: { businessTimezone: 'Asia/Dhaka' } }),
    ),
  };
}

describe('Task-backed KPI workspace', () => {
  it('buckets completions in business time and treats missing rate data as unavailable', () => {
    const completedAt = new Date('2026-11-30T18:00:00Z');
    const counts = completionCountsByMonth(
      [
        { teamId: 'a-private', completedAt, dueAt: completedAt },
        { teamId: 'b-private', completedAt, dueAt: null },
      ],
      'Asia/Dhaka',
    );
    expect(counts.get('ORG/2026-12')).toEqual({
      completed: 2,
      withDeadline: 1,
      onTime: 1,
    });
    expect(counts.has('ORG/2026-11')).toBe(false);
    const rate = compareTarget(
      KpiTargetMetric.ON_TIME_COMPLETION_RATE,
      90,
      counts.get('TEAM:b-private/2026-12'),
    );
    expect(rate).toEqual({
      actual: null,
      variance: null,
      attainment: null,
      met: null,
    });
    const zero = compareTarget(KpiTargetMetric.COMPLETED_TASKS, 10);
    expect(zero).toEqual({
      actual: 0,
      variance: -10,
      attainment: 0,
      met: false,
    });
    expect(summarizeAttainment([rate, zero])).toEqual({
      configured: 2,
      measurable: 1,
      met: 0,
      percent: 0,
    });
    expect(summarizeAttainment([rate]).percent).toBeNull();
  });

  it('does not read or write for a Member and does not allow Admin configuration', async () => {
    const { service, tx } = fixture();
    await expect(
      service.read({ ...admin, role: UserRole.MEMBER }, {}),
    ).rejects.toThrow('Access denied');
    await expect(
      service.createObjective(admin, { title: 'Out of scope', taskIds: ['t'] }),
    ).rejects.toThrow('Access denied');
    expect(tx.kpiObjective.findMany).not.toHaveBeenCalled();
    expect(tx.kpiObjective.create).not.toHaveBeenCalled();
  });

  it('scopes Admin reads to live Team ownership and rejects an out-of-scope Team', async () => {
    const { service, tx } = fixture();
    await service.read(admin, { period: '2026-12' });
    expect(tx.kpiObjective.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { team: { adminId: admin.userId } } }),
    );
    expect(tx.kpiTarget.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: { team: { adminId: admin.userId } },
    });
    expect(tx.task.findMany).not.toHaveBeenCalled();
    await expect(service.read(admin, { teamId: 'other-team' })).rejects.toThrow(
      'Team not found',
    );
    expect(tx.team.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { publicId: 'other-team', adminId: admin.userId },
      }),
    );
  });

  it('excludes cancelled and out-of-scope objective Tasks from the progress denominator', async () => {
    const { service, tx } = fixture();
    tx.kpiObjective.findMany.mockResolvedValue([
      {
        publicId: 'objective-public',
        teamId: 'a-private',
        title: 'Close work',
        team: { publicId: 'a-public', name: 'Team A' },
        tasks: [
          {
            task: {
              publicId: 'task-1',
              title: 'Completed task',
              referenceCode: 'REF-1',
              teamId: 'a-private',
              status: TaskStatus.COMPLETED,
            },
          },
          {
            task: {
              publicId: 'task-2',
              title: 'Active task',
              referenceCode: 'REF-2',
              teamId: 'a-private',
              status: TaskStatus.IN_PROGRESS,
            },
          },
          {
            task: {
              publicId: 'task-3',
              title: 'Cancelled task',
              referenceCode: 'REF-3',
              teamId: 'a-private',
              status: TaskStatus.CANCELLED,
            },
          },
          {
            task: {
              publicId: 'task-4',
              title: 'Other team task',
              referenceCode: 'REF-4',
              teamId: 'b-private',
              status: TaskStatus.COMPLETED,
            },
          },
        ],
      },
    ]);
    const result = await service.read(admin, {});
    expect(result.objectives).toEqual([
      {
        id: 'objective-public',
        title: 'Close work',
        description: undefined,
        team: { id: 'a-public', name: 'Team A' },
        eligible: 2,
        completed: 1,
        progress: 50,
        linkedTasks: [
          {
            id: 'task-1',
            title: 'Completed task',
            referenceCode: 'REF-1',
            status: TaskStatus.COMPLETED,
          },
          {
            id: 'task-2',
            title: 'Active task',
            referenceCode: 'REF-2',
            status: TaskStatus.IN_PROGRESS,
          },
          {
            id: 'task-3',
            title: 'Cancelled task',
            referenceCode: 'REF-3',
            status: TaskStatus.CANCELLED,
          },
        ],
      },
    ]);
  });

  it('validates linked Tasks before writing and locks closed-month targets', async () => {
    const { service, tx } = fixture();
    tx.team.findFirst.mockResolvedValue({ id: 'a-private' });
    await expect(
      service.createObjective(chief, {
        title: 'Close work',
        teamId: 'a-public',
        taskIds: ['t'],
      }),
    ).rejects.toThrow('not available');
    expect(tx.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          publicId: { in: ['t'] },
          status: { not: 'DRAFT' },
          teamId: 'a-private',
        },
      }),
    );
    expect(tx.kpiObjective.create).not.toHaveBeenCalled();
    await expect(
      service.setTarget(chief, {
        period: '2000-01',
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 10,
      }),
    ).rejects.toThrow('closed months');
    expect(tx.kpiTarget.upsert).not.toHaveBeenCalled();
    await expect(
      service.setTarget(chief, {
        period: '2099-12',
        metric: KpiTargetMetric.ON_TIME_COMPLETION_RATE,
        target: 101,
      }),
    ).rejects.toThrow('on-time targets');
    await expect(
      service.setTarget(chief, {
        period: '2099-12',
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 10,
      }),
    ).resolves.toEqual({ id: 'target-public' });
    expect(tx.activityLog.create.mock.calls[0]?.[0]).toMatchObject({
      data: {
        actorId: chief.userId,
        action: 'KPI_TARGET_SET',
        entityPublicId: 'target-public',
      },
    });
  });
});
