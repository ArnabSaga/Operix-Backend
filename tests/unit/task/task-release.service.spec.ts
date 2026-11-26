import { HttpStatus } from '@nestjs/common';
import {
  TaskCompletionMode,
  TaskPriority,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import type { PrismaService } from '../../../src/database/prisma.service';
import {
  TASK_ACTIVITY,
  TASK_ERROR_CODE,
  TASK_NOTIFICATION,
} from '../../../src/modules/task/task.constant';
import { TaskService } from '../../../src/modules/task/task.service';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import { APP_ERROR_CODE } from '../../../src/shared/errors/app-error-code.constant';

const jestApi = import.meta.jest;

const releasedAt = new Date('2026-11-26T10:00:00.000Z');

function createViewer(role: UserRole, userId: string): OperixViewer {
  return {
    userId,
    role,
    status: UserStatus.ACTIVE,
    scope:
      role === UserRole.SUPER_ADMIN
        ? { type: 'GLOBAL' }
        : role === UserRole.ADMIN
          ? { type: 'ADMIN', teamIds: ['team-a'] }
          : { type: 'MEMBER', teamId: 'team-a' },
  };
}

/** Minimal row satisfying `taskSelect` and `mapTaskResponse`. */
function selectedTask(
  overrides: Partial<{
    status: TaskStatus;
    scope: TaskScope;
    startedAt: Date | null;
    allowSelfClaim: boolean;
    assignments: unknown[];
  }> = {},
) {
  return {
    id: 'task-db',
    publicId: 'task-a',
    referenceCode: 'TASK-20261126-ABC123',
    title: 'Open organisation task',
    description: null,
    remarks: null,
    priority: TaskPriority.MEDIUM,
    status: overrides.status ?? TaskStatus.PENDING,
    scope: overrides.scope ?? TaskScope.GLOBAL,
    dueAt: null,
    startedAt: overrides.startedAt ?? null,
    completedAt: null,
    cancelledAt: null,
    completionMode: TaskCompletionMode.DIRECT,
    completionNote: null,
    allowSelfClaim: overrides.allowSelfClaim ?? true,
    scheduledStartAt: null,
    occurrenceKey: null,
    createdById: 'admin-db',
    team: null,
    category: null,
    reviewer: null,
    batch: null,
    createdBy: {
      publicId: 'admin-a',
      name: 'Owner Admin',
      role: UserRole.ADMIN,
      employeeId: null,
      designation: null,
    },
    assignments: overrides.assignments ?? [],
    recurrence: null,
    reminder: null,
    distribution: null,
    createdAt: releasedAt,
    updatedAt: releasedAt,
  };
}

interface HarnessOptions {
  actor?: { id: string; role: UserRole } | null;
  task?: Record<string, unknown> | null;
  assignments?: {
    id: string;
    responsibleUserId: string;
    unassignedAt: Date | null;
  }[];
  closeCount?: number;
  transitionCount?: number;
  updatedTask?: Record<string, unknown>;
}

function createHarness(options: HarnessOptions = {}) {
  const actor =
    options.actor === undefined
      ? { id: 'member-a', role: UserRole.MEMBER }
      : options.actor;
  const task =
    options.task === undefined
      ? {
          id: 'task-db',
          title: 'Open organisation task',
          status: TaskStatus.ASSIGNED,
          scope: TaskScope.GLOBAL,
          startedAt: null,
          recurrenceId: null,
          allowSelfClaim: true,
          createdById: 'admin-db',
        }
      : options.task;
  const assignments = options.assignments ?? [
    {
      id: 'assignment-db',
      responsibleUserId: 'member-a',
      unassignedAt: null,
    },
  ];

  const tx = {
    user: {
      findFirst: jestApi.fn().mockResolvedValue(actor),
    },
    task: {
      findFirst: jestApi.fn().mockResolvedValue(task),
      updateMany: jestApi
        .fn()
        .mockResolvedValue({ count: options.transitionCount ?? 1 }),
      findUnique: jestApi
        .fn()
        .mockResolvedValue(options.updatedTask ?? selectedTask()),
    },
    taskAssignment: {
      findMany: jestApi.fn().mockResolvedValue(assignments),
      updateMany: jestApi
        .fn()
        .mockResolvedValue({ count: options.closeCount ?? 1 }),
    },
    taskStatusHistory: { create: jestApi.fn().mockResolvedValue({ id: 'h' }) },
    activityLog: { create: jestApi.fn().mockResolvedValue({ id: 'l' }) },
    notification: { create: jestApi.fn().mockResolvedValue({ id: 'n' }) },
  };
  const prisma = {
    $transaction: jestApi.fn(
      (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    ),
  } as unknown as PrismaService;
  const mailService = {
    sendTaskAssignedEmail: jestApi.fn().mockResolvedValue(undefined),
  };

  return {
    service: new TaskService(prisma, {
      sendTaskAssignedEmail: jestApi.fn(),
    } as never),
    tx,
    mailService,
  };
}

async function rejectionOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as { getStatus: () => number; getResponse: () => unknown };
  }
  throw new Error('Expected the release to be rejected.');
}

describe('TaskService.releaseTask', () => {
  it('releases a self-claimed GLOBAL Task and returns PENDING without a responsible user', async () => {
    const { service, tx } = createHarness();

    await expect(
      service.releaseTask(createViewer(UserRole.MEMBER, 'member-a'), 'task-a'),
    ).resolves.toMatchObject({
      id: 'task-a',
      status: TaskStatus.PENDING,
      responsible: null,
    });

    expect(tx.taskAssignment.updateMany).toHaveBeenCalledWith({
      where: { id: 'assignment-db', unassignedAt: null },
      data: { unassignedAt: expect.any(Date) as Date },
    });
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-db', status: TaskStatus.ASSIGNED },
      data: { status: TaskStatus.PENDING },
    });
  });

  it('appends one fixed system history row and no other status change', async () => {
    const { service, tx } = createHarness();

    await service.releaseTask(
      createViewer(UserRole.MEMBER, 'member-a'),
      'task-a',
    );

    expect(tx.taskStatusHistory.create).toHaveBeenCalledTimes(1);
    expect(tx.taskStatusHistory.create).toHaveBeenCalledWith({
      data: {
        taskId: 'task-db',
        fromStatus: TaskStatus.ASSIGNED,
        toStatus: TaskStatus.PENDING,
        changedById: 'member-a',
        changedAt: expect.any(Date) as Date,
        notes: 'Task released.',
      },
    });
  });

  it('writes TASK_RELEASED activity without serializing internal identifiers', async () => {
    const { service, tx } = createHarness();

    await service.releaseTask(
      createViewer(UserRole.MEMBER, 'member-a'),
      'task-a',
    );

    expect(tx.activityLog.create).toHaveBeenCalledTimes(1);
    const activity = (
      tx.activityLog.create as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls[0]?.[0] as {
      data: { action: string; actorId: string; metadata?: unknown };
    };

    expect(activity.data.action).toBe(TASK_ACTIVITY.TASK_RELEASED);
    expect(activity.data.actorId).toBe('member-a');
    expect(activity.data.metadata).toBeUndefined();
    expect(JSON.stringify(activity.data.metadata ?? null)).not.toContain(
      'admin-db',
    );
  });

  it('notifies the owner once and never the releaser', async () => {
    const { service, tx } = createHarness();

    await service.releaseTask(
      createViewer(UserRole.MEMBER, 'member-a'),
      'task-a',
    );

    expect(tx.notification.create).toHaveBeenCalledTimes(1);
    expect(tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        receiverId: 'admin-db',
        actorId: 'member-a',
        type: TASK_NOTIFICATION.TASK_RELEASED,
        targetType: 'TASK',
        targetId: 'task-db',
      }) as object,
    });
  });

  it('does not notify when the releaser owns the Task', async () => {
    const { service, tx } = createHarness({
      task: {
        id: 'task-db',
        title: 'Open organisation task',
        status: TaskStatus.ASSIGNED,
        scope: TaskScope.GLOBAL,
        startedAt: null,
        recurrenceId: null,
        allowSelfClaim: true,
        createdById: 'member-a',
      },
    });

    await service.releaseTask(
      createViewer(UserRole.MEMBER, 'member-a'),
      'task-a',
    );

    expect(tx.notification.create).not.toHaveBeenCalled();
  });

  it('releases TEAM work claimed by an Admin-visible Team Member', async () => {
    const { service, tx } = createHarness({
      task: {
        id: 'task-db',
        title: 'Team task',
        status: TaskStatus.ASSIGNED,
        scope: TaskScope.TEAM,
        startedAt: null,
        recurrenceId: null,
        allowSelfClaim: true,
        createdById: 'admin-db',
      },
    });

    await expect(
      service.releaseTask(createViewer(UserRole.MEMBER, 'member-a'), 'task-a'),
    ).resolves.toBeDefined();
    expect(tx.task.updateMany).toHaveBeenCalledTimes(1);
  });

  it('rejects a readable Task held by another user', async () => {
    const { service, tx } = createHarness({
      assignments: [
        {
          id: 'assignment-db',
          responsibleUserId: 'member-b',
          unassignedAt: null,
        },
      ],
    });

    const error = await rejectionOf(
      service.releaseTask(createViewer(UserRole.MEMBER, 'member-a'), 'task-a'),
    );

    expect(error.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(error.getResponse()).toMatchObject({
      code: TASK_ERROR_CODE.TASK_NOT_RESPONSIBLE,
    });
    expect(tx.taskAssignment.updateMany).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a Task with no active assignment', async () => {
    const { service, tx } = createHarness({ assignments: [] });

    const error = await rejectionOf(
      service.releaseTask(createViewer(UserRole.MEMBER, 'member-a'), 'task-a'),
    );

    expect(error.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(tx.taskStatusHistory.create).not.toHaveBeenCalled();
  });

  it('rejects a corrupt double-active assignment defensively', async () => {
    const { service, tx } = createHarness({
      assignments: [
        {
          id: 'assignment-1',
          responsibleUserId: 'member-a',
          unassignedAt: null,
        },
        {
          id: 'assignment-2',
          responsibleUserId: 'member-a',
          unassignedAt: null,
        },
      ],
    });

    const error = await rejectionOf(
      service.releaseTask(createViewer(UserRole.MEMBER, 'member-a'), 'task-a'),
    );

    expect(error.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(tx.taskAssignment.updateMany).not.toHaveBeenCalled();
  });

  it('masks an out-of-scope or missing Task as not found', async () => {
    const { service, tx } = createHarness({ task: null });

    const error = await rejectionOf(
      service.releaseTask(createViewer(UserRole.MEMBER, 'member-a'), 'task-a'),
    );

    expect(error.getStatus()).toBe(HttpStatus.NOT_FOUND);
    expect(error.getResponse()).toMatchObject({
      code: TASK_ERROR_CODE.TASK_NOT_FOUND,
    });
    expect(tx.taskAssignment.updateMany).not.toHaveBeenCalled();
  });

  it('refuses an inactive actor even with a valid request snapshot', async () => {
    const { service, tx } = createHarness({ actor: null });

    const error = await rejectionOf(
      service.releaseTask(createViewer(UserRole.MEMBER, 'member-a'), 'task-a'),
    );

    expect(error.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(error.getResponse()).toMatchObject({
      code: APP_ERROR_CODE.FORBIDDEN,
    });
    expect(tx.task.findFirst).not.toHaveBeenCalled();
  });

  const blockedCases: {
    name: string;
    task: Record<string, unknown>;
    reason: string;
  }[] = [
    {
      name: 'a pending Task',
      task: { status: TaskStatus.PENDING },
      reason: 'TASK_NOT_ASSIGNED',
    },
    {
      name: 'started work',
      task: { status: TaskStatus.IN_PROGRESS, startedAt: new Date() },
      reason: 'TASK_NOT_ASSIGNED',
    },
    {
      name: 'an assigned Task that was already started',
      task: { status: TaskStatus.ASSIGNED, startedAt: new Date() },
      reason: 'WORK_ALREADY_STARTED',
    },
    {
      name: 'a recurring occurrence',
      task: { recurrenceId: 'recurrence-db' },
      reason: 'RECURRING_TASK',
    },
    {
      name: 'an INDIVIDUAL Everyone child',
      task: { scope: TaskScope.INDIVIDUAL },
      reason: 'SCOPE_NOT_RELEASABLE',
    },
    {
      name: 'an administratively assigned Task',
      task: { allowSelfClaim: false },
      reason: 'SELF_CLAIM_NOT_ENABLED',
    },
  ];

  for (const blocked of blockedCases) {
    it(`refuses release of ${blocked.name}`, async () => {
      const { service, tx } = createHarness({
        task: {
          id: 'task-db',
          title: 'Task',
          status: TaskStatus.ASSIGNED,
          scope: TaskScope.GLOBAL,
          startedAt: null,
          recurrenceId: null,
          allowSelfClaim: true,
          createdById: 'admin-db',
          ...blocked.task,
        },
      });

      const error = await rejectionOf(
        service.releaseTask(
          createViewer(UserRole.MEMBER, 'member-a'),
          'task-a',
        ),
      );

      expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
      expect(error.getResponse()).toMatchObject({
        code: TASK_ERROR_CODE.TASK_RELEASE_NOT_ALLOWED,
        details: { reason: blocked.reason },
      });
      expect(tx.taskAssignment.updateMany).not.toHaveBeenCalled();
      expect(tx.task.updateMany).not.toHaveBeenCalled();
      expect(tx.taskStatusHistory.create).not.toHaveBeenCalled();
      expect(tx.notification.create).not.toHaveBeenCalled();
    });
  }

  it('reports a conflict when the assignment closes concurrently', async () => {
    const { service, tx } = createHarness({ closeCount: 0 });

    const error = await rejectionOf(
      service.releaseTask(createViewer(UserRole.MEMBER, 'member-a'), 'task-a'),
    );

    expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(error.getResponse()).toMatchObject({
      code: TASK_ERROR_CODE.TASK_RELEASE_CONFLICT,
    });
    expect(tx.task.updateMany).not.toHaveBeenCalled();
    expect(tx.taskStatusHistory.create).not.toHaveBeenCalled();
  });

  it('reports a conflict when the status transition loses the race', async () => {
    const { service, tx } = createHarness({ transitionCount: 0 });

    const error = await rejectionOf(
      service.releaseTask(createViewer(UserRole.MEMBER, 'member-a'), 'task-a'),
    );

    expect(error.getResponse()).toMatchObject({
      code: TASK_ERROR_CODE.TASK_RELEASE_CONFLICT,
    });
    expect(tx.taskStatusHistory.create).not.toHaveBeenCalled();
    expect(tx.activityLog.create).not.toHaveBeenCalled();
    expect(tx.notification.create).not.toHaveBeenCalled();
  });
});
