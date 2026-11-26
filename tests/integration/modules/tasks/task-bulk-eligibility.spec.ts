import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { PrismaClient } from '../../../../generated/prisma/client';
import {
  TaskBatchScope,
  TaskRecurrenceFrequency,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { PrismaService } from '../../../../src/database/prisma.service';
import { TaskBulkService } from '../../../../src/modules/task/task-bulk.service';
import type { BulkRecipientDiagnostics } from '../../../../src/modules/task/task-bulk-recipients';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import type { MailService } from '../../../../src/shared/mail/mail.service';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

interface Fixture {
  superAdminId: string;
  adminId: string;
  memberValidId: string;
  memberSecondId: string;
  teamId: string;
  teamPublicId: string;
}

interface RejectedBulk {
  status: number;
  response: {
    code: string;
    message: string;
    details: BulkRecipientDiagnostics;
  };
}

describe('bulk recipient eligibility', () => {
  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;
  let service: TaskBulkService | undefined;

  beforeAll(async () => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
    await cleanupEligibilityFixtures(prisma);
  }, 60_000);

  beforeEach(async () => {
    const client = requirePrisma(prisma);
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
    await cleanupEligibilityFixtures(prisma);
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
  }, 60_000);

  it('creates one Task per active recipient when every Member has a reviewer', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const bulkService = requireService(service);

    const result = await bulkService.createBulkTask(
      superAdminViewer(testFixture),
      {
        title: 'Eligible Global batch',
        dueAt: new Date(Date.now() + 3 * 86_400_000),
        scope: TaskBatchScope.GLOBAL,
      },
    );

    expect(result.recipients.admins).toBe(1);
    expect(result.recipients.members).toBe(2);
    expect(result.createdTasks).toBe(3);

    const tasks = await client.task.findMany({
      where: { batchId: { not: null }, createdById: testFixture.superAdminId },
      select: { reviewerUserId: true, teamId: true },
    });
    expect(tasks).toHaveLength(3);
    for (const task of tasks) {
      expect(task.reviewerUserId).not.toBeNull();
    }
  }, 60_000);

  it('returns structured details and writes nothing when a reviewer is ineligible', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const bulkService = requireService(service);

    // Deactivate the Team Admin: both Members lose their reviewer. The Admin
    // recipient keeps the creating Super Admin, so the batch still blocks.
    await client.user.update({
      where: { id: testFixture.adminId },
      data: { status: UserStatus.INACTIVE },
    });
    const before = await scopedCounts(client, testFixture);

    const rejected = await rejectBulk(
      bulkService.createBulkTask(superAdminViewer(testFixture), {
        title: 'Blocked Global batch',
        dueAt: new Date(Date.now() + 3 * 86_400_000),
        scope: TaskBatchScope.GLOBAL,
      }),
    );

    expect(rejected.status).toBe(409);
    expect(rejected.response.code).toBe('TASK_NOT_ASSIGNABLE');
    expect(rejected.response.message).toBe(
      'Every active Member must have an active Team Admin reviewer.',
    );
    expect(rejected.response.details).toMatchObject({
      scope: TaskBatchScope.GLOBAL,
      reason: 'MEMBER_WITHOUT_ACTIVE_REVIEWER',
      counts: {
        admins: 0,
        members: 2,
        teamlessMembers: 0,
        eligible: 0,
        blocked: 2,
      },
    });
    expect(rejected.response.details.blocked).toEqual(
      expect.arrayContaining([
        {
          id: await publicIdOf(client, testFixture.memberValidId),
          reason: 'TEAM_ADMIN_INACTIVE',
          teamId: testFixture.teamPublicId,
        },
        {
          id: await publicIdOf(client, testFixture.memberSecondId),
          reason: 'TEAM_ADMIN_INACTIVE',
          teamId: testFixture.teamPublicId,
        },
      ]),
    );

    const after = await scopedCounts(client, testFixture);
    expect(after).toEqual(before);
    expect(after).toMatchObject({
      batches: 0,
      tasks: 0,
      assignments: 0,
      notifications: 0,
      activities: 0,
    });
  }, 60_000);

  it('previews eligibility without writing any record', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const bulkService = requireService(service);

    await bulkService.previewBulkRecipients(
      superAdminViewer(testFixture),
      TaskBatchScope.GLOBAL,
    );
    await bulkService.previewBulkRecipients(
      superAdminViewer(testFixture),
      TaskBatchScope.TEAM,
      testFixture.teamPublicId,
    );

    const counts = await scopedCounts(client, testFixture);
    expect(counts).toEqual({
      batches: 0,
      tasks: 0,
      assignments: 0,
      notifications: 0,
      activities: 0,
    });

    const preview = await bulkService.previewBulkRecipients(
      superAdminViewer(testFixture),
      TaskBatchScope.GLOBAL,
    );
    expect(preview.team).toBeNull();
    expect(preview.eligibility.status).toBe('ELIGIBLE');
    expect(preview.eligibility.counts).toMatchObject({
      admins: 1,
      members: 2,
      teamlessMembers: 0,
      blocked: 0,
    });
    expect(preview.reviewers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: UserRole.SUPER_ADMIN,
          recipientCount: 1,
        }),
        expect.objectContaining({
          role: UserRole.ADMIN,
          recipientCount: 2,
        }),
      ]),
    );
  }, 60_000);

  it('revalidates after a reviewer changes between preview and create', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const bulkService = requireService(service);

    const preview = await bulkService.previewBulkRecipients(
      superAdminViewer(testFixture),
      TaskBatchScope.GLOBAL,
    );
    expect(preview.eligibility.status).toBe('ELIGIBLE');

    // A concurrent change lands after the preview answered.
    await client.user.update({
      where: { id: testFixture.adminId },
      data: { status: UserStatus.INACTIVE },
    });

    const rejected = await rejectBulk(
      bulkService.createBulkTask(superAdminViewer(testFixture), {
        title: 'Post-preview change',
        dueAt: new Date(Date.now() + 3 * 86_400_000),
        scope: TaskBatchScope.GLOBAL,
      }),
    );

    expect(rejected.response.details.reason).toBe(
      'MEMBER_WITHOUT_ACTIVE_REVIEWER',
    );
    expect(rejected.response.details.blocked).toHaveLength(2);
    expect(await scopedCounts(client, testFixture)).toMatchObject({
      batches: 0,
      tasks: 0,
    });
  }, 60_000);

  it('blocks a Team without an active Admin and creates nothing', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const bulkService = requireService(service);

    await client.user.update({
      where: { id: testFixture.adminId },
      data: { status: UserStatus.INACTIVE },
    });

    const rejected = await rejectBulk(
      bulkService.createBulkTask(superAdminViewer(testFixture), {
        title: 'Inactive Team Admin',
        dueAt: new Date(Date.now() + 3 * 86_400_000),
        scope: TaskBatchScope.TEAM,
        teamId: testFixture.teamPublicId,
      }),
    );

    expect(rejected.response.details).toMatchObject({
      scope: TaskBatchScope.TEAM,
      reason: 'TEAM_WITHOUT_ACTIVE_ADMIN',
      teamId: testFixture.teamPublicId,
    });
    expect(await scopedCounts(client, testFixture)).toMatchObject({
      batches: 0,
      tasks: 0,
    });
  }, 60_000);

  it('reports TEAM_UNAVAILABLE for an unknown Team', async () => {
    const testFixture = requireFixture(fixture);
    const bulkService = requireService(service);

    const rejected = await rejectBulk(
      bulkService.createBulkTask(superAdminViewer(testFixture), {
        title: 'Missing Team',
        dueAt: new Date(Date.now() + 3 * 86_400_000),
        scope: TaskBatchScope.TEAM,
        teamId: randomUUID(),
      }),
    );

    expect(rejected.response.details).toMatchObject({
      reason: 'TEAM_UNAVAILABLE',
      counts: { admins: 0, members: 0, eligible: 0, blocked: 0 },
    });
  }, 60_000);

  it('blocks a recurring occurrence and recovers once recipients are repaired', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const bulkService = requireService(service);

    await bulkService.createBulkTask(superAdminViewer(testFixture), {
      title: 'Recurring eligibility check',
      dueAt: new Date(Date.now() + 3 * 86_400_000),
      scope: TaskBatchScope.GLOBAL,
      recurrence: { frequency: TaskRecurrenceFrequency.WEEKLY },
    });

    const recurrence = await client.taskBatchRecurrence.findFirstOrThrow({
      where: { createdById: testFixture.superAdminId },
      select: { id: true },
    });

    // Break eligibility, then make the next occurrence due.
    await client.user.update({
      where: { id: testFixture.adminId },
      data: { status: UserStatus.INACTIVE },
    });
    await client.taskBatchRecurrence.update({
      where: { id: recurrence.id },
      data: { nextOccurrenceAt: new Date(Date.now() - 1_000) },
    });

    await expect(
      bulkService.reconcileRecurrence(recurrence.id, new Date()),
    ).resolves.toBe('blocked');

    const blockedState = await client.taskBatchRecurrence.findUniqueOrThrow({
      where: { id: recurrence.id },
      select: { lastBlockedReason: true, nextOccurrenceAt: true },
    });
    expect(blockedState.lastBlockedReason).toBe('INVALID_SERIES_CONFIGURATION');

    const batchesAfterBlock = await client.taskBatch.count({
      where: { recurrenceId: recurrence.id },
    });
    expect(batchesAfterBlock).toBe(1);
    expect(
      await client.task.count({
        where: {
          createdById: testFixture.superAdminId,
          batchId: { not: null },
        },
      }),
    ).toBe(3);

    // Repair the reviewer configuration; the same occurrence now generates.
    await client.user.update({
      where: { id: testFixture.adminId },
      data: { status: UserStatus.ACTIVE },
    });

    await expect(
      bulkService.reconcileRecurrence(recurrence.id, new Date()),
    ).resolves.toBe('generated');

    expect(
      await client.taskBatch.count({ where: { recurrenceId: recurrence.id } }),
    ).toBe(2);
    expect(
      await client.task.count({
        where: {
          createdById: testFixture.superAdminId,
          batchId: { not: null },
        },
      }),
    ).toBe(6);
  }, 60_000);
});

async function createFixture(prismaClient: PrismaClient): Promise<Fixture> {
  const prefix = `bulk-eligibility-${randomUUID()}`;
  const superAdminId = `${prefix}-super-admin`;
  const adminId = `${prefix}-admin`;
  const memberValidId = `${prefix}-member-1`;
  const memberSecondId = `${prefix}-member-2`;

  await prismaClient.user.createMany({
    data: [
      user(superAdminId, UserRole.SUPER_ADMIN),
      user(adminId, UserRole.ADMIN),
      user(memberValidId, UserRole.MEMBER),
      user(memberSecondId, UserRole.MEMBER),
    ],
  });
  const team = await prismaClient.team.create({
    data: {
      id: `${prefix}-team`,
      name: `Bulk eligibility ${prefix}`,
      adminId,
      members: {
        create: [{ memberId: memberValidId }, { memberId: memberSecondId }],
      },
    },
    select: { id: true, publicId: true },
  });

  return {
    superAdminId,
    adminId,
    memberValidId,
    memberSecondId,
    teamId: team.id,
    teamPublicId: team.publicId,
  };
}

function user(
  id: string,
  role: UserRole,
  status: UserStatus = UserStatus.ACTIVE,
) {
  return {
    id,
    name: id,
    email: `${id}@operix.test`,
    role,
    status,
  };
}

function superAdminViewer(testFixture: Fixture): OperixViewer {
  return {
    userId: testFixture.superAdminId,
    role: UserRole.SUPER_ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'GLOBAL' },
  };
}

async function scopedCounts(
  prismaClient: PrismaClient,
  testFixture: Fixture,
): Promise<{
  batches: number;
  tasks: number;
  assignments: number;
  notifications: number;
  activities: number;
}> {
  const userIds = [
    testFixture.superAdminId,
    testFixture.adminId,
    testFixture.memberValidId,
    testFixture.memberSecondId,
  ];
  const [batches, tasks, assignments, notifications, activities] =
    await Promise.all([
      prismaClient.taskBatch.count({
        where: { createdById: testFixture.superAdminId },
      }),
      prismaClient.task.count({
        where: { createdById: testFixture.superAdminId },
      }),
      prismaClient.taskAssignment.count({
        where: { responsibleUserId: { in: userIds } },
      }),
      prismaClient.notification.count({
        where: { receiverId: { in: userIds } },
      }),
      prismaClient.activityLog.count({
        where: { actorId: { in: userIds } },
      }),
    ]);

  return { batches, tasks, assignments, notifications, activities };
}

async function publicIdOf(
  prismaClient: PrismaClient,
  id: string,
): Promise<string> {
  const userRecord = await prismaClient.user.findUniqueOrThrow({
    where: { id },
    select: { publicId: true },
  });
  return userRecord.publicId;
}

async function rejectBulk(promise: Promise<unknown>): Promise<RejectedBulk> {
  try {
    await promise;
  } catch (error) {
    return error as RejectedBulk;
  }
  throw new Error('Expected the bulk command to be rejected.');
}

async function cleanupEligibilityFixtures(
  prismaClient: PrismaClient,
): Promise<void> {
  const users = await prismaClient.user.findMany({
    where: { id: { startsWith: 'bulk-eligibility-' } },
    select: { id: true },
  });
  const userIds = users.map(({ id }) => id);
  if (userIds.length === 0) return;

  const teams = await prismaClient.team.findMany({
    where: { adminId: { in: userIds } },
    select: { id: true },
  });
  const teamIds = teams.map(({ id }) => id);
  const tasks = await prismaClient.task.findMany({
    where: { createdById: { in: userIds } },
    select: { id: true },
  });
  const taskIds = tasks.map(({ id }) => id);
  const recurrences = await prismaClient.taskBatchRecurrence.findMany({
    where: { createdById: { in: userIds } },
    select: { id: true },
  });
  const recurrenceIds = recurrences.map(({ id }) => id);

  await prismaClient.notification.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { receiverId: { in: userIds } }],
    },
  });
  await prismaClient.activityLog.deleteMany({
    where: {
      OR: [
        { actorId: { in: userIds } },
        { entityId: { in: [...taskIds, ...recurrenceIds] } },
      ],
    },
  });
  await prismaClient.task.deleteMany({ where: { id: { in: taskIds } } });
  await prismaClient.taskBatch.deleteMany({
    where: { createdById: { in: userIds } },
  });
  await prismaClient.taskBatchRecurrence.deleteMany({
    where: { id: { in: recurrenceIds } },
  });
  await prismaClient.teamMember.deleteMany({
    where: { teamId: { in: teamIds } },
  });
  await prismaClient.team.deleteMany({ where: { id: { in: teamIds } } });
  await prismaClient.user.deleteMany({ where: { id: { in: userIds } } });
}

function requirePrisma(value: PrismaClient | undefined): PrismaClient {
  if (!value) throw new Error('Prisma test client was not initialized');
  return value;
}

function requireFixture(value: Fixture | undefined): Fixture {
  if (!value) throw new Error('Bulk eligibility fixture was not initialized');
  return value;
}

function requireService(value: TaskBulkService | undefined): TaskBulkService {
  if (!value) throw new Error('TaskBulkService was not initialized');
  return value;
}
