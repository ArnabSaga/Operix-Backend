import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { Prisma, PrismaClient } from '../../../../generated/prisma/client';
import {
  TaskBatchScope,
  TaskRecurrenceFrequency,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { PrismaService } from '../../../../src/database/prisma.service';
import { TaskBulkService } from '../../../../src/modules/task/task-bulk.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import type { MailService } from '../../../../src/shared/mail/mail.service';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

interface Fixture {
  prefix: string;
  chiefId: string;
  secondChiefId: string;
  adminAId: string;
  adminBId: string;
  memberAId: string;
  teamAId: string;
  teamAPublicId: string;
  teamBId: string;
  teamBPublicId: string;
  userIds: string[];
}

describe('Team Admin Everyone authority', () => {
  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;
  let service: TaskBulkService | undefined;

  beforeAll(async () => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
    await cleanup(prisma);
  }, 60_000);

  beforeEach(async () => {
    const client = requirePrisma();
    fixture = await createFixture(client);
    service = new TaskBulkService(
      client as unknown as PrismaService,
      {
        sendTaskAssignedEmail: () => Promise.resolve(),
      } as unknown as MailService,
      { get: () => 'Asia/Dhaka' } as never,
    );
  }, 60_000);

  afterEach(async () => {
    if (!prisma) return;
    await cleanup(prisma);
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
  }, 60_000);

  it('lets a Team Admin create Everyone for the Team they administer', async () => {
    const testFixture = requireFixture();
    const result = await requireService().createBulkTask(
      adminViewer(testFixture, testFixture.adminAId),
      {
        title: 'Team A daily checks',
        dueAt: future(),
        scope: TaskBatchScope.TEAM,
        teamId: testFixture.teamAPublicId,
      },
    );

    expect(result.recipients).toEqual({ total: 2, admins: 1, members: 1 });
    expect(result.createdTasks).toBe(2);

    const tasks = await requirePrisma().task.findMany({
      where: { createdById: testFixture.adminAId, batchId: { not: null } },
      select: {
        id: true,
        teamId: true,
        reviewerUserId: true,
        assignments: {
          where: { unassignedAt: null },
          select: { responsibleUserId: true },
        },
        statusHistory: { select: { toStatus: true } },
      },
    });
    expect(tasks).toHaveLength(2);
    for (const task of tasks) {
      expect(task.assignments).toHaveLength(1);
      expect(task.statusHistory).toHaveLength(2);
      expect(task.reviewerUserId).not.toBe(
        task.assignments[0]?.responsibleUserId,
      );
    }

    const adminChild = tasks.find(
      (task) => task.assignments[0]?.responsibleUserId === testFixture.adminAId,
    );
    const memberChild = tasks.find(
      (task) =>
        task.assignments[0]?.responsibleUserId === testFixture.memberAId,
    );
    // The creator's own Task is reviewed by the independent Super Admin.
    expect(adminChild?.reviewerUserId).toBe(testFixture.chiefId);
    // The Member keeps the current Team Admin reviewer.
    expect(memberChild?.reviewerUserId).toBe(testFixture.adminAId);
    expect(memberChild?.teamId).toBe(testFixture.teamAId);
  }, 60_000);

  it('masks a foreign Team for create and preview and writes nothing', async () => {
    const testFixture = requireFixture();
    const admin = adminViewer(testFixture, testFixture.adminAId);

    await expect(
      requireService().createBulkTask(admin, {
        title: 'Foreign Team batch',
        dueAt: future(),
        scope: TaskBatchScope.TEAM,
        teamId: testFixture.teamBPublicId,
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'TASK_NOT_ASSIGNABLE',
        details: { reason: 'TEAM_UNAVAILABLE' },
      },
    });

    const preview = await requireService().previewBulkRecipients(
      admin,
      TaskBatchScope.TEAM,
      testFixture.teamBPublicId,
    );
    expect(preview.team).toBeNull();
    expect(preview.eligibility.status).toBe('BLOCKED');
    expect(preview.eligibility.reason).toBe('TEAM_UNAVAILABLE');
    expect(preview.eligibility.counts.eligible).toBe(0);
    expect(preview.reviewers).toEqual([]);

    expect(
      await requirePrisma().taskBatch.count({
        where: { createdById: testFixture.adminAId },
      }),
    ).toBe(0);
  }, 60_000);

  it('forbids Admin Global and Admin recurring batches', async () => {
    const testFixture = requireFixture();
    const admin = adminViewer(testFixture, testFixture.adminAId);

    await expect(
      requireService().createBulkTask(admin, {
        title: 'Admin Global batch',
        dueAt: future(),
        scope: TaskBatchScope.GLOBAL,
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      requireService().createBulkTask(admin, {
        title: 'Admin recurring batch',
        dueAt: future(),
        scope: TaskBatchScope.TEAM,
        teamId: testFixture.teamAPublicId,
        recurrence: { frequency: TaskRecurrenceFrequency.WEEKLY },
      }),
    ).rejects.toMatchObject({ status: 403 });

    expect(
      await requirePrisma().taskBatchRecurrence.count({
        where: { createdById: testFixture.adminAId },
      }),
    ).toBe(0);
  }, 60_000);

  it('follows the current Team Admin after a transfer', async () => {
    const testFixture = requireFixture();

    await requirePrisma().team.update({
      where: { id: testFixture.teamAId },
      data: { adminId: testFixture.adminBId },
    });

    await expect(
      requireService().createBulkTask(
        adminViewer(testFixture, testFixture.adminAId),
        {
          title: 'Transferred Team batch',
          dueAt: future(),
          scope: TaskBatchScope.TEAM,
          teamId: testFixture.teamAPublicId,
        },
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { details: { reason: 'TEAM_UNAVAILABLE' } },
    });

    await expect(
      requireService().createBulkTask(
        adminViewer(testFixture, testFixture.adminBId),
        {
          title: 'New Team Admin batch',
          dueAt: future(),
          scope: TaskBatchScope.TEAM,
          teamId: testFixture.teamAPublicId,
        },
      ),
    ).resolves.toMatchObject({ createdTasks: 2 });

    const memberChild = await requirePrisma().task.findFirstOrThrow({
      where: {
        createdById: testFixture.adminBId,
        assignments: {
          some: {
            responsibleUserId: testFixture.memberAId,
            unassignedAt: null,
          },
        },
      },
      select: { reviewerUserId: true },
    });
    expect(memberChild.reviewerUserId).toBe(testFixture.adminBId);
  }, 60_000);

  it('serializes a concurrent Team transfer against creation', async () => {
    const testFixture = requireFixture();
    const client = requirePrisma();

    let releaseTransfer: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseTransfer = resolve;
    });
    let signalLocked: () => void = () => undefined;
    const locked = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });

    const transfer = client.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "team" WHERE id = ${testFixture.teamAId} FOR UPDATE`;
        signalLocked();
        await gate;
        await tx.team.update({
          where: { id: testFixture.teamAId },
          data: { adminId: testFixture.adminBId },
        });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 20_000,
        timeout: 20_000,
      },
    );

    await locked;

    let outcome:
      | { created: true }
      | { created: false; status: number; reason: string | null } = {
      created: false,
      status: 0,
      reason: null,
    };
    const createPromise = requireService()
      .createBulkTask(adminViewer(testFixture, testFixture.adminAId), {
        title: 'Concurrent transfer batch',
        dueAt: future(),
        scope: TaskBatchScope.TEAM,
        teamId: testFixture.teamAPublicId,
      })
      .then(
        () => {
          outcome = { created: true };
        },
        (error: unknown) => {
          const exception = error as {
            getStatus?: () => number;
            getResponse?: () => { details?: { reason?: string } };
          };
          outcome = {
            created: false,
            status: exception.getStatus?.() ?? 0,
            reason:
              (exception.getResponse
                ? exception.getResponse().details?.reason
                : null) ?? null,
          };
        },
      );

    await new Promise((resolve) => setTimeout(resolve, 150));
    releaseTransfer();
    await transfer;
    await createPromise;

    expect(outcome).toEqual({
      created: false,
      status: 409,
      reason: 'TEAM_UNAVAILABLE',
    });
    expect(
      await client.taskBatch.count({
        where: { createdById: testFixture.adminAId },
      }),
    ).toBe(0);
  }, 120_000);

  it('blocks the batch when no independent Super Admin is available', async () => {
    const testFixture = requireFixture();
    await requirePrisma().user.updateMany({
      where: { id: { in: [testFixture.chiefId, testFixture.secondChiefId] } },
      data: { status: UserStatus.INACTIVE },
    });

    let status = 0;
    let reason: string | undefined;
    try {
      await requireService().createBulkTask(
        adminViewer(testFixture, testFixture.adminAId),
        {
          title: 'No reviewer batch',
          dueAt: future(),
          scope: TaskBatchScope.TEAM,
          teamId: testFixture.teamAPublicId,
        },
      );
    } catch (error) {
      const exception = error as {
        getStatus: () => number;
        getResponse: () => { details?: { reason?: string } };
      };
      status = exception.getStatus();
      reason = exception.getResponse().details?.reason;
    }

    expect(status).toBe(409);
    expect(reason).toBe('INDEPENDENT_REVIEWER_UNAVAILABLE');
    expect(
      await requirePrisma().taskBatch.count({
        where: { createdById: testFixture.adminAId },
      }),
    ).toBe(0);
  }, 60_000);

  it('rejects creation when the Team Admin was deactivated', async () => {
    const testFixture = requireFixture();
    await requirePrisma().user.update({
      where: { id: testFixture.adminAId },
      data: { status: UserStatus.INACTIVE },
    });

    await expect(
      requireService().createBulkTask(
        adminViewer(testFixture, testFixture.adminAId),
        {
          title: 'Inactive creator batch',
          dueAt: future(),
          scope: TaskBatchScope.TEAM,
          teamId: testFixture.teamAPublicId,
        },
      ),
    ).rejects.toMatchObject({ status: 403 });
  }, 60_000);

  function requireFixture(): Fixture {
    if (!fixture) throw new Error('Fixture was not initialized');
    return fixture;
  }

  function requireService(): TaskBulkService {
    if (!service) throw new Error('Service was not initialized');
    return service;
  }

  function requirePrisma(): PrismaClient {
    if (!prisma) throw new Error('Prisma was not initialized');
    return prisma;
  }
});

function future(): Date {
  return new Date(Date.now() + 3 * 86_400_000);
}

function adminViewer(testFixture: Fixture, userId: string): OperixViewer {
  return {
    userId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'ADMIN', teamIds: [testFixture.teamAId] },
  };
}

async function createFixture(client: PrismaClient): Promise<Fixture> {
  const prefix = `bulk-team-authority-${randomUUID()}`;
  const chiefId = `${prefix}-chief`;
  const secondChiefId = `${prefix}-super-2`;
  const adminAId = `${prefix}-admin-a`;
  const adminBId = `${prefix}-admin-b`;
  const memberAId = `${prefix}-member-a`;
  const memberBId = `${prefix}-member-b`;
  const userIds = [
    chiefId,
    secondChiefId,
    adminAId,
    adminBId,
    memberAId,
    memberBId,
  ];

  await client.user.create({
    data: {
      id: chiefId,
      name: chiefId,
      email: `${chiefId}@operix.test`,
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      createdAt: new Date('2020-01-01T00:00:00.000Z'),
    },
  });
  await client.user.createMany({
    data: [
      {
        id: secondChiefId,
        name: secondChiefId,
        email: `${secondChiefId}@operix.test`,
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
        createdAt: new Date('2021-01-01T00:00:00.000Z'),
      },
      {
        id: adminAId,
        name: adminAId,
        email: `${adminAId}@operix.test`,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        id: adminBId,
        name: adminBId,
        email: `${adminBId}@operix.test`,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        id: memberAId,
        name: memberAId,
        email: `${memberAId}@operix.test`,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
      {
        id: memberBId,
        name: memberBId,
        email: `${memberBId}@operix.test`,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
    ],
  });

  const teamA = await client.team.create({
    data: {
      name: `Authority Team A ${prefix}`,
      adminId: adminAId,
      members: { create: [{ memberId: memberAId }] },
    },
    select: { id: true, publicId: true },
  });
  const teamB = await client.team.create({
    data: {
      name: `Authority Team B ${prefix}`,
      adminId: adminBId,
      members: { create: [{ memberId: memberBId }] },
    },
    select: { id: true, publicId: true },
  });

  return {
    prefix,
    chiefId,
    secondChiefId,
    adminAId,
    adminBId,
    memberAId,
    teamAId: teamA.id,
    teamAPublicId: teamA.publicId,
    teamBId: teamB.id,
    teamBPublicId: teamB.publicId,
    userIds,
  };
}

async function cleanup(client: PrismaClient): Promise<void> {
  const users = await client.user.findMany({
    where: { id: { startsWith: 'bulk-team-authority-' } },
    select: { id: true },
  });
  const userIds = users.map(({ id }) => id);
  if (userIds.length === 0) return;

  const teams = await client.team.findMany({
    where: { adminId: { in: userIds } },
    select: { id: true },
  });
  const teamIds = teams.map(({ id }) => id);
  const tasks = await client.task.findMany({
    where: { createdById: { in: userIds } },
    select: { id: true },
  });
  const taskIds = tasks.map(({ id }) => id);
  const recurrences = await client.taskBatchRecurrence.findMany({
    where: { createdById: { in: userIds } },
    select: { id: true },
  });
  const recurrenceIds = recurrences.map(({ id }) => id);

  await client.notification.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { receiverId: { in: userIds } }],
    },
  });
  await client.activityLog.deleteMany({
    where: {
      OR: [
        { actorId: { in: userIds } },
        { entityId: { in: [...taskIds, ...recurrenceIds] } },
      ],
    },
  });
  await client.task.deleteMany({ where: { id: { in: taskIds } } });
  await client.taskBatch.deleteMany({
    where: { createdById: { in: userIds } },
  });
  await client.taskBatchRecurrence.deleteMany({
    where: { id: { in: recurrenceIds } },
  });
  await client.teamMember.deleteMany({ where: { teamId: { in: teamIds } } });
  await client.team.deleteMany({ where: { id: { in: teamIds } } });
  await client.user.deleteMany({ where: { id: { in: userIds } } });
}
