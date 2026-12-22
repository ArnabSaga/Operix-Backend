import { HttpStatus } from '@nestjs/common';
import {
  TaskCompletionMode,
  TaskDistributionStatus,
  TaskPriority,
  TaskReminderStatus,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import type { PrismaService } from '../../../src/database/prisma.service';
import { TaskService } from '../../../src/modules/task/task.service';
import {
  TASK_ACTIVITY,
  TASK_ERROR_CODE,
} from '../../../src/modules/task/task.constant';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

const jestApi = import.meta.jest;
const taskPublicId = '11111111-1111-4111-8111-111111111111';

const adminViewer: OperixViewer = {
  userId: 'admin-a',
  role: UserRole.ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'ADMIN', teamIds: ['team-a'] },
};
const memberViewer: OperixViewer = {
  userId: 'member-a',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
  scope: { type: 'MEMBER', teamId: 'team-a' },
};

function taskResponse(status = TaskStatus.CANCELLED) {
  const now = new Date('2026-12-21T10:00:00.000Z');
  return {
    id: 'task-db',
    publicId: taskPublicId,
    referenceCode: 'TASK-20261221-ABC123',
    title: 'Prepare schedule',
    description: null,
    remarks: null,
    priority: TaskPriority.MEDIUM,
    status,
    scope: TaskScope.TEAM,
    dueAt: null,
    startedAt: null,
    completedAt: null,
    cancelledAt: status === TaskStatus.CANCELLED ? now : null,
    completionMode: TaskCompletionMode.REVIEW_REQUIRED,
    completionNote: null,
    allowSelfClaim: false,
    scheduledStartAt: null,
    occurrenceKey: null,
    createdById: 'admin-a',
    team: { publicId: 'team-public', name: 'Team A', adminId: 'admin-a' },
    category: null,
    reviewer: null,
    batch: null,
    createdBy: {
      publicId: 'admin-public',
      name: 'Admin A',
      role: UserRole.ADMIN,
      employeeId: null,
      designation: null,
    },
    assignments: [
      {
        responsibleUserId: 'member-a',
        responsibleUser: {
          publicId: 'member-public',
          name: 'Member A',
          role: UserRole.MEMBER,
          employeeId: null,
          designation: null,
        },
      },
    ],
    recurrence: null,
    reminder: null,
    distribution: null,
    createdAt: now,
    updatedAt: now,
  };
}

function createHarness(overrides: Record<string, unknown> = {}) {
  const initial = {
    id: 'task-db',
    createdById: 'admin-a',
    teamId: 'team-a',
    team: { adminId: 'admin-a' },
    title: 'Prepare schedule',
    status: TaskStatus.ASSIGNED,
    startedAt: null,
    cancelledAt: null,
    assignments: [{ responsibleUserId: 'member-a' }],
    _count: { submissions: 0 },
    ...overrides,
  };
  const tx = {
    task: {
      findFirst: jestApi.fn().mockResolvedValue(initial),
      findUnique: jestApi
        .fn()
        .mockImplementation(
          ({ select }: { select?: { publicId?: boolean } }) => {
            if (select && Object.keys(select).length === 1 && select.publicId) {
              return Promise.resolve({ publicId: taskPublicId });
            }
            return Promise.resolve(taskResponse());
          },
        ),
      updateMany: jestApi.fn().mockResolvedValue({ count: 1 }),
    },
    taskReminder: { updateMany: jestApi.fn().mockResolvedValue({ count: 1 }) },
    taskDistribution: {
      updateMany: jestApi.fn().mockResolvedValue({ count: 1 }),
    },
    taskStatusHistory: {
      create: jestApi.fn().mockResolvedValue({ id: 'history-db' }),
    },
    activityLog: {
      create: jestApi.fn().mockResolvedValue({ id: 'activity-db' }),
    },
    notification: {
      create: jestApi.fn().mockResolvedValue({ id: 'notification-db' }),
    },
  };
  const prisma = {
    $transaction: jestApi.fn(
      (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    ),
  } as unknown as PrismaService;
  return {
    service: new TaskService(prisma, {
      sendTaskAssignedEmail: jestApi.fn(),
    } as never),
    tx,
  };
}

function expectAppException(
  error: unknown,
  status: number,
  code: string,
): void {
  const exception = error as {
    getStatus: () => number;
    getResponse: () => { code: string };
  };
  expect(exception.getStatus()).toBe(status);
  expect(exception.getResponse().code).toBe(code);
}

describe('TaskService.cancelTask', () => {
  it('cancels an unstarted Task, closes pending reminder/distribution, audits, and notifies the responsible user', async () => {
    const { service, tx } = createHarness();

    const result = await service.cancelTask(adminViewer, taskPublicId, {
      note: 'No longer needed',
    });

    expect(result.status).toBe(TaskStatus.CANCELLED);
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'task-db',
        status: { in: [TaskStatus.PENDING, TaskStatus.ASSIGNED] },
        startedAt: null,
        cancelledAt: null,
      },
      data: {
        status: TaskStatus.CANCELLED,
        cancelledAt: expect.any(Date) as Date,
      },
    });
    expect(tx.taskReminder.updateMany).toHaveBeenCalledWith({
      where: { taskId: 'task-db', status: TaskReminderStatus.PENDING },
      data: { status: TaskReminderStatus.CANCELLED },
    });
    expect(tx.taskDistribution.updateMany).toHaveBeenCalledWith({
      where: { taskId: 'task-db', status: TaskDistributionStatus.PENDING },
      data: { status: TaskDistributionStatus.CANCELLED },
    });
    expect(tx.taskStatusHistory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        taskId: 'task-db',
        fromStatus: TaskStatus.ASSIGNED,
        toStatus: TaskStatus.CANCELLED,
        changedById: 'admin-a',
        notes: 'Task cancelled: No longer needed',
      }) as Record<string, unknown>,
    });
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'admin-a',
        action: TASK_ACTIVITY.TASK_CANCELLED,
        entityId: 'task-db',
        metadata: { note: 'No longer needed' },
      }) as Record<string, unknown>,
    });
    expect(tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        receiverId: 'member-a',
        actorId: 'admin-a',
        type: 'TASK_CANCELLED',
        targetId: 'task-db',
      }) as Record<string, unknown>,
    });
  });

  it('rejects Tasks that have started or have submission history', async () => {
    const started = createHarness({
      status: TaskStatus.IN_PROGRESS,
      startedAt: new Date('2026-12-21T09:00:00.000Z'),
    });
    await started.service.cancelTask(adminViewer, taskPublicId, {}).then(
      () => fail('expected rejection'),
      (error: unknown) =>
        expectAppException(
          error,
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_NOT_CANCELLABLE,
        ),
    );
    expect(started.tx.task.updateMany).not.toHaveBeenCalled();

    const submitted = createHarness({ _count: { submissions: 1 } });
    await submitted.service.cancelTask(adminViewer, taskPublicId, {}).then(
      () => fail('expected rejection'),
      (error: unknown) =>
        expectAppException(
          error,
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_NOT_CANCELLABLE,
        ),
    );
    expect(submitted.tx.task.updateMany).not.toHaveBeenCalled();
  });

  it('denies non-administrative viewers and reports concurrent state changes safely', async () => {
    const member = createHarness();
    await member.service.cancelTask(memberViewer, taskPublicId, {}).then(
      () => fail('expected rejection'),
      (error: unknown) =>
        expectAppException(error, HttpStatus.FORBIDDEN, 'FORBIDDEN'),
    );
    expect(member.tx.task.updateMany).not.toHaveBeenCalled();

    const raced = createHarness();
    raced.tx.task.updateMany.mockResolvedValue({ count: 0 });
    await raced.service.cancelTask(adminViewer, taskPublicId, {}).then(
      () => fail('expected rejection'),
      (error: unknown) =>
        expectAppException(
          error,
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_NOT_CANCELLABLE,
        ),
    );
    expect(raced.tx.taskStatusHistory.create).not.toHaveBeenCalled();
  });
});
