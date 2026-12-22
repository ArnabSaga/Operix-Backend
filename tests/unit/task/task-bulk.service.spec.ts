import { HttpStatus } from '@nestjs/common';
import type { PrismaService } from '../../../src/database/prisma.service';
import { TaskBulkService } from '../../../src/modules/task/task-bulk.service';
import { TASK_ERROR_CODE } from '../../../src/modules/task/task.constant';
import type { MailService } from '../../../src/shared/mail/mail.service';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import {
  TaskBatchRecipientMode,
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

const superAdminViewer: OperixViewer = {
  userId: 'chief-db',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'GLOBAL' },
};

const adminViewer: OperixViewer = {
  userId: 'admin-db',
  role: UserRole.ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'ADMIN', teamIds: ['team-db'] },
};

interface TeamAdminFixture {
  id: string;
  role: UserRole;
  status: UserStatus;
}

interface UserFixture {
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

interface HarnessOptions {
  actor?: UserFixture | null;
  independentSuperAdmin?: UserFixture | null;
  team?: ReturnType<typeof teamFixture> | null;
  /** When true, reviewer lock revalidation reports the given inactive users. */
  inactiveLockUsers?: string[];
}

function createHarness(
  recipients: ReturnType<typeof recipient>[],
  options: HarnessOptions = {},
) {
  let taskNumber = 0;
  const actor =
    options.actor === undefined
      ? {
          id: 'chief-db',
          role: UserRole.SUPER_ADMIN,
          status: UserStatus.ACTIVE,
        }
      : options.actor;
  const independentSuperAdmin =
    options.independentSuperAdmin === undefined
      ? {
          id: 'chief-2-db',
          role: UserRole.SUPER_ADMIN,
          status: UserStatus.ACTIVE,
        }
      : options.independentSuperAdmin;
  const batchTeam = options.team === undefined ? teamFixture() : options.team;
  const inactiveLockUsers = new Set(options.inactiveLockUsers ?? []);

  const userPool = new Map<string, UserFixture>();
  const addUser = (user: UserFixture | null | undefined) => {
    if (user) userPool.set(user.id, user);
  };
  addUser(actor);
  addUser(independentSuperAdmin);
  for (const entry of recipients) {
    addUser({ id: entry.id, role: entry.role, status: UserStatus.ACTIVE });
    if (entry.teamMembership) {
      addUser(entry.teamMembership.team.admin);
    }
  }

  const sendTaskAssignedEmail = jestApi.fn().mockResolvedValue(undefined);
  const tx = {
    $queryRaw: jestApi.fn().mockResolvedValue([]),
    team: {
      findFirst: jestApi.fn(
        (input: { where?: { publicId?: string; adminId?: string } }) => {
          if (batchTeam === null) return Promise.resolve(null);
          if (
            input.where?.adminId !== undefined &&
            batchTeam.admin.id !== input.where.adminId
          ) {
            return Promise.resolve(null);
          }
          return Promise.resolve(batchTeam);
        },
      ),
      findUnique: jestApi.fn().mockResolvedValue(batchTeam),
    },
    user: {
      findFirst: jestApi.fn(
        (input: {
          where?: { id?: string | { not?: string }; role?: UserRole };
        }) => {
          if (typeof input.where?.id === 'string') {
            return Promise.resolve(actor?.id === input.where.id ? actor : null);
          }
          if (input.where?.role === UserRole.SUPER_ADMIN) {
            return Promise.resolve(independentSuperAdmin);
          }
          return Promise.resolve(null);
        },
      ),
      findMany: jestApi.fn((input: { where?: { id?: { in?: string[] } } }) => {
        const ids = input.where?.id?.in;
        if (ids) {
          return Promise.resolve(
            ids
              .map((id) => userPool.get(id))
              .filter((user): user is UserFixture => user !== undefined)
              .map((user) =>
                inactiveLockUsers.has(user.id)
                  ? { ...user, status: UserStatus.INACTIVE }
                  : user,
              ),
          );
        }
        return Promise.resolve(recipients);
      }),
    },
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
      service.createBulkTask(superAdminViewer, {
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

  it('includes Teamless Global Members with the creating Super Admin reviewer', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.MEMBER, 'teamless-member-db', null),
    ]);

    await expect(
      service.createBulkTask(superAdminViewer, {
        title: 'Organization policy acknowledgement',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      }),
    ).resolves.toMatchObject({ createdTasks: 1, recipients: { members: 1 } });

    expect(tx.task.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reviewerUserId: 'chief-db',
          teamId: null,
        }) as object,
      }),
    );
  });

  it('assigns the responsible Admin an independent Super Admin reviewer', async () => {
    const team = teamFixture();
    const { service, tx } = createHarness(
      [
        recipient(UserRole.ADMIN, 'admin-db'),
        recipient(UserRole.MEMBER, 'member-db', team),
      ],
      {
        actor: {
          id: 'admin-db',
          role: UserRole.ADMIN,
          status: UserStatus.ACTIVE,
        },
        team,
      },
    );

    await service.createBulkTask(adminViewer, {
      title: 'Team operations check',
      dueAt,
      scope: TaskBatchScope.TEAM,
      teamId: 'team-public',
    });

    expect(tx.task.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          reviewerUserId: 'chief-2-db',
          teamId: null,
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
  });

  it('blocks an Admin batch when no independent Super Admin exists', async () => {
    const team = teamFixture();
    const { service, tx } = createHarness(
      [
        recipient(UserRole.ADMIN, 'admin-db'),
        recipient(UserRole.MEMBER, 'member-db', team),
      ],
      {
        actor: {
          id: 'admin-db',
          role: UserRole.ADMIN,
          status: UserStatus.ACTIVE,
        },
        team,
        independentSuperAdmin: null,
      },
    );

    await expect(
      service.createBulkTask(adminViewer, {
        title: 'Team operations check',
        dueAt,
        scope: TaskBatchScope.TEAM,
        teamId: 'team-public',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: {
        code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        message:
          'Every recipient needs an independent reviewer, but no other active Super Admin is available.',
        details: {
          reason: 'INDEPENDENT_REVIEWER_UNAVAILABLE',
          blocked: [
            {
              id: 'admin-db-public',
              reason: 'NO_INDEPENDENT_REVIEWER',
              teamId: null,
            },
          ],
        },
      },
    });
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
  });

  it('reports NO_ACTIVE_RECIPIENTS without writing anything', async () => {
    const { service, tx } = createHarness([]);

    await expect(
      service.createBulkTask(superAdminViewer, {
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
          counts: {
            admins: 0,
            members: 0,
            teamlessMembers: 0,
            eligible: 0,
            blocked: 0,
          },
          blocked: [],
          blockedTruncated: false,
        },
      },
    });

    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.taskBatchRecurrence.create).not.toHaveBeenCalled();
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
      service.createBulkTask(superAdminViewer, {
        title: 'Complete annual compliance review',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      }),
    ).rejects.toMatchObject({
      response: {
        details: {
          reason: 'MEMBER_WITHOUT_ACTIVE_REVIEWER',
          counts: expect.objectContaining({
            members: 1,
            teamlessMembers: 0,
            blocked: 1,
          }) as object,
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
      service.createBulkTask(superAdminViewer, {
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
      recipient(
        UserRole.MEMBER,
        'invalid-member-db',
        teamFixture({
          id: 'inactive-admin-db',
          role: UserRole.ADMIN,
          status: UserStatus.INACTIVE,
        }),
      ),
    ]);

    await expect(
      service.createBulkTask(superAdminViewer, {
        title: 'Mixed recipient batch',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: {
        code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        details: {
          counts: {
            admins: 1,
            members: 2,
            teamlessMembers: 0,
            eligible: 2,
            blocked: 1,
          },
          blocked: [
            {
              id: 'invalid-member-db-public',
              reason: 'TEAM_ADMIN_INACTIVE',
              teamId: 'team-public',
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
      recipient(
        UserRole.MEMBER,
        `blocked-${index}`,
        teamFixture({
          id: `inactive-admin-${index}`,
          role: UserRole.ADMIN,
          status: UserStatus.INACTIVE,
        }),
      ),
    );
    const { service, tx } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
      ...blockedMembers,
    ]);

    let details:
      | { counts: unknown; blocked: unknown[]; blockedTruncated: boolean }
      | undefined;
    try {
      await service.createBulkTask(superAdminViewer, {
        title: 'Complete annual compliance review',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      });
    } catch (error) {
      details = (error as { response: { details: typeof details } }).response
        .details;
    }

    expect(details).toMatchObject({
      counts: {
        admins: 1,
        members: 12,
        teamlessMembers: 0,
        eligible: 1,
        blocked: 12,
      },
      blockedTruncated: true,
    });
    expect(details?.blocked).toHaveLength(10);
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
  });

  it('rejects a Team whose Admin is inactive before writing', async () => {
    const inactiveTeam = teamFixture({
      id: 'inactive-admin-db',
      role: UserRole.ADMIN,
      status: UserStatus.INACTIVE,
    });
    const { service, tx } = createHarness(
      [recipient(UserRole.ADMIN, 'inactive-admin-db')],
      { team: inactiveTeam },
    );

    await expect(
      service.createBulkTask(superAdminViewer, {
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
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
  });

  it('masks a Team the Admin does not administer as TEAM_UNAVAILABLE', async () => {
    const foreignTeam = teamFixture({
      id: 'other-admin-db',
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
    });
    const { service, tx } = createHarness([], {
      actor: {
        id: 'admin-db',
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
      team: foreignTeam,
    });

    await expect(
      service.createBulkTask(adminViewer, {
        title: 'Team operations check',
        dueAt,
        scope: TaskBatchScope.TEAM,
        teamId: 'team-public',
      }),
    ).rejects.toMatchObject({
      response: {
        code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        message: 'The selected Team is unavailable.',
        details: { reason: 'TEAM_UNAVAILABLE', teamId: 'team-public' },
      },
    });
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.user.findMany).not.toHaveBeenCalled();
  });

  it('rejects a Team that does not exist with TEAM_UNAVAILABLE', async () => {
    const { service, tx } = createHarness([], { team: null });

    await expect(
      service.createBulkTask(superAdminViewer, {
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

  it('forbids an Admin Global batch and an Admin recurring batch', async () => {
    const { service, tx } = createHarness([]);

    await expect(
      service.createBulkTask(adminViewer, {
        title: 'Global Admin batch',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      response: { code: 'FORBIDDEN' },
    });

    await expect(
      service.createBulkTask(adminViewer, {
        title: 'Recurring Admin batch',
        dueAt,
        scope: TaskBatchScope.TEAM,
        teamId: 'team-public',
        recurrence: { frequency: TaskRecurrenceFrequency.WEEKLY },
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      response: { code: 'FORBIDDEN' },
    });
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
  });

  it('refuses to write when a selected reviewer is deactivated during creation', async () => {
    const team = teamFixture();
    const { service, tx } = createHarness(
      [
        recipient(UserRole.ADMIN, 'admin-db'),
        recipient(UserRole.MEMBER, 'member-db', team),
      ],
      {
        actor: {
          id: 'admin-db',
          role: UserRole.ADMIN,
          status: UserStatus.ACTIVE,
        },
        team,
        inactiveLockUsers: ['chief-2-db'],
      },
    );

    await expect(
      service.createBulkTask(adminViewer, {
        title: 'Team operations check',
        dueAt,
        scope: TaskBatchScope.TEAM,
        teamId: 'team-public',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: {
        code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        message: 'Every recipient needs an active independent reviewer.',
        details: {
          reason: 'INDEPENDENT_REVIEWER_UNAVAILABLE',
          blocked: [
            {
              id: 'admin-db-public',
              reason: 'NO_INDEPENDENT_REVIEWER',
              teamId: null,
            },
          ],
        },
      },
    });
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
  });

  it('keeps the missing category failure unchanged', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
    ]);
    tx.taskCategory.findUnique.mockResolvedValue(null);

    await expect(
      service.createBulkTask(superAdminViewer, {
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
      recipient(
        UserRole.MEMBER,
        'member-db',
        teamFixture({
          id: 'inactive-admin-db',
          role: UserRole.ADMIN,
          status: UserStatus.INACTIVE,
        }),
      ),
    ]);

    await rejectionOf(
      service.createBulkTask(superAdminViewer, {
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

    await service.createBulkTask(superAdminViewer, {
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

    await service.createBulkTask(superAdminViewer, {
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

    expect(tx.task.create).toHaveBeenCalledTimes(2);
    expect(tx.taskBatchRecurrence.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          nextOccurrenceAt: new Date('2099-01-15T09:00:00.000Z'),
        }) as object,
      }),
    );
  });

  it('gives a Teamless Member the creator reviewer on a recurring occurrence', async () => {
    const { service, tx } = createHarness([
      recipient(UserRole.MEMBER, 'teamless-member-db', null),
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

    expect(tx.task.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reviewerUserId: 'chief-db',
          teamId: null,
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
      recipient(
        UserRole.MEMBER,
        'member-db',
        teamFixture({
          id: 'inactive-admin-db',
          role: UserRole.ADMIN,
          status: UserStatus.INACTIVE,
        }),
      ),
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

describe('TaskBulkService recipient modes and idempotency', () => {
  it('rejects selected targeting without recipients and rejects selection ids for other modes', async () => {
    const { service, transactionMock } = createHarness([]);

    await expect(
      service.createBulkTask(superAdminViewer, {
        title: 'Selected batch',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
        recipientMode: TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      response: { code: 'VALIDATION_ERROR' },
    });

    await expect(
      service.createBulkTask(superAdminViewer, {
        title: 'Everyone with selection',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
        recipientMode: TaskBatchRecipientMode.EVERYONE,
        recipientUserIds: ['11111111-1111-4111-8111-111111111111'],
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      response: { code: 'VALIDATION_ERROR' },
    });

    await expect(
      service.createBulkTask(superAdminViewer, {
        title: 'Invalid id selection',
        dueAt,
        scope: TaskBatchScope.GLOBAL,
        recipientMode: TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
        recipientUserIds: ['not-a-uuid'],
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      response: { code: 'VALIDATION_ERROR' },
    });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('persists selected recipient mode and selected users on the recurring series', async () => {
    const selectedRecipient = {
      ...recipient(UserRole.MEMBER, 'member-db'),
      publicId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    };
    const { service, tx } = createHarness([selectedRecipient]);

    await service.createBulkTask(superAdminViewer, {
      title: 'Weekly selected batch',
      dueAt,
      scope: TaskBatchScope.GLOBAL,
      recipientMode: TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
      recipientUserIds: [selectedRecipient.publicId],
      recurrence: { frequency: TaskRecurrenceFrequency.WEEKLY },
    });

    expect(tx.taskBatchRecurrence.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          recipientMode: TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
          selectedRecipients: {
            create: [{ userId: 'member-db' }],
          },
        }) as Record<string, unknown>,
      }),
    );
    expect(tx.taskBatch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          recipientMode: TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
        }) as Record<string, unknown>,
      }),
    );
  });

  it('replays an existing idempotent batch without creating tasks or sending mail', async () => {
    const { service, tx, sendTaskAssignedEmail } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
    ]);
    tx.taskBatch.findUnique.mockResolvedValue({
      publicId: 'existing-batch-public',
      tasks: [
        {
          assignments: [{ responsibleUser: { role: UserRole.ADMIN } }],
        },
        {
          assignments: [{ responsibleUser: { role: UserRole.MEMBER } }],
        },
      ],
    });

    const result = await service.createBulkTask(superAdminViewer, {
      title: 'Retried batch',
      dueAt,
      scope: TaskBatchScope.GLOBAL,
      idempotencyKey: 'retry-key-123456',
    });

    expect(result).toEqual({
      batchId: 'existing-batch-public',
      recipients: { total: 2, admins: 1, members: 1 },
      createdTasks: 2,
    });
    expect(tx.taskBatch.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          createdById_idempotencyKey: {
            createdById: 'chief-db',
            idempotencyKey: 'retry-key-123456',
          },
        },
      }),
    );
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(sendTaskAssignedEmail).not.toHaveBeenCalled();
  });
});

describe('TaskBulkService.previewBulkRecipients', () => {
  it('answers a blocked Global preview without touching the database transaction', async () => {
    const { service, tx, transactionMock } = createHarness([]);

    await expect(
      service.previewBulkRecipients(superAdminViewer, TaskBatchScope.GLOBAL),
    ).resolves.toEqual({
      scope: TaskBatchScope.GLOBAL,
      recipientMode: TaskBatchRecipientMode.EVERYONE,
      team: null,
      eligibility: {
        status: 'BLOCKED',
        reason: 'NO_ACTIVE_RECIPIENTS',
        counts: {
          admins: 0,
          members: 0,
          teamlessMembers: 0,
          eligible: 0,
          blocked: 0,
        },
        blocked: [],
        blockedTruncated: false,
      },
      recipients: [],
      recipientsTruncated: false,
      reviewers: [],
      reviewersTruncated: false,
    });

    expect(transactionMock).not.toHaveBeenCalled();
    expect(tx.taskBatch.create).not.toHaveBeenCalled();
    expect(tx.task.create).not.toHaveBeenCalled();
    expect(tx.taskBatchRecurrence.create).not.toHaveBeenCalled();
    expect(tx.notification.create).not.toHaveBeenCalled();
  });

  it('returns counts and reviewer identities for a valid Global preview', async () => {
    const { service, transactionMock } = createHarness([
      recipient(UserRole.ADMIN, 'admin-db'),
      recipient(UserRole.MEMBER, 'member-db'),
      recipient(UserRole.MEMBER, 'teamless-member-db', null),
    ]);

    await expect(
      service.previewBulkRecipients(superAdminViewer, TaskBatchScope.GLOBAL),
    ).resolves.toEqual({
      scope: TaskBatchScope.GLOBAL,
      recipientMode: TaskBatchRecipientMode.EVERYONE,
      team: null,
      eligibility: {
        status: 'ELIGIBLE',
        reason: null,
        counts: {
          admins: 1,
          members: 2,
          teamlessMembers: 1,
          eligible: 3,
          blocked: 0,
        },
        blocked: [],
        blockedTruncated: false,
      },
      recipients: [
        {
          id: 'admin-db-public',
          name: 'admin-db',
          role: UserRole.ADMIN,
          team: null,
          designation: null,
        },
        {
          id: 'member-db-public',
          name: 'member-db',
          role: UserRole.MEMBER,
          team: { id: 'team-public', name: 'Team DB' },
          designation: null,
        },
        {
          id: 'teamless-member-db-public',
          name: 'teamless-member-db',
          role: UserRole.MEMBER,
          team: null,
          designation: null,
        },
      ],
      recipientsTruncated: false,
      reviewers: [
        { id: 'chief-db', role: UserRole.SUPER_ADMIN, recipientCount: 2 },
        { id: 'admin-db', role: UserRole.ADMIN, recipientCount: 1 },
      ],
      reviewersTruncated: false,
    });
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('reports a Team without an active Admin without throwing', async () => {
    const { service, tx } = createHarness([], {
      team: teamFixture({
        id: 'inactive-admin-db',
        role: UserRole.ADMIN,
        status: UserStatus.INACTIVE,
      }),
    });

    await expect(
      service.previewBulkRecipients(
        superAdminViewer,
        TaskBatchScope.TEAM,
        'team-public',
      ),
    ).resolves.toMatchObject({
      scope: TaskBatchScope.TEAM,
      team: { id: 'team-public', name: 'Team DB' },
      eligibility: {
        status: 'BLOCKED',
        reason: 'TEAM_WITHOUT_ACTIVE_ADMIN',
        counts: expect.objectContaining({ teamlessMembers: 0 }) as object,
      },
      reviewers: [],
    });
    expect(tx.user.findMany).not.toHaveBeenCalled();
  });

  it('reports an unavailable Team without throwing', async () => {
    const { service } = createHarness([], { team: null });

    await expect(
      service.previewBulkRecipients(
        superAdminViewer,
        TaskBatchScope.TEAM,
        'team-missing',
      ),
    ).resolves.toEqual({
      scope: TaskBatchScope.TEAM,
      recipientMode: TaskBatchRecipientMode.EVERYONE,
      team: null,
      eligibility: {
        status: 'BLOCKED',
        reason: 'TEAM_UNAVAILABLE',
        counts: {
          admins: 0,
          members: 0,
          teamlessMembers: 0,
          eligible: 0,
          blocked: 0,
        },
        blocked: [],
        blockedTruncated: false,
      },
      recipients: [],
      recipientsTruncated: false,
      reviewers: [],
      reviewersTruncated: false,
    });
  });

  it('masks a foreign Team from an Admin preview without any identities', async () => {
    const { service, tx } = createHarness(
      [recipient(UserRole.ADMIN, 'admin-db')],
      {
        actor: {
          id: 'admin-db',
          role: UserRole.ADMIN,
          status: UserStatus.ACTIVE,
        },
        team: teamFixture({
          id: 'other-admin-db',
          role: UserRole.ADMIN,
          status: UserStatus.ACTIVE,
        }),
      },
    );

    await expect(
      service.previewBulkRecipients(
        adminViewer,
        TaskBatchScope.TEAM,
        'team-public',
      ),
    ).resolves.toMatchObject({
      scope: TaskBatchScope.TEAM,
      team: null,
      eligibility: {
        status: 'BLOCKED',
        reason: 'TEAM_UNAVAILABLE',
        counts: { eligible: 0, blocked: 0 },
      },
      reviewers: [],
    });
    expect(tx.user.findMany).not.toHaveBeenCalled();
  });

  it('counts the Team Admin, Members and reviewers for a valid Team preview', async () => {
    const team = teamFixture();
    const { service } = createHarness(
      [
        recipient(UserRole.ADMIN, 'admin-db'),
        recipient(UserRole.MEMBER, 'member-db', team),
      ],
      {
        actor: {
          id: 'admin-db',
          role: UserRole.ADMIN,
          status: UserStatus.ACTIVE,
        },
        team,
      },
    );

    await expect(
      service.previewBulkRecipients(
        adminViewer,
        TaskBatchScope.TEAM,
        'team-public',
      ),
    ).resolves.toMatchObject({
      scope: TaskBatchScope.TEAM,
      team: { id: 'team-public', name: 'Team DB' },
      eligibility: {
        status: 'ELIGIBLE',
        counts: {
          admins: 1,
          members: 1,
          teamlessMembers: 0,
          eligible: 2,
          blocked: 0,
        },
      },
      reviewers: [
        { id: 'chief-2-db', role: UserRole.SUPER_ADMIN, recipientCount: 1 },
        { id: 'admin-db', role: UserRole.ADMIN, recipientCount: 1 },
      ],
    });
  });

  it('forbids an Admin Global preview', async () => {
    const { service } = createHarness([]);

    await expect(
      service.previewBulkRecipients(adminViewer, TaskBatchScope.GLOBAL),
    ).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      response: { code: 'FORBIDDEN' },
    });
  });

  it('rejects an inconsistent scope and Team pairing', async () => {
    const { service } = createHarness([]);

    await expect(
      service.previewBulkRecipients(
        superAdminViewer,
        TaskBatchScope.GLOBAL,
        'team-public',
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
      response: { code: 'VALIDATION_ERROR' },
    });
    await expect(
      service.previewBulkRecipients(superAdminViewer, TaskBatchScope.TEAM),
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
    createdById: superAdminViewer.userId,
    scope: TaskBatchScope.GLOBAL,
    recipientMode: TaskBatchRecipientMode.EVERYONE,
    teamId: null,
    selectedRecipients: [],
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
