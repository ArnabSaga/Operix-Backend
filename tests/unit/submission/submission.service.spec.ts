import { HttpStatus } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import {
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import { PrismaService } from '../../../src/database/prisma.service';
import {
  SUBMISSION_ACTIVITY,
  SUBMISSION_ERROR_CODE,
  SUBMISSION_NOTIFICATION,
} from '../../../src/modules/submission/submission.constant';
import { buildSubmissionScopeWhere } from '../../../src/modules/submission/policies/submission-scope.policy';
import type { SafeSubmissionResponse } from '../../../src/modules/submission/submission.interface';
import { SubmissionService } from '../../../src/modules/submission/submission.service';
import { TASK_ERROR_CODE } from '../../../src/modules/task/task.constant';
import { APP_ERROR_CODE } from '../../../src/shared/errors/app-error-code.constant';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

const jestApi = import.meta.jest;

const fixedDate = new Date('2026-08-21T10:00:00.000Z');

function createViewer(role: UserRole): OperixViewer {
  return {
    userId:
      role === UserRole.ADMIN
        ? 'admin-a'
        : role === UserRole.MEMBER
          ? 'member-a'
          : 'chief-a',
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

function createSubmission(
  overrides: Partial<SafeSubmissionResponse> = {},
): SafeSubmissionResponse {
  const submission = {
    id: 'submission-a',
    taskId: 'task-a',
    taskTitle: 'Task A',
    submittedById: 'member-a',
    submittedBy: null,
    version: 1,
    editRevision: 0,
    submissionText: 'Completed assigned workload.',
    submittedAt: fixedDate,
    createdAt: fixedDate,
    updatedAt: fixedDate,
    lastEditedBy: null,
    attachments: [],
    reviewStatus: 'PENDING_REVIEW' as const,
    reviewedAt: null,
    reviewedBy: null,
    ...overrides,
  };
  Object.defineProperties(submission, {
    publicId: { value: submission.id, enumerable: false },
    task: {
      value: { publicId: submission.taskId, title: 'Task A' },
      enumerable: false,
    },
  });
  return submission;
}

function createKnownRequestError(code: string): Error {
  return new Prisma.PrismaClientKnownRequestError('Prisma error', {
    code,
    clientVersion: 'test',
  });
}

function newSubmissionService(tx: Record<string, unknown>): SubmissionService {
  const prisma = {
    $transaction: jestApi.fn(
      (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx),
    ),
  };
  return new SubmissionService(prisma as unknown as PrismaService);
}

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

describe('submission scope policy', () => {
  it('scopes submission reads by viewer role', () => {
    expect(
      buildSubmissionScopeWhere(createViewer(UserRole.SUPER_ADMIN)),
    ).toEqual({});
    expect(buildSubmissionScopeWhere(createViewer(UserRole.ADMIN))).toEqual({
      OR: [
        { submittedById: 'admin-a' },
        { task: { teamId: null, reviewerUserId: 'admin-a' } },
        { task: { teamId: { in: ['team-a'] } } },
      ],
    });
    expect(buildSubmissionScopeWhere(createViewer(UserRole.MEMBER))).toEqual({
      submittedById: 'member-a',
    });
  });
});

describe('SubmissionService', () => {
  it('creates first submission for current Member and keeps Task waiting for review', async () => {
    const submission = createSubmission();
    const tx = {
      task: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'task-a',
          status: TaskStatus.IN_PROGRESS,
          completionMode: 'REVIEW_REQUIRED',
          reviewerUserId: 'admin-a',
          teamId: 'team-a',
          team: {
            adminId: 'admin-a',
            admin: { role: 'ADMIN', status: 'ACTIVE' },
          },
        }),
        update: jestApi.fn().mockResolvedValue({ id: 'task-a' }),
      },
      taskSubmission: {
        findFirst: jestApi.fn().mockResolvedValue(null),
        create: jestApi.fn().mockResolvedValue(submission),
      },
      taskSubmissionRevision: {
        create: jestApi.fn().mockResolvedValue({}),
      },
      taskStatusHistory: {
        create: jestApi.fn().mockResolvedValue({ id: 'history-a' }),
      },
      activityLog: {
        create: jestApi.fn().mockResolvedValue({ id: 'activity-a' }),
      },
      notification: {
        create: jestApi.fn().mockResolvedValue({ id: 'notification-a' }),
      },
    };
    const prisma = {
      $transaction: jestApi.fn(
        (callback: (transaction: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new SubmissionService(prisma as unknown as PrismaService);

    await expect(
      service.createSubmission(createViewer(UserRole.MEMBER), 'task-a', {
        submissionText: 'Completed assigned workload.',
      }),
    ).resolves.toEqual(submission);

    expect(tx.task.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          publicId: 'task-a',
          assignments: {
            some: {
              responsibleUserId: 'member-a',
              unassignedAt: null,
            },
          },
        },
      }),
    );
    expect(tx.taskSubmission.create).toHaveBeenCalledWith({
      data: {
        taskId: 'task-a',
        submittedById: 'member-a',
        version: 1,
        editRevision: 0,
        submissionText: 'Completed assigned workload.',
      },
      select: expect.any(Object) as object,
    });
    expect(tx.task.update).toHaveBeenCalledWith({
      where: {
        id: 'task-a',
      },
      data: {
        status: TaskStatus.SUBMITTED,
      },
      select: {
        id: true,
      },
    });
    expect(tx.taskStatusHistory.create).toHaveBeenCalledWith({
      data: {
        taskId: 'task-a',
        fromStatus: TaskStatus.IN_PROGRESS,
        toStatus: TaskStatus.SUBMITTED,
        changedById: 'member-a',
        notes: 'Task submitted.',
      },
    });
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: SUBMISSION_ACTIVITY.TASK_SUBMITTED,
        actorId: 'member-a',
        entityId: 'task-a',
        metadata: {
          version: 1,
        },
      }) as Record<string, unknown>,
    });
    expect(tx.notification.create).toHaveBeenCalledWith({
      data: {
        receiverId: 'admin-a',
        actorId: 'member-a',
        type: SUBMISSION_NOTIFICATION.TASK_SUBMITTED,
        title: 'Task submitted',
        body: 'A task submission is ready for review.',
        targetType: 'SUBMISSION',
        targetId: 'submission-a',
      },
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 15000,
    });
  });

  it('lets the current Responsible Admin submit a Teamless upward-review Task to its Super Admin reviewer', async () => {
    const submission = createSubmission({
      submittedById: 'admin-a',
    });
    const tx = {
      task: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'task-a',
          status: TaskStatus.IN_PROGRESS,
          completionMode: 'REVIEW_REQUIRED',
          teamId: null,
          team: null,
          reviewerUserId: 'chief-a',
        }),
        update: jestApi.fn().mockResolvedValue({ id: 'task-a' }),
      },
      taskSubmission: {
        findFirst: jestApi.fn().mockResolvedValue(null),
        create: jestApi.fn().mockResolvedValue(submission),
      },
      taskSubmissionRevision: {
        create: jestApi.fn().mockResolvedValue({}),
      },
      taskStatusHistory: {
        create: jestApi.fn().mockResolvedValue({ id: 'history-a' }),
      },
      activityLog: {
        create: jestApi.fn().mockResolvedValue({ id: 'activity-a' }),
      },
      notification: {
        create: jestApi.fn().mockResolvedValue({ id: 'notification-a' }),
      },
    };
    const prisma = {
      $transaction: jestApi.fn(
        (callback: (transaction: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new SubmissionService(prisma as unknown as PrismaService);

    await expect(
      service.createSubmission(createViewer(UserRole.ADMIN), 'task-a', {
        submissionText: 'Upward review report.',
      }),
    ).resolves.toEqual(submission);

    expect(tx.task.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          publicId: 'task-a',
          assignments: {
            some: {
              responsibleUserId: 'admin-a',
              unassignedAt: null,
            },
          },
        },
      }),
    );
    expect(tx.taskSubmission.create).toHaveBeenCalledWith({
      data: {
        taskId: 'task-a',
        submittedById: 'admin-a',
        version: 1,
        editRevision: 0,
        submissionText: 'Upward review report.',
      },
      select: expect.any(Object) as object,
    });
    expect(tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        receiverId: 'chief-a',
        actorId: 'admin-a',
        targetType: 'SUBMISSION',
      }) as Record<string, unknown>,
    });
  });

  it('routes the review notification to the current Team Admin after a transfer', async () => {
    const submission = createSubmission();
    const tx = {
      task: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'task-a',
          status: TaskStatus.IN_PROGRESS,
          completionMode: 'REVIEW_REQUIRED',
          // Historical attribution still names the predecessor.
          reviewerUserId: 'admin-a',
          teamId: 'team-a',
          team: {
            adminId: 'admin-b',
            admin: { role: 'ADMIN', status: 'ACTIVE' },
          },
        }),
        update: jestApi.fn().mockResolvedValue({ id: 'task-a' }),
      },
      taskSubmission: {
        findFirst: jestApi.fn().mockResolvedValue(null),
        create: jestApi.fn().mockResolvedValue(submission),
      },
      taskSubmissionRevision: {
        create: jestApi.fn().mockResolvedValue({}),
      },
      taskStatusHistory: {
        create: jestApi.fn().mockResolvedValue({ id: 'history-a' }),
      },
      activityLog: {
        create: jestApi.fn().mockResolvedValue({ id: 'activity-a' }),
      },
      notification: {
        create: jestApi.fn().mockResolvedValue({ id: 'notification-a' }),
      },
    };
    const service = newSubmissionService(tx);

    await expect(
      service.createSubmission(createViewer(UserRole.MEMBER), 'task-a', {
        submissionText: 'Completed assigned workload.',
      }),
    ).resolves.toEqual(submission);

    expect(tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        receiverId: 'admin-b',
        actorId: 'member-a',
        targetType: 'SUBMISSION',
      }) as Record<string, unknown>,
    });
  });

  it('preserves a Team submission without notifying when no eligible Team Admin exists', async () => {
    const submission = createSubmission();
    const tx = {
      task: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'task-a',
          status: TaskStatus.IN_PROGRESS,
          completionMode: 'REVIEW_REQUIRED',
          reviewerUserId: 'admin-a',
          teamId: 'team-a',
          team: {
            adminId: 'admin-a',
            admin: { role: 'ADMIN', status: 'SUSPENDED' },
          },
        }),
        update: jestApi.fn().mockResolvedValue({ id: 'task-a' }),
      },
      taskSubmission: {
        findFirst: jestApi.fn().mockResolvedValue(null),
        create: jestApi.fn().mockResolvedValue(submission),
      },
      taskSubmissionRevision: {
        create: jestApi.fn().mockResolvedValue({}),
      },
      taskStatusHistory: {
        create: jestApi.fn().mockResolvedValue({ id: 'history-a' }),
      },
      activityLog: {
        create: jestApi.fn().mockResolvedValue({ id: 'activity-a' }),
      },
      notification: {
        create: jestApi.fn().mockResolvedValue({ id: 'notification-a' }),
      },
    };
    const service = newSubmissionService(tx);

    await expect(
      service.createSubmission(createViewer(UserRole.MEMBER), 'task-a', {
        submissionText: 'Completed assigned workload.',
      }),
    ).resolves.toEqual(submission);

    // Never falls back to the historical reviewer.
    expect(tx.notification.create).not.toHaveBeenCalled();
    expect(tx.taskStatusHistory.create).toHaveBeenCalled();
    expect(tx.activityLog.create).toHaveBeenCalled();
  });

  it('keeps the named-reviewer recipient for a Teamless submission', async () => {
    const submission = createSubmission({
      submittedById: 'admin-a',
    });
    const tx = {
      task: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'task-a',
          status: TaskStatus.IN_PROGRESS,
          completionMode: 'REVIEW_REQUIRED',
          teamId: null,
          team: null,
          reviewerUserId: 'chief-a',
        }),
        update: jestApi.fn().mockResolvedValue({ id: 'task-a' }),
      },
      taskSubmission: {
        findFirst: jestApi.fn().mockResolvedValue(null),
        create: jestApi.fn().mockResolvedValue(submission),
      },
      taskSubmissionRevision: {
        create: jestApi.fn().mockResolvedValue({}),
      },
      taskStatusHistory: {
        create: jestApi.fn().mockResolvedValue({ id: 'history-a' }),
      },
      activityLog: {
        create: jestApi.fn().mockResolvedValue({ id: 'activity-a' }),
      },
      notification: {
        create: jestApi.fn().mockResolvedValue({ id: 'notification-a' }),
      },
    };
    const service = newSubmissionService(tx);

    await expect(
      service.createSubmission(createViewer(UserRole.ADMIN), 'task-a', {
        submissionText: 'Upward review report.',
      }),
    ).resolves.toEqual(submission);

    expect(tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ receiverId: 'chief-a' }) as Record<
        string,
        unknown
      >,
    });
  });

  it('returns TASK_NOT_FOUND when the current Member cannot access the Task', async () => {
    const tx = {
      task: {
        findFirst: jestApi.fn().mockResolvedValue(null),
      },
    };
    const prisma = {
      $transaction: jestApi.fn(
        (callback: (transaction: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new SubmissionService(prisma as unknown as PrismaService);

    try {
      await service.createSubmission(createViewer(UserRole.MEMBER), 'task-a', {
        submissionText: 'Done.',
      });
      throw new Error('Expected submission to fail.');
    } catch (error) {
      expectAppException(error, {
        status: HttpStatus.NOT_FOUND,
        code: TASK_ERROR_CODE.TASK_NOT_FOUND,
      });
    }
  });

  it('rejects submission from invalid Task states', async () => {
    const tx = {
      task: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'task-a',
          status: TaskStatus.SUBMITTED,
          completionMode: 'REVIEW_REQUIRED',
          reviewerUserId: 'admin-a',
          teamId: 'team-a',
          team: {
            adminId: 'admin-a',
            admin: { role: 'ADMIN', status: 'ACTIVE' },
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
    const service = new SubmissionService(prisma as unknown as PrismaService);

    try {
      await service.createSubmission(createViewer(UserRole.MEMBER), 'task-a', {
        submissionText: 'Done.',
      });
      throw new Error('Expected submission to fail.');
    } catch (error) {
      expectAppException(error, {
        status: HttpStatus.CONFLICT,
        code: SUBMISSION_ERROR_CODE.SUBMISSION_NOT_ALLOWED,
      });
    }
  });

  it('creates resubmission version 2 and preserves prior versions', async () => {
    const submission = createSubmission({
      id: 'submission-b',
      version: 2,
    });
    const tx = {
      task: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'task-a',
          status: TaskStatus.REVISION_REQUIRED,
          completionMode: 'REVIEW_REQUIRED',
          reviewerUserId: 'admin-a',
          teamId: 'team-a',
          team: {
            adminId: 'admin-a',
            admin: { role: 'ADMIN', status: 'ACTIVE' },
          },
        }),
        update: jestApi.fn().mockResolvedValue({ id: 'task-a' }),
      },
      taskSubmission: {
        findFirst: jestApi.fn().mockResolvedValue({ version: 1 }),
        create: jestApi.fn().mockResolvedValue(submission),
      },
      taskSubmissionRevision: {
        create: jestApi.fn().mockResolvedValue({}),
      },
      taskStatusHistory: {
        create: jestApi.fn().mockResolvedValue({ id: 'history-a' }),
      },
      activityLog: {
        create: jestApi.fn().mockResolvedValue({ id: 'activity-a' }),
      },
      notification: {
        create: jestApi.fn().mockResolvedValue({ id: 'notification-a' }),
      },
    };
    const prisma = {
      $transaction: jestApi.fn(
        (callback: (transaction: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new SubmissionService(prisma as unknown as PrismaService);

    await expect(
      service.createSubmission(createViewer(UserRole.MEMBER), 'task-a', {
        submissionText: 'Revised workload.',
      }),
    ).resolves.toEqual(submission);

    expect(tx.taskSubmission.findFirst).toHaveBeenCalledWith({
      where: {
        taskId: 'task-a',
      },
      orderBy: {
        version: 'desc',
      },
      select: {
        version: true,
      },
    });
    expect(tx.taskSubmission.create).toHaveBeenCalledWith({
      data: {
        taskId: 'task-a',
        submittedById: 'member-a',
        version: 2,
        editRevision: 0,
        submissionText: 'Revised workload.',
      },
      select: expect.any(Object) as object,
    });
    expect(tx.task.update).toHaveBeenCalledWith({
      where: {
        id: 'task-a',
      },
      data: {
        status: TaskStatus.RESUBMITTED,
      },
      select: {
        id: true,
      },
    });
    expect(tx.taskStatusHistory.create).toHaveBeenCalledWith({
      data: {
        taskId: 'task-a',
        fromStatus: TaskStatus.REVISION_REQUIRED,
        toStatus: TaskStatus.RESUBMITTED,
        changedById: 'member-a',
        notes: 'Task resubmitted.',
      },
    });
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: SUBMISSION_ACTIVITY.TASK_RESUBMITTED,
        metadata: {
          version: 2,
        },
      }) as Record<string, unknown>,
    });
    expect(tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: SUBMISSION_NOTIFICATION.TASK_RESUBMITTED,
        targetType: 'SUBMISSION',
        targetId: 'submission-b',
      }) as Record<string, unknown>,
    });
  });

  it('rejects resubmission when no previous submission exists', async () => {
    const tx = {
      task: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'task-a',
          status: TaskStatus.REVISION_REQUIRED,
          completionMode: 'REVIEW_REQUIRED',
          reviewerUserId: 'admin-a',
          teamId: 'team-a',
          team: {
            adminId: 'admin-a',
            admin: { role: 'ADMIN', status: 'ACTIVE' },
          },
        }),
      },
      taskSubmission: {
        findFirst: jestApi.fn().mockResolvedValue(null),
      },
    };
    const prisma = {
      $transaction: jestApi.fn(
        (callback: (transaction: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new SubmissionService(prisma as unknown as PrismaService);

    try {
      await service.createSubmission(createViewer(UserRole.MEMBER), 'task-a', {
        submissionText: 'Revised.',
      });
      throw new Error('Expected resubmission to fail.');
    } catch (error) {
      expectAppException(error, {
        status: HttpStatus.CONFLICT,
        code: SUBMISSION_ERROR_CODE.SUBMISSION_NOT_ALLOWED,
      });
    }
  });

  it('maps submission version uniqueness races to CONCURRENT_MODIFICATION', async () => {
    const tx = {
      task: {
        findFirst: jestApi.fn().mockResolvedValue({
          id: 'task-a',
          status: TaskStatus.IN_PROGRESS,
          completionMode: 'REVIEW_REQUIRED',
          reviewerUserId: 'admin-a',
          teamId: 'team-a',
          team: {
            adminId: 'admin-a',
            admin: { role: 'ADMIN', status: 'ACTIVE' },
          },
        }),
      },
      taskSubmission: {
        findFirst: jestApi.fn().mockResolvedValue(null),
        create: jestApi
          .fn()
          .mockRejectedValue(createKnownRequestError('P2002')),
      },
    };
    const prisma = {
      $transaction: jestApi.fn(
        (callback: (transaction: typeof tx) => Promise<unknown>) =>
          callback(tx),
      ),
    };
    const service = new SubmissionService(prisma as unknown as PrismaService);

    try {
      await service.createSubmission(createViewer(UserRole.MEMBER), 'task-a', {
        submissionText: 'Done.',
      });
      throw new Error('Expected submission to fail.');
    } catch (error) {
      expectAppException(error, {
        status: HttpStatus.CONFLICT,
        code: APP_ERROR_CODE.CONCURRENT_MODIFICATION,
      });
    }
  });

  it('enforces Admin submission detail scope through Prisma where', async () => {
    const submission = createSubmission();
    const prisma = {
      taskSubmission: {
        findFirst: jestApi.fn().mockResolvedValue(submission),
      },
    };
    const service = new SubmissionService(prisma as unknown as PrismaService);

    await expect(
      service.getSubmission(createViewer(UserRole.ADMIN), 'submission-a'),
    ).resolves.toEqual(submission);

    expect(prisma.taskSubmission.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          publicId: 'submission-a',
          OR: [
            { submittedById: 'admin-a' },
            { task: { teamId: null, reviewerUserId: 'admin-a' } },
            { task: { teamId: { in: ['team-a'] } } },
          ],
        },
      }),
    );
  });

  it('lets Members read their own historical submissions but not another Member submission', async () => {
    const submission = createSubmission();
    const prisma = {
      taskSubmission: {
        findMany: jestApi.fn().mockResolvedValue([submission]),
        count: jestApi.fn().mockResolvedValue(1),
        findFirst: jestApi.fn().mockResolvedValue(null),
      },
    };
    const service = new SubmissionService(prisma as unknown as PrismaService);

    await expect(
      service.listTaskSubmissions(createViewer(UserRole.MEMBER), 'task-a', {}),
    ).resolves.toEqual({
      data: [submission],
      meta: {
        page: 1,
        limit: 20,
        total: 1,
        totalPages: 1,
      },
    });

    expect(prisma.taskSubmission.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          task: { publicId: 'task-a' },
          submittedById: 'member-a',
        },
        orderBy: [{ version: 'desc' }, { id: 'desc' }],
        skip: 0,
        take: 20,
      }),
    );

    try {
      await service.getSubmission(
        createViewer(UserRole.MEMBER),
        'submission-b',
      );
      throw new Error('Expected submission lookup to fail.');
    } catch (error) {
      expectAppException(error, {
        status: HttpStatus.NOT_FOUND,
        code: SUBMISSION_ERROR_CODE.SUBMISSION_NOT_FOUND,
      });
    }
  });
});
