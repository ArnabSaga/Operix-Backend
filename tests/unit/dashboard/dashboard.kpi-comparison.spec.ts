import {
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import { DashboardService } from '../../../src/modules/dashboard/dashboard.service';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

interface MockFn {
  mockReturnValue: (value: unknown) => MockFn;
  mockResolvedValue: (value: unknown) => MockFn;
  mock: { calls: unknown[][] };
}
interface JestRunner {
  fn: () => MockFn;
  useFakeTimers: () => void;
  useRealTimers: () => void;
  setSystemTime: (value: Date) => void;
}

const jestApi = import.meta.jest as unknown as JestRunner;
const now = new Date('2026-12-09T12:00:00.000Z');
const baseline = new Date(now.getTime() - 7 * 86_400_000);

const superAdmin: OperixViewer = {
  userId: 'chief-a',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'GLOBAL' },
};

const admin: OperixViewer = {
  userId: 'admin-a',
  role: UserRole.ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'ADMIN', teamIds: ['team-a', 'team-b'] },
};

function buildService(prisma: Record<string, unknown>) {
  const configService = {
    get: jestApi.fn().mockReturnValue('UTC'),
  };
  return new DashboardService(
    prisma as never,
    {} as never,
    {} as never,
    configService as never,
  );
}

describe('DashboardService.getKpiComparison', () => {
  beforeEach(() => {
    jestApi.useFakeTimers();
    jestApi.setSystemTime(now);
  });

  afterEach(() => {
    jestApi.useRealTimers();
  });

  it('reconstructs the baseline from terminal timestamps and the status log', async () => {
    const tasks = [
      // Completed before the baseline: terminal regardless of the log.
      {
        id: 't1',
        dueAt: null,
        completedAt: new Date('2026-12-01T00:00:00Z'),
        cancelledAt: null,
      },
      // Cancelled before the baseline.
      {
        id: 't2',
        dueAt: null,
        completedAt: null,
        cancelledAt: new Date('2026-12-02T00:00:00Z'),
      },
      // In progress at the baseline, already overdue then.
      {
        id: 't3',
        dueAt: new Date('2026-11-28T00:00:00Z'),
        completedAt: null,
        cancelledAt: null,
      },
      // No log and no terminal stamp: created state is PENDING.
      { id: 't4', dueAt: null, completedAt: null, cancelledAt: null },
      // Completed after the baseline, so still in progress and overdue at it.
      {
        id: 't5',
        dueAt: new Date('2026-11-30T00:00:00Z'),
        completedAt: new Date('2026-12-08T00:00:00Z'),
        cancelledAt: null,
      },
    ];
    const history = [
      { taskId: 't3', toStatus: TaskStatus.ASSIGNED },
      { taskId: 't3', toStatus: TaskStatus.IN_PROGRESS },
      { taskId: 't5', toStatus: TaskStatus.IN_PROGRESS },
    ];
    const prisma = {
      task: { findMany: jestApi.fn().mockResolvedValue(tasks) },
      taskStatusHistory: { findMany: jestApi.fn().mockResolvedValue(history) },
    };
    const service = buildService(prisma);

    const result = await service.getKpiComparison(superAdmin);

    expect(result.windowDays).toBe(7);
    expect(result.baselineAt).toEqual(baseline);
    expect(result.previous).toEqual({
      totalTasks: 5,
      completedTasks: 1,
      inProgressTasks: 2,
      overdueTasks: 2,
    });
    // Population is "existed at the baseline", never "all tasks".
    expect(prisma.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [{ status: { not: 'DRAFT' } }, { createdAt: { lt: baseline } }],
        },
      }),
    );
    // History is bounded to the same baseline instant.
    expect(prisma.taskStatusHistory.findMany).toHaveBeenCalledTimes(1);
    const historyArgs = prisma.taskStatusHistory.findMany.mock
      .calls[0]?.[0] as {
      where: { changedAt: unknown };
    };
    expect(historyArgs.where.changedAt).toEqual({ lte: baseline });
  });

  it('scopes an Admin comparison to their own teams', async () => {
    const prisma = {
      task: { findMany: jestApi.fn().mockResolvedValue([]) },
      taskStatusHistory: { findMany: jestApi.fn() },
    };
    const service = buildService(prisma);

    const result = await service.getKpiComparison(admin);

    expect(result.previous).toEqual({
      totalTasks: 0,
      completedTasks: 0,
      inProgressTasks: 0,
      overdueTasks: 0,
    });
    expect(prisma.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              status: { not: 'DRAFT' },
              teamId: { in: ['team-a', 'team-b'] },
            },
            { createdAt: { lt: baseline } },
          ],
        },
      }),
    );
    // No tasks -> no history query at all.
    expect(prisma.taskStatusHistory.findMany).not.toHaveBeenCalled();
  });
});
