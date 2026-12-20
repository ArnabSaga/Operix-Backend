import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { PrismaClient } from '../../../../generated/prisma/client';
import {
  TaskBatchScope,
  TaskRecurrenceFrequency,
  TaskScope,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { PrismaService } from '../../../../src/database/prisma.service';
import { hasReviewAuthority } from '../../../../src/modules/submission/submission-review.policy';
import { TaskBulkService } from '../../../../src/modules/task/task-bulk.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import type { MailService } from '../../../../src/shared/mail/mail.service';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

interface Fixture {
  prefix: string;
  chiefId: string;
  adminAId: string;
  adminBId: string;
  memberAId: string;
  teamlessMemberId: string;
  teamAId: string;
  userIds: string[];
}

describe('Global Everyone reviewer policy', () => {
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

  it('includes Teamless Members and names the creating Super Admin reviewer', async () => {
    const testFixture = requireFixture();
    const result = await requireService().createBulkTask(
      chiefViewer(testFixture),
      {
        title: 'Organization acknowledgement',
        dueAt: future(),
        scope: TaskBatchScope.GLOBAL,
      },
    );

    expect(result.recipients).toEqual({ total: 4, admins: 2, members: 2 });

    const tasks = await requirePrisma().task.findMany({
      where: { createdById: testFixture.chiefId, batchId: { not: null } },
      select: {
        id: true,
        publicId: true,
        scope: true,
        teamId: true,
        reviewerUserId: true,
        assignments: {
          where: { unassignedAt: null },
          select: { responsibleUserId: true },
        },
        statusHistory: { select: { toStatus: true } },
        batchId: true,
      },
      orderBy: { id: 'asc' },
    });
    expect(tasks).toHaveLength(4);

    const byResponsible = new Map(
      tasks.map((task) => [task.assignments[0]?.responsibleUserId, task]),
    );

    const teamless = byResponsible.get(testFixture.teamlessMemberId);
    expect(teamless).toMatchObject({
      scope: TaskScope.INDIVIDUAL,
      teamId: null,
      reviewerUserId: testFixture.chiefId,
    });
    expect(teamless?.statusHistory).toHaveLength(2);

    const teamMember = byResponsible.get(testFixture.memberAId);
    expect(teamMember).toMatchObject({
      teamId: testFixture.teamAId,
      reviewerUserId: testFixture.adminAId,
    });

    const adminRecipient = byResponsible.get(testFixture.adminAId);
    expect(adminRecipient).toMatchObject({
      teamId: null,
      reviewerUserId: testFixture.chiefId,
    });

    // Each child owns exactly one active assignment.
    for (const task of tasks) {
      expect(task.assignments).toHaveLength(1);
      expect(task.statusHistory).toHaveLength(2);
      expect(task.batchId).not.toBeNull();
    }

    expect(
      hasReviewAuthority(chiefViewer(testFixture), {
        teamId: null,
        reviewerUserId: testFixture.chiefId,
        team: null,
      }),
    ).toBe(true);
    expect(
      hasReviewAuthority(adminViewer(testFixture, testFixture.adminBId), {
        teamId: null,
        reviewerUserId: testFixture.chiefId,
        team: null,
      }),
    ).toBe(false);
  }, 60_000);

  it('keeps reviewer parity on a recurring Global occurrence', async () => {
    const testFixture = requireFixture();
    await requireService().createBulkTask(chiefViewer(testFixture), {
      title: 'Recurring acknowledgement',
      dueAt: future(),
      scope: TaskBatchScope.GLOBAL,
      recurrence: { frequency: TaskRecurrenceFrequency.WEEKLY },
    });

    const recurrence =
      await requirePrisma().taskBatchRecurrence.findFirstOrThrow({
        where: { createdById: testFixture.chiefId },
        select: { id: true },
      });
    await requirePrisma().taskBatchRecurrence.update({
      where: { id: recurrence.id },
      data: { nextOccurrenceAt: new Date(Date.now() - 1_000) },
    });

    await expect(
      requireService().reconcileRecurrence(recurrence.id, new Date()),
    ).resolves.toBe('generated');

    const tasks = await requirePrisma().task.findMany({
      where: { createdById: testFixture.chiefId, batchId: { not: null } },
      select: {
        teamId: true,
        reviewerUserId: true,
        assignments: {
          where: { unassignedAt: null },
          select: { responsibleUserId: true },
        },
      },
    });
    expect(tasks).toHaveLength(8);

    const teamlessOccurrences = tasks.filter(
      (task) =>
        task.teamId === null &&
        task.assignments[0]?.responsibleUserId === testFixture.teamlessMemberId,
    );
    expect(teamlessOccurrences).toHaveLength(2);
    for (const task of teamlessOccurrences) {
      expect(task.reviewerUserId).toBe(testFixture.chiefId);
    }
  }, 120_000);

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

function chiefViewer(testFixture: Fixture): OperixViewer {
  return {
    userId: testFixture.chiefId,
    role: UserRole.SUPER_ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'GLOBAL' },
  };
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
  const prefix = `bulk-teamless-reviewer-${randomUUID()}`;
  const chiefId = `${prefix}-chief`;
  const adminAId = `${prefix}-admin-a`;
  const adminBId = `${prefix}-admin-b`;
  const memberAId = `${prefix}-member-a`;
  const teamlessMemberId = `${prefix}-teamless-member`;
  const userIds = [chiefId, adminAId, adminBId, memberAId, teamlessMemberId];

  await client.user.createMany({
    data: [
      {
        id: chiefId,
        name: chiefId,
        email: `${chiefId}@operix.test`,
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
        createdAt: new Date('2020-01-01T00:00:00.000Z'),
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
        id: teamlessMemberId,
        name: teamlessMemberId,
        email: `${teamlessMemberId}@operix.test`,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
    ],
  });

  const teamA = await client.team.create({
    data: {
      name: `Reviewer Team A ${prefix}`,
      adminId: adminAId,
      members: { create: [{ memberId: memberAId }] },
    },
    select: { id: true },
  });

  return {
    prefix,
    chiefId,
    adminAId,
    adminBId,
    memberAId,
    teamlessMemberId,
    teamAId: teamA.id,
    userIds,
  };
}

async function cleanup(client: PrismaClient): Promise<void> {
  const users = await client.user.findMany({
    where: { id: { startsWith: 'bulk-teamless-reviewer-' } },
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
