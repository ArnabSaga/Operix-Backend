import type { ConfigService } from '@nestjs/config';
import {
  TaskCompletionMode,
  TaskPriority,
  TaskRecurrenceBlockedReason,
  TaskRecurrenceFrequency,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import type { ApplicationConfiguration } from '../../../src/config/configuration';
import { PrismaService } from '../../../src/database/prisma.service';
import {
  TASK_ACTIVITY,
  TASK_ERROR_CODE,
} from '../../../src/modules/task/task.constant';
import { TaskRecurrenceService } from '../../../src/modules/task/task-recurrence.service';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import { AppException } from '../../../src/shared/errors/app.exception';

const jestApi = import.meta.jest;
const recurrenceId = 'recurrence-db';
const recurrencePublicId = '44444444-4444-4444-8444-444444444444';
const dueAt = new Date('2026-11-05T03:00:00.000Z');
const now = new Date('2026-11-05T04:00:00.000Z');

const viewer: OperixViewer = {
  userId: 'owner-db',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'GLOBAL' },
};

function configService(): ConfigService<ApplicationConfiguration, true> {
  return {
    get: jestApi.fn().mockReturnValue('Asia/Dhaka'),
  } as unknown as ConfigService<ApplicationConfiguration, true>;
}

function recurrenceResponse(distributionLeadMinutes: number | null) {
  return {
    id: recurrenceId,
    publicId: recurrencePublicId,
    frequency: TaskRecurrenceFrequency.MONTHLY,
    scope: TaskScope.GLOBAL,
    title: 'Monthly Financial Submission',
    description: null,
    remarks: null,
    priority: TaskPriority.MEDIUM,
    anchorDueAt: new Date('2026-10-05T03:00:00.000Z'),
    anchorLocalDay: 5,
    anchorLocalWeekday: null,
    anchorLocalTime: '09:00:00',
    nextOccurrenceAt: dueAt,
    reminderLeadMinutes: 1_440,
    isActive: true,
    broadcastAll: distributionLeadMinutes !== null,
    distributionLeadMinutes,
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    updatedAt: new Date('2026-10-01T00:00:00.000Z'),
    createdBy: {
      publicId: '22222222-2222-4222-8222-222222222222',
      name: 'Owner',
      role: UserRole.SUPER_ADMIN,
      employeeId: null,
      designation: null,
    },
    defaultResponsibleUser: {
      publicId: '33333333-3333-4333-8333-333333333333',
      name: 'Responsible',
      role: UserRole.ADMIN,
      employeeId: null,
      designation: null,
    },
    team: null,
    category: null,
  };
}

function transactionPrisma(tx: Record<string, unknown>): PrismaService {
  return {
    $transaction: jestApi.fn(
      (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    ),
  } as unknown as PrismaService;
}

function generationRecurrence(distributionLeadMinutes: number | null) {
  return {
    id: recurrenceId,
    publicId: recurrencePublicId,
    isActive: true,
    frequency: TaskRecurrenceFrequency.MONTHLY,
    scope: TaskScope.GLOBAL,
    title: 'Monthly Financial Submission',
    description: null,
    remarks: null,
    priority: TaskPriority.MEDIUM,
    anchorDueAt: new Date('2026-10-05T03:00:00.000Z'),
    anchorLocalDay: 5,
    anchorLocalWeekday: null,
    anchorLocalTime: '09:00:00',
    nextOccurrenceAt: dueAt,
    reminderLeadMinutes: 1_440,
    broadcastAll: distributionLeadMinutes !== null,
    distributionLeadMinutes,
    lastBlockedOccurrenceKey: null,
    lastBlockedReason: null,
    lastBlockedNotifiedAt: null,
    teamId: null,
    categoryId: null,
    createdById: 'owner-db',
    defaultResponsibleUserId: 'responsible-db',
    defaultResponsibleUser: {
      id: 'responsible-db',
      name: 'Responsible',
      email: 'responsible@example.com',
      status: UserStatus.ACTIVE as UserStatus,
    },
    createdBy: {
      id: 'owner-db',
      status: UserStatus.ACTIVE as UserStatus,
    },
    team: null,
    tasks: [
      {
        id: 'october-task-db',
        dueAt: new Date('2026-10-05T03:00:00.000Z'),
        status: TaskStatus.COMPLETED,
        occurrenceKey: '2026-10-05',
      },
    ],
  };
}

describe('TaskRecurrenceService distribution updates', () => {
  it('updates the series lead without changing an existing occurrence distribution', async () => {
    const existing = {
      id: recurrenceId,
      createdById: 'owner-db',
      isActive: true,
      frequency: TaskRecurrenceFrequency.MONTHLY,
      anchorDueAt: new Date('2026-10-05T03:00:00.000Z'),
      anchorLocalDay: 5,
      anchorLocalWeekday: null,
      anchorLocalTime: '09:00:00',
      nextOccurrenceAt: dueAt,
      scope: TaskScope.GLOBAL,
    };
    const taskDistribution = {
      update: jestApi.fn(),
      updateMany: jestApi.fn(),
    };
    const tx = {
      taskRecurrence: {
        findFirst: jestApi
          .fn()
          .mockImplementation(({ where }) =>
            Promise.resolve(
              'publicId' in where ? existing : { publicId: recurrencePublicId },
            ),
          ),
        update: jestApi.fn().mockResolvedValue(recurrenceResponse(720)),
      },
      taskDistribution,
      activityLog: {
        create: jestApi.fn().mockResolvedValue({ id: 'activity-db' }),
      },
    };
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      {} as never,
      configService(),
    );

    const result = await service.updateRecurrence(viewer, recurrencePublicId, {
      distributionLeadMinutes: 720,
    });

    expect(tx.taskRecurrence.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          broadcastAll: true,
          distributionLeadMinutes: 720,
        }) as object,
      }),
    );
    expect(result.distributionLeadMinutes).toBe(720);
    expect(taskDistribution.update).not.toHaveBeenCalled();
    expect(taskDistribution.updateMany).not.toHaveBeenCalled();
  });

  it('disables only future distributions when the series lead becomes null', async () => {
    const existing = {
      id: recurrenceId,
      createdById: 'owner-db',
      isActive: true,
      frequency: TaskRecurrenceFrequency.MONTHLY,
      anchorDueAt: new Date('2026-10-05T03:00:00.000Z'),
      anchorLocalDay: 5,
      anchorLocalWeekday: null,
      anchorLocalTime: '09:00:00',
      nextOccurrenceAt: dueAt,
      scope: TaskScope.GLOBAL,
    };
    const taskDistribution = { updateMany: jestApi.fn() };
    const tx = {
      taskRecurrence: {
        findFirst: jestApi
          .fn()
          .mockImplementation(({ where }) =>
            Promise.resolve(
              'publicId' in where ? existing : { publicId: recurrencePublicId },
            ),
          ),
        update: jestApi.fn().mockResolvedValue(recurrenceResponse(null)),
      },
      taskDistribution,
      activityLog: {
        create: jestApi.fn().mockResolvedValue({ id: 'activity-db' }),
      },
    };
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      {} as never,
      configService(),
    );

    const result = await service.updateRecurrence(viewer, recurrencePublicId, {
      distributionLeadMinutes: null,
    });

    expect(tx.taskRecurrence.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          broadcastAll: false,
          distributionLeadMinutes: null,
        }) as object,
      }),
    );
    expect(result.distributionLeadMinutes).toBeNull();
    expect(taskDistribution.updateMany).not.toHaveBeenCalled();
  });
});

describe('TaskRecurrenceService future occurrence distribution', () => {
  it('uses the updated lead for the next generated occurrence', async () => {
    const recurrence = generationRecurrence(720);
    const tx = generationTransaction(recurrence);
    const mailService = {
      sendTaskAssignedEmail: jestApi.fn().mockResolvedValue(undefined),
    };
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      mailService as never,
      configService(),
    );

    await expect(service.reconcileRecurrence(recurrenceId, now)).resolves.toBe(
      'generated',
    );

    expect(tx.task.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          recurrenceId,
          occurrenceKey: '2026-11-05',
          scope: TaskScope.GLOBAL,
          teamId: null,
          createdById: 'owner-db',
          assignments: {
            create: {
              responsibleUserId: 'responsible-db',
              assignedById: 'owner-db',
            },
          },
          reminder: {
            create: {
              scheduledAt: new Date('2026-11-04T03:00:00.000Z'),
            },
          },
          distribution: {
            create: {
              scheduledAt: new Date('2026-11-04T15:00:00.000Z'),
            },
          },
        }) as object,
      }),
    );
    expect(mailService.sendTaskAssignedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: '55555555-5555-4555-8555-555555555555',
        referenceCode: 'TASK-20261105-ABC123',
      }),
    );
    expect(tx.taskRecurrence.update).toHaveBeenCalledWith({
      where: { id: recurrenceId },
      data: {
        nextOccurrenceAt: new Date('2026-12-05T03:00:00.000Z'),
        lastBlockedOccurrenceKey: null,
        lastBlockedReason: null,
        lastBlockedNotifiedAt: null,
      },
    });
  });

  it('creates no future distribution after the series lead is disabled', async () => {
    const recurrence = generationRecurrence(null);
    const tx = generationTransaction(recurrence);
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      {
        sendTaskAssignedEmail: jestApi.fn().mockResolvedValue(undefined),
      } as never,
      configService(),
    );

    await expect(service.reconcileRecurrence(recurrenceId, now)).resolves.toBe(
      'generated',
    );

    const taskData = (
      tx.task.create as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls[0]?.[0] as { data: Record<string, unknown> };
    expect(taskData.data).not.toHaveProperty('distribution');
  });
});

describe('TaskRecurrenceService blocked recurrence deduplication', () => {
  it('writes one operational event for the same occurrence and reason', async () => {
    const recurrence = {
      ...generationRecurrence(null),
      defaultResponsibleUser: {
        id: 'responsible-db',
        name: 'Responsible',
        email: 'responsible@example.com',
        status: UserStatus.SUSPENDED,
      },
    };
    const tx = generationTransaction(recurrence);
    tx.taskRecurrence.update.mockImplementation(({ data }) => {
      Object.assign(recurrence, data);
      return Promise.resolve({ id: recurrenceId });
    });
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      {} as never,
      configService(),
    );

    await expect(service.reconcileRecurrence(recurrenceId, now)).resolves.toBe(
      'blocked',
    );
    await expect(service.reconcileRecurrence(recurrenceId, now)).resolves.toBe(
      'blocked',
    );

    expect(tx.activityLog.create).toHaveBeenCalledTimes(1);
    expect(tx.notification.create).toHaveBeenCalledTimes(1);
  });
});

function generationTransaction(
  recurrence: Pick<
    ReturnType<typeof generationRecurrence>,
    'title' | 'priority'
  >,
) {
  const taskPublicId = '55555555-5555-4555-8555-555555555555';

  return {
    taskRecurrence: {
      findUnique: jestApi.fn().mockResolvedValue(recurrence),
      update: jestApi.fn().mockResolvedValue({ id: recurrenceId }),
    },
    task: {
      findUnique: jestApi
        .fn()
        .mockImplementation(({ where }) =>
          Promise.resolve(
            'recurrenceId_occurrenceKey' in where
              ? null
              : { publicId: taskPublicId },
          ),
        ),
      create: jestApi.fn().mockResolvedValue({
        id: 'november-task-db',
        publicId: taskPublicId,
        referenceCode: 'TASK-20261105-ABC123',
        title: recurrence.title,
        priority: recurrence.priority,
        dueAt,
      }),
    },
    taskStatusHistory: {
      createMany: jestApi.fn().mockResolvedValue({ count: 2 }),
    },
    activityLog: {
      create: jestApi.fn().mockResolvedValue({ id: 'activity-db' }),
    },
    notification: {
      create: jestApi.fn().mockResolvedValue({ id: 'notification-db' }),
    },
  };
}

const teamPublicId = '77777777-7777-4777-8777-777777777777';
const occurrencePublicId = '66666666-6666-4666-8666-666666666666';

const adminViewer: OperixViewer = {
  userId: 'admin-a-db',
  role: UserRole.ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'ADMIN', teamIds: ['team-a-db'] },
};

const memberViewer: OperixViewer = {
  userId: 'member-a1-db',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
  scope: { type: 'MEMBER', teamId: 'team-a-db' },
};

function seriesResponse(overrides: Record<string, unknown> = {}) {
  return { ...recurrenceResponse(null), ...overrides };
}

function teamSeries(overrides: Record<string, unknown> = {}) {
  return seriesResponse({
    scope: TaskScope.TEAM,
    team: { publicId: teamPublicId, name: 'Team A' },
    ...overrides,
  });
}

function occurrenceTask() {
  return {
    id: 'occurrence-db',
    publicId: occurrencePublicId,
    referenceCode: 'TASK-20261105-ABC123',
    title: 'November submission',
    description: null,
    remarks: null,
    priority: TaskPriority.MEDIUM,
    status: TaskStatus.ASSIGNED,
    scope: TaskScope.TEAM,
    dueAt,
    startedAt: null,
    completedAt: null,
    cancelledAt: null,
    completionMode: TaskCompletionMode.DIRECT,
    completionNote: null,
    allowSelfClaim: false,
    scheduledStartAt: null,
    occurrenceKey: '2026-11-05',
    team: { publicId: teamPublicId, name: 'Team A' },
    category: null,
    reviewer: null,
    batch: null,
    createdBy: {
      publicId: '22222222-2222-4222-8222-222222222222',
      name: 'Owner',
      role: UserRole.ADMIN,
      employeeId: null,
      designation: null,
    },
    assignments: [
      {
        responsibleUser: {
          publicId: '33333333-3333-4333-8333-333333333333',
          name: 'Responsible',
          role: UserRole.MEMBER,
          employeeId: null,
          designation: null,
        },
      },
    ],
    recurrence: null,
    reminder: null,
    distribution: null,
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
  };
}

/**
 * Provides only the read delegate the recurrence reads are allowed to use.
 * Any other Prisma access throws, so a read endpoint that starts writing fails
 * the test instead of silently mutating data.
 */
function readOnlyPrisma(resolved: unknown) {
  const findFirst = jestApi.fn().mockResolvedValue(resolved);
  const allowedRecurrenceKeys = new Set<PropertyKey>(['findFirst']);
  const taskRecurrence = new Proxy(
    { findFirst },
    {
      get(target, property) {
        if (allowedRecurrenceKeys.has(property)) {
          return target.findFirst;
        }
        throw new Error(
          `Recurrence read accessed ${String(property)} on taskRecurrence`,
        );
      },
    },
  );
  const allowedPrismaKeys = new Set<PropertyKey>(['taskRecurrence']);
  const prisma = new Proxy(
    { taskRecurrence },
    {
      get(target, property) {
        if (allowedPrismaKeys.has(property)) {
          return target.taskRecurrence;
        }
        throw new Error(`Recurrence read accessed ${String(property)}`);
      },
    },
  );
  return { prisma: prisma as unknown as PrismaService, findFirst };
}

function readService(prisma: PrismaService): TaskRecurrenceService {
  return new TaskRecurrenceService(prisma, {} as never, configService());
}

function readArguments(findFirst: unknown): {
  where: Record<string, unknown>;
  select: Record<string, unknown>;
} {
  const calls = (findFirst as { mock: { calls: unknown[][] } }).mock.calls;
  const argument = calls[0]?.[0] as
    | { where?: Record<string, unknown>; select?: Record<string, unknown> }
    | undefined;
  return { where: argument?.where ?? {}, select: argument?.select ?? {} };
}

async function expectRecurrenceNotFound(
  operation: Promise<unknown>,
): Promise<void> {
  const error = await operation.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(AppException);
  const exception = error as AppException;
  expect(exception.getStatus()).toBe(404);
  expect(exception.getResponse()).toMatchObject({
    code: TASK_ERROR_CODE.TASK_RECURRENCE_NOT_FOUND,
    message: 'Task recurrence not found.',
  });
}

describe('TaskRecurrenceService recurrence read scoping', () => {
  it('lets a Super Admin read any series without a scope restriction', async () => {
    const { prisma, findFirst } = readOnlyPrisma(teamSeries());
    const service = readService(prisma);

    const result = await service.getRecurrence(viewer, recurrencePublicId);

    expect(readArguments(findFirst).where).toEqual({
      publicId: recurrencePublicId,
    });
    expect(result.id).toBe(recurrencePublicId);
    expect(result.team?.id).toBe(teamPublicId);
  });

  it('lets an Admin read a Team they currently administer', async () => {
    const { prisma, findFirst } = readOnlyPrisma(teamSeries());
    const service = readService(prisma);

    const result = await service.getRecurrence(adminViewer, recurrencePublicId);

    expect(readArguments(findFirst).where).toEqual({
      publicId: recurrencePublicId,
      AND: [
        {
          OR: [
            { scope: TaskScope.TEAM, team: { adminId: 'admin-a-db' } },
            {
              scope: TaskScope.GLOBAL,
              defaultResponsibleUserId: 'admin-a-db',
            },
          ],
        },
      ],
    });
    expect(result.id).toBe(recurrencePublicId);
  });

  it('hides a foreign Team series from another Admin', async () => {
    const { prisma, findFirst } = readOnlyPrisma(null);
    const service = readService(prisma);

    await expectRecurrenceNotFound(
      service.getRecurrence(adminViewer, recurrencePublicId),
    );

    const serialized = JSON.stringify(readArguments(findFirst).where);
    expect(serialized).toContain('"adminId":"admin-a-db"');
    expect(serialized).not.toContain('createdById');
  });

  it('denies a former Team Admin even when they created the series', async () => {
    const { prisma, findFirst } = readOnlyPrisma(null);
    const service = readService(prisma);

    await expectRecurrenceNotFound(
      service.getRecurrence(adminViewer, recurrencePublicId),
    );

    const { where } = readArguments(findFirst);
    expect(JSON.stringify(where)).not.toContain('createdById');
  });

  it('lets a current Team Member read a series they are responsible for', async () => {
    const { prisma, findFirst } = readOnlyPrisma(teamSeries());
    const service = readService(prisma);

    const result = await service.getRecurrence(
      memberViewer,
      recurrencePublicId,
    );

    expect(readArguments(findFirst).where).toEqual({
      publicId: recurrencePublicId,
      AND: [
        {
          OR: [
            {
              scope: TaskScope.TEAM,
              team: { members: { some: { memberId: 'member-a1-db' } } },
              defaultResponsibleUserId: 'member-a1-db',
            },
            {
              scope: TaskScope.GLOBAL,
              defaultResponsibleUserId: 'member-a1-db',
            },
          ],
        },
      ],
    });
    expect(result.id).toBe(recurrencePublicId);
  });

  it('denies a Member who is no longer the default responsible', async () => {
    const { prisma, findFirst } = readOnlyPrisma(null);
    const service = readService(prisma);

    await expectRecurrenceNotFound(
      service.getRecurrence(memberViewer, recurrencePublicId),
    );

    expect(JSON.stringify(readArguments(findFirst).where)).toContain(
      '"defaultResponsibleUserId":"member-a1-db"',
    );
  });

  it('denies a Member who left the Team after being responsible', async () => {
    const { prisma, findFirst } = readOnlyPrisma(null);
    const service = readService(prisma);

    await expectRecurrenceNotFound(
      service.getRecurrence(memberViewer, recurrencePublicId),
    );

    expect(JSON.stringify(readArguments(findFirst).where)).toContain(
      '"members":{"some":{"memberId":"member-a1-db"}}',
    );
  });

  it('denies a Member of a foreign Team', async () => {
    const foreignMember: OperixViewer = {
      userId: 'member-b1-db',
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
      scope: { type: 'MEMBER', teamId: 'team-b-db' },
    };
    const { prisma } = readOnlyPrisma(null);
    const service = readService(prisma);

    await expectRecurrenceNotFound(
      service.getRecurrence(foreignMember, recurrencePublicId),
    );
  });

  it('lets the current default responsible read a global series', async () => {
    const { prisma, findFirst } = readOnlyPrisma(
      seriesResponse({ scope: TaskScope.GLOBAL, broadcastAll: true }),
    );
    const service = readService(prisma);

    const result = await service.getRecurrence(
      memberViewer,
      recurrencePublicId,
    );

    expect(result.scope).toBe(TaskScope.GLOBAL);
    expect(result.responsible.id).toBe('33333333-3333-4333-8333-333333333333');
    expect(JSON.stringify(readArguments(findFirst).where)).toContain(
      '"scope":"GLOBAL","defaultResponsibleUserId":"member-a1-db"',
    );
  });

  it('does not widen a broadcast global series to an unrelated Admin', async () => {
    const { prisma, findFirst } = readOnlyPrisma(null);
    const service = readService(prisma);

    await expectRecurrenceNotFound(
      service.getRecurrence(adminViewer, recurrencePublicId),
    );

    const serialized = JSON.stringify(readArguments(findFirst).where);
    expect(serialized).toContain('"defaultResponsibleUserId":"admin-a-db"');
    expect(serialized).not.toContain('broadcastAll');
  });

  it('returns every occurrence to a Super Admin without a task filter', async () => {
    const { prisma, findFirst } = readOnlyPrisma({
      tasks: [occurrenceTask()],
    });
    const service = readService(prisma);

    const result = await service.listOccurrences(viewer, recurrencePublicId);
    const tasksSelect = readArguments(findFirst).select.tasks as {
      where: Record<string, unknown>;
      orderBy: unknown;
    };

    expect(tasksSelect.where).toEqual({});
    expect(tasksSelect.orderBy).toEqual([{ dueAt: 'desc' }, { id: 'desc' }]);
    expect(result.map((task) => task.id)).toEqual([occurrencePublicId]);
  });

  it('filters occurrences through the task read scope for a Member', async () => {
    const { prisma, findFirst } = readOnlyPrisma({
      tasks: [occurrenceTask()],
    });
    const service = readService(prisma);

    const result = await service.listOccurrences(
      memberViewer,
      recurrencePublicId,
    );
    const tasksSelect = readArguments(findFirst).select.tasks as {
      where: Record<string, unknown>;
    };

    expect(tasksSelect.where).toEqual({
      AND: [
        {
          AND: [
            { status: { not: 'DRAFT' } },
            {
              assignments: {
                some: {
                  responsibleUserId: 'member-a1-db',
                  unassignedAt: null,
                },
              },
            },
          ],
        },
      ],
    });
    expect(result).toHaveLength(1);
  });

  it('filters occurrences through the task read scope for an Admin', async () => {
    const { prisma, findFirst } = readOnlyPrisma({ tasks: [] });
    const service = readService(prisma);

    await service.listOccurrences(adminViewer, recurrencePublicId);
    const tasksSelect = readArguments(findFirst).select.tasks as {
      where: Record<string, unknown>;
    };

    expect(tasksSelect.where).toEqual({
      AND: [
        {
          AND: [
            { status: { not: 'DRAFT' } },
            {
              OR: [
                { teamId: { in: ['team-a-db'] } },
                {
                  assignments: {
                    some: {
                      responsibleUserId: 'admin-a-db',
                      unassignedAt: null,
                    },
                  },
                },
                { reviewerUserId: 'admin-a-db', teamId: null },
              ],
            },
          ],
        },
      ],
    });
  });

  it('hides the occurrence list of a foreign series', async () => {
    const { prisma, findFirst } = readOnlyPrisma(null);
    const service = readService(prisma);

    await expectRecurrenceNotFound(
      service.listOccurrences(adminViewer, recurrencePublicId),
    );

    expect(findFirst).toHaveBeenCalledTimes(1);
  });
});

function teamGenerationRecurrence(
  responsible: {
    status?: UserStatus;
    role?: UserRole;
    teamMembershipTeamId?: string | null;
  } = {},
) {
  const base = generationRecurrence(null);

  return {
    ...base,
    scope: TaskScope.TEAM,
    teamId: 'team-a',
    team: { id: 'team-a' },
    defaultResponsibleUser: {
      ...base.defaultResponsibleUser,
      status: responsible.status ?? UserStatus.ACTIVE,
      role: responsible.role ?? UserRole.MEMBER,
      teamMembership:
        responsible.teamMembershipTeamId === null
          ? null
          : { teamId: responsible.teamMembershipTeamId ?? 'team-a' },
    },
  };
}

describe('TaskRecurrenceService Team responsibility eligibility', () => {
  function seriesExisting(teamId: string | null) {
    return {
      id: recurrenceId,
      createdById: 'owner-db',
      isActive: true,
      frequency: TaskRecurrenceFrequency.MONTHLY,
      anchorDueAt: new Date('2026-10-05T03:00:00.000Z'),
      anchorLocalDay: 5,
      anchorLocalWeekday: null,
      anchorLocalTime: '09:00:00',
      nextOccurrenceAt: dueAt,
      scope: teamId ? TaskScope.TEAM : TaskScope.GLOBAL,
      teamId,
    };
  }

  function responsibleWhere(tx: { user: { findFirst: unknown } }) {
    const calls = (tx.user.findFirst as { mock: { calls: unknown[][] } }).mock
      .calls;
    const argument = calls[0]?.[0] as { where?: Record<string, unknown> };
    return argument?.where ?? {};
  }

  it('rejects a foreign Team Member as the responsible of a Team series', async () => {
    const tx = {
      taskRecurrence: {
        findFirst: jestApi.fn().mockResolvedValue(seriesExisting('team-a')),
        update: jestApi.fn(),
      },
      user: { findFirst: jestApi.fn().mockResolvedValue(null) },
      activityLog: { create: jestApi.fn() },
    };
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      {} as never,
      configService(),
    );

    const error = await service
      .updateRecurrence(viewer, recurrencePublicId, {
        responsibleUserId: '44444444-4444-4444-8444-444444444444',
      })
      .then(
        () => null,
        (caught: unknown) => caught,
      );

    expect(error).toBeInstanceOf(AppException);
    const exception = error as AppException;
    expect(exception.getStatus()).toBe(409);
    expect(exception.getResponse()).toMatchObject({
      code: TASK_ERROR_CODE.RESPONSIBLE_USER_NOT_ELIGIBLE,
    });
    expect(responsibleWhere(tx)).toMatchObject({
      role: UserRole.MEMBER,
      teamMembership: { teamId: 'team-a' },
    });
    expect(tx.taskRecurrence.update).not.toHaveBeenCalled();
    expect(tx.activityLog.create).not.toHaveBeenCalled();
  });

  it('accepts a Member of the series Team as the responsible', async () => {
    const tx = {
      taskRecurrence: {
        findFirst: jestApi.fn().mockResolvedValue(seriesExisting('team-a')),
        update: jestApi.fn().mockResolvedValue(recurrenceResponse(null)),
      },
      user: { findFirst: jestApi.fn().mockResolvedValue({ id: 'member-db' }) },
      activityLog: { create: jestApi.fn().mockResolvedValue({ id: 'log' }) },
    };
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      {} as never,
      configService(),
    );

    await service.updateRecurrence(viewer, recurrencePublicId, {
      responsibleUserId: '44444444-4444-4444-8444-444444444444',
    });

    expect(responsibleWhere(tx)).toMatchObject({
      role: UserRole.MEMBER,
      teamMembership: { teamId: 'team-a' },
    });
    expect(tx.taskRecurrence.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          defaultResponsibleUserId: 'member-db',
        }) as object,
      }),
    );
  });

  it('keeps a Global series responsible open to any active user', async () => {
    const tx = {
      taskRecurrence: {
        findFirst: jestApi.fn().mockResolvedValue(seriesExisting(null)),
        update: jestApi.fn().mockResolvedValue(recurrenceResponse(null)),
      },
      user: { findFirst: jestApi.fn().mockResolvedValue({ id: 'admin-db' }) },
      activityLog: { create: jestApi.fn().mockResolvedValue({ id: 'log' }) },
    };
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      {} as never,
      configService(),
    );

    await service.updateRecurrence(viewer, recurrencePublicId, {
      responsibleUserId: '44444444-4444-4444-8444-444444444444',
    });

    const where = responsibleWhere(tx);
    expect(where).toEqual({
      publicId: '44444444-4444-4444-8444-444444444444',
      status: UserStatus.ACTIVE,
    });
    expect(where).not.toHaveProperty('role');
    expect(where).not.toHaveProperty('teamMembership');
  });

  it('blocks generation when the responsible left the Team', async () => {
    const recurrence = teamGenerationRecurrence({
      teamMembershipTeamId: null,
    });
    const tx = generationTransaction(recurrence);
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      {} as never,
      configService(),
    );

    await expect(service.reconcileRecurrence(recurrenceId, now)).resolves.toBe(
      'blocked',
    );

    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: TASK_ACTIVITY.TASK_RECURRENCE_BLOCKED,
        metadata: {
          reason: TaskRecurrenceBlockedReason.TEAM_NOT_AVAILABLE,
          detail: 'RESPONSIBLE_NOT_IN_TEAM',
        },
      }) as object,
    });
    expect(tx.taskRecurrence.update).toHaveBeenCalledWith({
      where: { id: recurrenceId },
      data: expect.objectContaining({
        lastBlockedReason: TaskRecurrenceBlockedReason.TEAM_NOT_AVAILABLE,
      }) as object,
    });
  });

  it('blocks generation when the responsible is not a Member', async () => {
    const recurrence = teamGenerationRecurrence({ role: UserRole.ADMIN });
    const tx = generationTransaction(recurrence);
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      {} as never,
      configService(),
    );

    await expect(service.reconcileRecurrence(recurrenceId, now)).resolves.toBe(
      'blocked',
    );

    expect(tx.task.create).not.toHaveBeenCalled();
  });

  it('generates the next occurrence after the responsible rejoins the Team', async () => {
    const recurrence = teamGenerationRecurrence();
    const tx = generationTransaction(recurrence);
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      {
        sendTaskAssignedEmail: jestApi.fn().mockResolvedValue(undefined),
      } as never,
      configService(),
    );

    await expect(service.reconcileRecurrence(recurrenceId, now)).resolves.toBe(
      'generated',
    );

    expect(tx.task.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scope: TaskScope.TEAM,
          teamId: 'team-a',
        }) as object,
      }),
    );
  });
});
describe('TaskRecurrenceService current Team Admin authority', () => {
  function teamSeries(teamAdminId: string) {
    return {
      id: recurrenceId,
      createdById: 'previous-admin-db',
      isActive: true,
      frequency: TaskRecurrenceFrequency.MONTHLY,
      anchorDueAt: new Date('2026-10-05T03:00:00.000Z'),
      anchorLocalDay: 5,
      anchorLocalWeekday: null,
      anchorLocalTime: '09:00:00',
      nextOccurrenceAt: dueAt,
      scope: TaskScope.TEAM,
      teamId: 'team-a-db',
      team: { adminId: teamAdminId },
    };
  }

  function updateHarness(existing: unknown) {
    const tx = {
      taskRecurrence: {
        findFirst: jestApi.fn().mockResolvedValue(existing),
        update: jestApi.fn().mockResolvedValue(recurrenceResponse(null)),
      },
      activityLog: { create: jestApi.fn().mockResolvedValue({}) },
    };
    return {
      tx,
      service: new TaskRecurrenceService(
        transactionPrisma(tx),
        {} as never,
        configService(),
      ),
    };
  }

  it('allows the current and a newly appointed Team Admin to update a Team series', async () => {
    const current = updateHarness(teamSeries('admin-a-db'));
    await expect(
      current.service.updateRecurrence(adminViewer, recurrencePublicId, {
        isActive: false,
      }),
    ).resolves.toBeDefined();
    expect(current.tx.taskRecurrence.update).toHaveBeenCalledTimes(1);

    const appointed = updateHarness(teamSeries('admin-b-db'));
    await expect(
      appointed.service.updateRecurrence(
        { ...adminViewer, userId: 'admin-b-db' },
        recurrencePublicId,
        { isActive: false },
      ),
    ).resolves.toBeDefined();
    expect(appointed.tx.taskRecurrence.update).toHaveBeenCalledTimes(1);
  });

  it('masks a series outside the viewer Team scope as not found', async () => {
    const { service, tx } = updateHarness(null);

    await expectRecurrenceNotFound(
      service.updateRecurrence(adminViewer, recurrencePublicId, {
        isActive: false,
      }),
    );
    expect(tx.taskRecurrence.update).not.toHaveBeenCalled();
    expect(tx.activityLog.create).not.toHaveBeenCalled();
  });

  it('returns 403 for a readable series the Admin does not administer', async () => {
    const { service, tx } = updateHarness({
      ...teamSeries('admin-a-db'),
      createdById: 'owner-db',
      scope: TaskScope.GLOBAL,
      teamId: null,
      team: null,
    });

    const error = await service
      .updateRecurrence(adminViewer, recurrencePublicId, { isActive: false })
      .then(
        () => null,
        (caught: unknown) => caught,
      );

    expect(error).toBeInstanceOf(AppException);
    const exception = error as AppException;
    expect(exception.getStatus()).toBe(403);
    expect(exception.getResponse()).toMatchObject({ code: 'FORBIDDEN' });
    expect(tx.taskRecurrence.update).not.toHaveBeenCalled();
    expect(tx.activityLog.create).not.toHaveBeenCalled();
  });

  it('keeps Super Admin authority over any series', async () => {
    const { service, tx } = updateHarness(teamSeries('admin-b-db'));

    await expect(
      service.updateRecurrence(viewer, recurrencePublicId, { isActive: false }),
    ).resolves.toBeDefined();
    expect(tx.taskRecurrence.update).toHaveBeenCalledTimes(1);
  });
});

describe('TaskRecurrenceService reminder generation', () => {
  it('creates no reminder for a new occurrence when the series reminder is disabled', async () => {
    const recurrence = {
      ...generationRecurrence(null),
      reminderLeadMinutes: null,
    };
    const tx = generationTransaction(recurrence);
    const service = new TaskRecurrenceService(
      transactionPrisma(tx),
      {
        sendTaskAssignedEmail: jestApi.fn().mockResolvedValue(undefined),
      } as never,
      configService(),
    );

    await expect(service.reconcileRecurrence(recurrenceId, now)).resolves.toBe(
      'generated',
    );

    const taskCreate = (
      tx.task.create as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls[0]?.[0] as { data: Record<string, unknown> };
    expect(taskCreate.data).not.toHaveProperty('reminder');
  });
});
