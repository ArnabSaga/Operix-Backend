import { HttpStatus } from '@nestjs/common';
import type { PrismaService } from '../../../src/database/prisma.service';
import { TaskBulkService } from '../../../src/modules/task/task-bulk.service';
import { TASK_ERROR_CODE } from '../../../src/modules/task/task.constant';
import type { MailService } from '../../../src/shared/mail/mail.service';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import {
  TaskBatchScope,
  TaskCompletionMode,
  TaskRecurrenceFrequency,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';

const jestApi = import.meta.jest;
const dueAt = new Date('2099-01-01T09:00:00.000Z');

const viewer: OperixViewer = {
  userId: 'chief-db',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'GLOBAL' },
};

interface TeamAdminFixture {
  id: string;
  role: UserRole;
  status: UserStatus;
}

function teamFixture(
  admin: TeamAdminFixture = {
    id: 'admin-db',
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
  },
  overrides: Partial<{ id: string; publicId: string; name: string }> = {},
) {
  return {
    id: overrides.id ?? 'team-db',
    publicId: overrides.publicId ?? 'team-public',
    name: overrides.name ?? 'Team DB',
    admin,
  };
}

function recipient(
  role: UserRole,
  id: string,
  team: ReturnType<typeof teamFixture> | null = role === UserRole.MEMBER
    ? teamFixture()
    : null,
) {
  return {
    id,
    publicId: `${id}-public`,
    name: id,
    email: `${id}@example.com`,
    role,
    teamMembership: team ? { team } : null,
  };
}

function createHarness(recipients: ReturnType<typeof recipient>[]) {
  let taskNumber = 0;
  const sendTaskAssignedEmail = jestApi.fn().mockResolvedValue(undefined);
  const tx = {
    team: {
      findFirst: jestApi
        .fn()
        .mockResolvedValue({ ...teamFixture(), publicId: 'team-public' }),
    },
    user: { findMany: jestApi.fn().mockResolvedValue(recipients) },
    taskCategory: { findUnique: jestApi.fn() },
    taskBatch: {
      create: jestApi.fn().mockResolvedValue({
        id: 'batch-db',
        publicId: 'batch-public',
      }),
      findUnique: jestApi.fn().mockResolvedValue(null),
    },
    taskBatchRecurrence: {
      create: jestApi.fn().mockResolvedValue({ id: 'recurrence-db' }),
      findUnique: jestApi.fn(),
      update: jestApi.fn().mockResolvedValue({ id: 'recurrence-db' }),
    },
    task: {
      create: jestApi
        .fn()
        .mockImplementation(
          ({
            data,
          }: {
            data: { title: string; priority: string; dueAt: Date };
          }) => {
            taskNumber += 1;
            return Promise.resolve({
              id: `task-db-${taskNumber}`,
              publicId: `task-public-${taskNumber}`,
              referenceCode: `TASK-${taskNumber}`,
              title: data.title,
              priority: data.priority,
              dueAt: data.dueAt,
            });
          },
        ),
    },
    taskAssignment: { create: jestApi.fn().mockResolvedValue({}) },
    taskStatusHistory: { createMany: jestApi.fn().mockResolvedValue({}) },
    activityLog: { create: jestApi.fn().mockResolvedValue({}) },
    notification: { create: jestApi.fn().mockResolvedValue({}) },
  };
  const transactionMock = jestApi.fn(
    (callback: (client: typeof tx) => unknown) => callback(tx),
  );
  const prisma = {
    team: tx.team,
    user: tx.user,
    $transaction: transactionMock,
  } as unknown as PrismaService;
  const mail = {
    sendTaskAssignedEmail,
  } as unknown as MailService;
  const config = {
    get: jestApi.fn().mockReturnValue('Asia/Dhaka'),
  };

  return {
    service: new TaskBulkService(prisma, mail, config as never),
    tx,
    prisma,
    transactionMock,
    sendTaskAssignedEmail,
  };
}

function rejectionOf(promise: Promise<unknown>) {
  return expect(promise).rejects.toMatchObject({
    status: HttpStatus.CONFLICT,
    response: expect.objectContaining({
      code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
    }) as object,
  });
}

describe('TaskBulkService', () => {
  it('creates one independent review Task per active Admin and Member', async () => {
    const { service, tx, sendTaskAssignedEmail } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
      recipient(UserRole.MEMBER, 'member-db'),
    ]);

    await expect(
      service.createBulkTask(viewer, {
        title: 'Complete annual compliance review',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      }),
    ).resolves.toEqual({
      batchId: 'batch-public',
      recipients: { total: 2, admins: 1, members: 1 },
      createdTasks: 2,
    });

    expect(tx.task.create).toHaveBeenCalledTimes(2);
    expect(tx.task.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          scope: TaskScope.INDIVIDUAL,
          status: TaskStatus.ASSIGNED,
          completionMode: TaskCompletionMode.REVIEW_REQUIRED,
          reviewerUserId: 'chief-db',
          teamId: null,
          batchId: 'batch-db',
        }) as object,
      }),
    );
    expect(tx.task.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          reviewerUserId: 'admin-db',
          teamId: 'team-db',
        }) as object,
      }),
    );
    expect(tx.taskAssignment.create).toHaveBeenCalledTimes(2);
    expect(sendTaskAssignedEmail).toHaveBeenCalledTimes(2);
  });

  it('reports NO_ACTIVE_RECIPIENTS without writing anything', async () => {
    const { service, tx } = createHarness([]);

    await expect(
      service.createBulkTask(viewer, {
        title: 'Complete annual compliance review',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: {
        code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        message: 'No active Admin or Member recipients are available.',
        details: {
          scope: TaskBatchScope.GLOBAL,
          reason: 'NO_ACTIVE_RECIPIENTS',
          teamId: null,
          counts: { admins: 0, members: 0, eligible: 0, blocked: 0 },
          blocked: [],
          blockedTruncated: false,
        },
      },
    });

    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.taskBatchRecurrence.create).not.toHaveBeenCalled();
  });

  it('reports a Member with no Team membership by public UUID only', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.MEMBER, 'member-db', null),
    ]);

    await expect(
      service.createBulkTask(viewer, {
        title: 'Complete annual compliance review',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: {
        code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        message: 'Every active Member must have an active Team Admin reviewer.',
        details: {
          reason: 'MEMBER_WITHOUT_ACTIVE_REVIEWER',
          counts: { admins: 0, members: 1, eligible: 0, blocked: 1 },
          blocked: [
            {
              id: 'member-db-public',
              reason: 'NO_TEAM_MEMBERSHIP',
              teamId: null,
            },
          ],
        },
      },
    });
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
  });

  it('reports an inactive Team Admin reviewer', async () => {
    const { service } = createHarness([
      recipient(
        UserRole.MEMBER,
        'member-db',
        teamFixture({
          id: 'admin-db',
          role: UserRole.ADMIN,
          status: UserStatus.INACTIVE,
        }),
      ),
    ]);

    await expect(
      service.createBulkTask(viewer, {
        title: 'Complete annual compliance review',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      }),
    ).rejects.toMatchObject({
      response: {
        details: {
          reason: 'MEMBER_WITHOUT_ACTIVE_REVIEWER',
          blocked: [
            {
              id: 'member-db-public',
              reason: 'TEAM_ADMIN_INACTIVE',
              teamId: 'team-public',
            },
          ],
        },
      },
    });
  });

  it('reports a Team owner who is not an Admin', async () => {
    const { service } = createHarness([
      recipient(
        UserRole.MEMBER,
        'member-db',
        teamFixture({
          id: 'member-owner-db',
          role: UserRole.MEMBER,
          status: UserStatus.ACTIVE,
        }),
      ),
    ]);

    await expect(
      service.createBulkTask(viewer, {
        title: 'Complete annual compliance review',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      }),
    ).rejects.toMatchObject({
      response: {
        details: {
          blocked: [
            {
              id: 'member-db-public',
              reason: 'TEAM_ADMIN_NOT_ADMIN',
              teamId: 'team-public',
            },
          ],
        },
      },
    });
  });

  it('blocks a mixed batch and creates no partial work', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
      recipient(UserRole.MEMBER, 'valid-member-db'),
      recipient(UserRole.MEMBER, 'orphan-member-db', null),
    ]);

    await expect(
      service.createBulkTask(viewer, {
        title: 'Mixed recipient batch',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: {
        code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        details: {
          counts: { admins: 1, members: 2, eligible: 2, blocked: 1 },
          blocked: [
            {
              id: 'orphan-member-db-public',
              reason: 'NO_TEAM_MEMBERSHIP',
              teamId: null,
            },
          ],
        },
      },
    });

    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.taskAssignment.create).not.toHaveBeenCalled();
    expect(tx.taskStatusHistory.createMany).not.toHaveBeenCalled();
    expect(tx.notification.create).not.toHaveBeenCalled();
    expect(tx.activityLog.create).not.toHaveBeenCalled();
  });

  it('bounds the blocked recipient list while keeping the full count', async () => {
    const blockedMembers = Array.from({ length: 12 }, (_, index) =>
      recipient(UserRole.MEMBER, `orphan-${index}`, null),
    );
    const { service, tx } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
      ...blockedMembers,
    ]);

    let details:
      | { counts: unknown; blocked: unknown[]; blockedTruncated: boolean }
      | undefined;
    try {
      await service.createBulkTask(viewer, {
        title: 'Complete annual compliance review',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      });
    } catch (error) {
      details = (error as { response: { details: typeof details } }).response
        .details;
    }

    expect(details).toMatchObject({
      counts: { admins: 1, members: 12, eligible: 1, blocked: 12 },
      blockedTruncated: true,
    });
    expect(details?.blocked).toHaveLength(10);
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
  });

  it('rejects a Team whose Admin is inactive before writing', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
    ]);
    tx.team.findFirst.mockResolvedValue({
      id: 'team-db',
      publicId: 'team-public',
      name: 'Team DB',
      admin: {
        id: 'admin-db',
        role: UserRole.ADMIN,
        status: UserStatus.INACTIVE,
      },
    });

    await expect(
      service.createBulkTask(viewer, {
        title: 'Team operations check',
        dueAt,
        scope: TaskBatchScope.TEAM,
        teamId: 'team-public',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: {
        code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        message: 'The selected Team must have an active Admin.',
        details: {
          scope: TaskBatchScope.TEAM,
          reason: 'TEAM_WITHOUT_ACTIVE_ADMIN',
          teamId: 'team-public',
        },
      },
    });
    expect(tx.user.findMany).not.toHaveBeenCalled();
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
  });

  it('rejects a Team that does not exist with TEAM_UNAVAILABLE', async () => {
    const { service, tx } = createHarness([]);
    tx.team.findFirst.mockResolvedValue(null);

    await expect(
      service.createBulkTask(viewer, {
        title: 'Team operations check',
        dueAt,
        scope: TaskBatchScope.TEAM,
        teamId: 'team-missing',
      }),
    ).rejects.toMatchObject({
      response: {
        code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        message: 'The selected Team is unavailable.',
        details: { reason: 'TEAM_UNAVAILABLE', teamId: 'team-missing' },
      },
    });
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
  });

  it('keeps the missing category failure unchanged', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
    ]);
    tx.taskCategory.findUnique.mockResolvedValue(null);

    await expect(
      service.createBulkTask(viewer, {
        title: 'Categorised batch',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
        categoryId: 'category-missing',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: {
        code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        message: 'Task category does not exist.',
      },
    });
    expect(tx.taskBatchRecurrence.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
  });

  it('validates a weekly recurrence before persisting the series', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.MEMBER, 'orphan-member-db', null),
    ]);

    await rejectionOf(
      service.createBulkTask(viewer, {
        title: 'Weekly operations check',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
        recurrence: {
          frequency: TaskRecurrenceFrequency.WEEKLY,
        },
      }),
    );

    expect(tx.taskBatchRecurrence.create).not.toHaveBeenCalled();
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
  });

  it('creates a server-owned recurring batch and links its first occurrence', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
    ]);

    await service.createBulkTask(viewer, {
      title: 'Weekly operations check',
      dueAt,
      scope: TaskBatchScope.GLOBAL,
      recurrence: {
        frequency: TaskRecurrenceFrequency.WEEKLY,
        reminderLeadMinutes: 720,
      },
    });

    expect(tx.taskBatchRecurrence.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scope: TaskBatchScope.GLOBAL,
          frequency: TaskRecurrenceFrequency.WEEKLY,
          reminderLeadMinutes: 720,
          anchorDueAt: dueAt,
        }) as object,
      }),
    );
    const batchCalls = (
      tx.taskBatch.create as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls;
    const batchCreate = batchCalls[0]?.[0] as {
      data: { recurrenceId: string | null; occurrenceKey: string | null };
    };
    expect(batchCreate.data.recurrenceId).toBe('recurrence-db');
    expect(typeof batchCreate.data.occurrenceKey).toBe('string');
  });

  it('limits a Team batch to its active Admin and Members', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
      recipient(UserRole.MEMBER, 'member-db'),
    ]);

    await service.createBulkTask(viewer, {
      title: 'Team operations check',
      dueAt,
      scope: TaskBatchScope.TEAM,
      teamId: 'team-public',
    });

    const teamCalls = (
      tx.team.findFirst as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls;
    const recipientCalls = (
      tx.user.findMany as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls;
    const teamFind = teamCalls[0]?.[0] as {
      where: { publicId: string };
    };
    const recipientFind = recipientCalls[0]?.[0] as {
      where: { OR: unknown[] };
    };
    expect(teamFind.where.publicId).toBe('team-public');
    expect(recipientFind.where.OR).toHaveLength(2);
  });

  it('re-resolves recipients and materializes the next batch occurrence', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.ADMIN, 'new-admin-db'),
      recipient(UserRole.MEMBER, 'new-member-db'),
    ]);
    tx.taskBatchRecurrence.findUnique.mockResolvedValue(
      recurringTemplate(new Date('2099-01-08T09:00:00.000Z')),
    );

    await expect(
      service.reconcileRecurrence(
        'recurrence-db',
        new Date('2099-01-08T09:01:00.000Z'),
      ),
    ).resolves.toBe('generated');

    expect(tx.user.findMany).toHaveBeenCalledTimes(1);
    expect(tx.task.create).toHaveBeenCalledTimes(2);
    expect(tx.taskBatchRecurrence.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          nextOccurrenceAt: new Date('2099-01-15T09:00:00.000Z'),
        }) as object,
      }),
    );
  });

  it('does not replay an already materialized batch occurrence', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
    ]);
    tx.taskBatchRecurrence.findUnique.mockResolvedValue(
      recurringTemplate(new Date('2099-01-08T09:00:00.000Z')),
    );
    tx.taskBatch.findUnique.mockResolvedValue({ id: 'existing-batch-db' });

    await expect(
      service.reconcileRecurrence(
        'recurrence-db',
        new Date('2099-01-08T09:01:00.000Z'),
      ),
    ).resolves.toBe('noop');
    expect(tx.user.findMany).not.toHaveBeenCalled();
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
  });

  it('blocks a Team occurrence atomically when a current reviewer is invalid', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.MEMBER, 'member-without-reviewer', null),
    ]);
    tx.taskBatchRecurrence.findUnique.mockResolvedValue(
      recurringTemplate(new Date('2099-01-08T09:00:00.000Z'), {
        scope: TaskBatchScope.TEAM,
        teamId: 'team-db',
      }),
    );

    await expect(
      service.reconcileRecurrence(
        'recurrence-db',
        new Date('2099-01-08T09:01:00.000Z'),
      ),
    ).resolves.toBe('blocked');
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.taskBatchRecurrence.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastBlockedReason: 'TEAM_NOT_AVAILABLE',
        }) as object,
      }),
    );
  });

  it('blocks a Global occurrence when recipients become invalid, then recovers', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.MEMBER, 'orphan-member-db', null),
    ]);
    tx.taskBatchRecurrence.findUnique.mockResolvedValue(
      recurringTemplate(new Date('2099-01-08T09:00:00.000Z')),
    );

    await expect(
      service.reconcileRecurrence(
        'recurrence-db',
        new Date('2099-01-08T09:01:00.000Z'),
      ),
    ).resolves.toBe('blocked');
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.taskBatchRecurrence.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastBlockedReason: 'INVALID_SERIES_CONFIGURATION',
        }) as object,
      }),
    );

    // A later occurrence with a repaired recipient set must generate normally.
    tx.user.findMany.mockResolvedValue([
      recipient(UserRole.ADMIN, 'admin-db'),
      recipient(UserRole.MEMBER, 'member-db'),
    ]);
    tx.taskBatchRecurrence.findUnique.mockResolvedValue(
      recurringTemplate(new Date('2099-01-08T09:00:00.000Z'), {
        lastBlockedOccurrenceKey: '2099-01-08',
        lastBlockedReason: 'INVALID_SERIES_CONFIGURATION',
      }),
    );

    await expect(
      service.reconcileRecurrence(
        'recurrence-db',
        new Date('2099-01-08T09:01:00.000Z'),
      ),
    ).resolves.toBe('generated');
    expect(tx.task.create).toHaveBeenCalledTimes(2);
  });
});

describe('TaskBulkService.previewBulkRecipients', () => {
  it('answers a blocked Global preview without touching the database transaction', async () => {
    const { service, tx, transactionMock } = createHarness([]);

    await expect(
      service.previewBulkRecipients(TaskBatchScope.GLOBAL),
    ).resolves.toEqual({
      scope: TaskBatchScope.GLOBAL,
      team: null,
      eligibility: {
        status: 'BLOCKED',
        reason: 'NO_ACTIVE_RECIPIENTS',
        counts: { admins: 0, members: 0, eligible: 0, blocked: 0 },
        blocked: [],
        blockedTruncated: false,
      },
    });

    expect(transactionMock).not.toHaveBeenCalled();
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.taskBatchRecurrence.create).not.toHaveBeenCalled();
    expect(tx.notification.create).not.toHaveBeenCalled();
  });

  it('returns counts for a valid Global preview', async () => {
    const { service, transactionMock } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
      recipient(UserRole.MEMBER, 'member-db'),
    ]);

    await expect(
      service.previewBulkRecipients(TaskBatchScope.GLOBAL),
    ).resolves.toEqual({
      scope: TaskBatchScope.GLOBAL,
      team: null,
      eligibility: {
        status: 'ELIGIBLE',
        reason: null,
        counts: { admins: 1, members: 1, eligible: 2, blocked: 0 },
        blocked: [],
        blockedTruncated: false,
      },
    });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('reports a Team without an active Admin without throwing', async () => {
    const { service, tx } = createHarness([]);
    tx.team.findFirst.mockResolvedValue({
      id: 'team-db',
      publicId: 'team-public',
      name: 'Team DB',
      admin: {
        id: 'admin-db',
        role: UserRole.ADMIN,
        status: UserStatus.INACTIVE,
      },
    });

    await expect(
      service.previewBulkRecipients(TaskBatchScope.TEAM, 'team-public'),
    ).resolves.toEqual({
      scope: TaskBatchScope.TEAM,
      team: { id: 'team-public', name: 'Team DB' },
      eligibility: {
        status: 'BLOCKED',
        reason: 'TEAM_WITHOUT_ACTIVE_ADMIN',
        counts: { admins: 0, members: 0, eligible: 0, blocked: 0 },
        blocked: [],
        blockedTruncated: false,
      },
    });
    expect(tx.user.findMany).not.toHaveBeenCalled();
  });

  it('reports an unavailable Team without throwing', async () => {
    const { service, tx } = createHarness([]);
    tx.team.findFirst.mockResolvedValue(null);

    await expect(
      service.previewBulkRecipients(TaskBatchScope.TEAM, 'team-missing'),
    ).resolves.toEqual({
      scope: TaskBatchScope.TEAM,
      team: null,
      eligibility: {
        status: 'BLOCKED',
        reason: 'TEAM_UNAVAILABLE',
        counts: { admins: 0, members: 0, eligible: 0, blocked: 0 },
        blocked: [],
        blockedTruncated: false,
      },
    });
  });

  it('counts the Team Admin and Members for a valid Team preview', async () => {
    const { service } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
      recipient(UserRole.MEMBER, 'member-db'),
    ]);

    await expect(
      service.previewBulkRecipients(TaskBatchScope.TEAM, 'team-public'),
    ).resolves.toMatchObject({
      scope: TaskBatchScope.TEAM,
      team: { id: 'team-public', name: 'Team DB' },
      eligibility: {
        status: 'ELIGIBLE',
        counts: { admins: 1, members: 1, eligible: 2, blocked: 0 },
      },
    });
  });

  it('rejects an inconsistent scope and Team pairing', async () => {
    const { service } = createHarness([]);

    await expect(
      service.previewBulkRecipients(TaskBatchScope.GLOBAL, 'team-public'),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      response: { code: 'VALIDATION_ERROR' },
    });
    await expect(
      service.previewBulkRecipients(TaskBatchScope.TEAM),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      response: { code: 'VALIDATION_ERROR' },
    });
  });
});

function recurringTemplate(
  nextOccurrenceAt: Date,
  overrides: Partial<{
    scope: TaskBatchScope;
    teamId: string | null;
    lastBlockedOccurrenceKey: string | null;
    lastBlockedReason: 'INVALID_SERIES_CONFIGURATION' | 'TEAM_NOT_AVAILABLE';
  }> = {},
) {
  return {
    id: 'recurrence-db',
    createdById: viewer.userId,
    scope: TaskBatchScope.GLOBAL,
    teamId: null,
    categoryId: null,
    title: 'Weekly operations check',
    description: null,
    remarks: null,
    priority: 'MEDIUM' as const,
    frequency: TaskRecurrenceFrequency.WEEKLY,
    anchorLocalDay: null,
    anchorLocalWeekday: 5,
    anchorLocalTime: '15:00:00',
    nextOccurrenceAt,
    reminderLeadMinutes: null,
    isActive: true,
    lastBlockedOccurrenceKey: null,
    lastBlockedReason: null,
    createdBy: { role: UserRole.SUPER_ADMIN, status: UserStatus.ACTIVE },
    ...overrides,
  };
}
