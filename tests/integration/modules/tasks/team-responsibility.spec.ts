import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { PrismaClient } from '../../../../generated/prisma/client';
import {
  TaskCompletionMode,
  TaskRecurrenceFrequency,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { PrismaService } from '../../../../src/database/prisma.service';
import { TASK_ERROR_CODE } from '../../../../src/modules/task/task.constant';
import { TaskRecurrenceService } from '../../../../src/modules/task/task-recurrence.service';
import { TaskService } from '../../../../src/modules/task/task.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import { AppException } from '../../../../src/shared/errors/app.exception';
import type { MailService } from '../../../../src/shared/mail/mail.service';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

interface Fixture {
  prefix: string;
  superAdminId: string;
  adminAId: string;
  memberA1Id: string;
  memberA2Id: string;
  adminBId: string;
  memberB1Id: string;
  teamAId: string;
  teamAPublicId: string;
  teamBId: string;
  memberA1PublicId: string;
  memberA2PublicId: string;
  memberB1PublicId: string;
  userIds: string[];
}

/**
 * RELEASE-S1 deterministic recurrence clock.
 *
 * `createTeamRecurrence` builds a monthly series anchored on 2026-10-05 whose
 * `nextOccurrenceAt` is 2026-11-05T03:00Z. The recurrence scenarios below mean
 * "the 5 November occurrence has become due". Passing the wall clock instead
 * made the outcome depend on the calendar: once the real date passed a second
 * period (5 December), a second reconciliation in the race test legitimately
 * materialised another occurrence and the expected count of 2 became 3.
 *
 * Evaluation is therefore frozen one day after the due occurrence, so exactly
 * one period is due. Production behaviour is untouched — the service still
 * receives an explicit `now`.
 */
const RECURRENCE_EVALUATION_TIME = new Date('2026-11-06T00:00:00.000Z');

describe('Team responsibility eligibility', () => {
  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;
  let tasks: TaskService | undefined;
  let recurrences: TaskRecurrenceService | undefined;

  beforeAll(async () => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
    await cleanupFixtures(prisma);
  }, 60_000);

  beforeEach(async () => {
    const client = requirePrisma(prisma);
    fixture = await createFixture(client);
    tasks = new TaskService(
      client as unknown as PrismaService,
      {
        sendTaskAssignedEmail: () => Promise.resolve(),
      } as unknown as MailService,
    );
    recurrences = new TaskRecurrenceService(
      client as unknown as PrismaService,
      {
        sendTaskAssignedEmail: () => Promise.resolve(),
      } as unknown as MailService,
      { get: () => 'Asia/Dhaka' } as never,
    );
  }, 60_000);

  afterEach(async () => {
    if (!prisma) return;
    await cleanupFixtures(prisma);
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
  }, 60_000);

  it('rejects creating a Team Task for a foreign Team Member', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const taskService = requireTasks(tasks);
    const before = await snapshot(client, testFixture);

    const error = await captureRejection(
      taskService.createTask(adminViewer(testFixture, 'A'), {
        title: 'Team compliance check',
        teamId: testFixture.teamAPublicId,
        responsibleUserId: testFixture.memberB1PublicId,
      }),
    );

    expectTeamMemberNotEligible(error);
    expect(await snapshot(client, testFixture)).toEqual(before);
  }, 60_000);

  it('creates a Team Task for a Member of that Team', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const taskService = requireTasks(tasks);

    const created = await taskService.createTask(
      adminViewer(testFixture, 'A'),
      {
        title: 'Team compliance check',
        teamId: testFixture.teamAPublicId,
        responsibleUserId: testFixture.memberA1PublicId,
      },
    );

    const row = await client.task.findUniqueOrThrow({
      where: { publicId: created.id },
      select: {
        teamId: true,
        status: true,
        assignments: {
          where: { unassignedAt: null },
          select: { responsibleUserId: true },
        },
      },
    });
    expect(row.teamId).toBe(testFixture.teamAId);
    expect(row.status).toBe(TaskStatus.ASSIGNED);
    expect(row.assignments).toEqual([
      { responsibleUserId: testFixture.memberA1Id },
    ]);
  }, 60_000);

  it('rejects reassigning a Team Task to a foreign Team Member', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const taskService = requireTasks(tasks);
    const created = await taskService.createTask(
      adminViewer(testFixture, 'A'),
      {
        title: 'Team compliance check',
        teamId: testFixture.teamAPublicId,
        responsibleUserId: testFixture.memberA1PublicId,
      },
    );
    const historyBefore = await client.taskStatusHistory.count({
      where: { task: { publicId: created.id } },
    });

    const error = await captureRejection(
      taskService.assignTask(adminViewer(testFixture, 'A'), created.id, {
        responsibleUserId: testFixture.memberB1PublicId,
      }),
    );

    expectTeamMemberNotEligible(error);
    const task = await client.task.findUniqueOrThrow({
      where: { publicId: created.id },
      select: {
        assignments: {
          where: { unassignedAt: null },
          select: { responsibleUserId: true },
        },
      },
    });
    expect(task.assignments).toEqual([
      { responsibleUserId: testFixture.memberA1Id },
    ]);
    expect(
      await client.taskStatusHistory.count({
        where: { task: { publicId: created.id } },
      }),
    ).toBe(historyBefore);
  }, 60_000);

  it('reassigns a Team Task to a Member of that Team', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const taskService = requireTasks(tasks);
    const created = await taskService.createTask(
      adminViewer(testFixture, 'A'),
      {
        title: 'Team compliance check',
        teamId: testFixture.teamAPublicId,
        responsibleUserId: testFixture.memberA1PublicId,
      },
    );

    await taskService.assignTask(adminViewer(testFixture, 'A'), created.id, {
      responsibleUserId: testFixture.memberA2PublicId,
    });

    const closed = await client.taskAssignment.findMany({
      where: { task: { publicId: created.id }, unassignedAt: { not: null } },
      select: { responsibleUserId: true },
    });
    const active = await client.taskAssignment.findMany({
      where: { task: { publicId: created.id }, unassignedAt: null },
      select: { responsibleUserId: true },
    });
    expect(closed).toEqual([{ responsibleUserId: testFixture.memberA1Id }]);
    expect(active).toEqual([{ responsibleUserId: testFixture.memberA2Id }]);
  }, 60_000);

  it('refuses a self claim from outside the Task Team', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const taskService = requireTasks(tasks);
    const created = await taskService.createTask(
      adminViewer(testFixture, 'A'),
      {
        title: 'Open Team task',
        teamId: testFixture.teamAPublicId,
        allowSelfClaim: true,
      },
    );

    const error = await captureRejection(
      taskService.claimTask(
        memberViewer(testFixture, testFixture.memberB1Id),
        created.id,
      ),
    );

    expect(error.getStatus()).toBe(403);
    expect(
      await client.taskAssignment.count({
        where: { task: { publicId: created.id } },
      }),
    ).toBe(0);
    const row = await client.task.findUniqueOrThrow({
      where: { publicId: created.id },
      select: { status: true },
    });
    expect(row.status).toBe(TaskStatus.PENDING);
  }, 60_000);

  it('allows a self claim from inside the Task Team', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const taskService = requireTasks(tasks);
    const created = await taskService.createTask(
      adminViewer(testFixture, 'A'),
      {
        title: 'Open Team task',
        teamId: testFixture.teamAPublicId,
        allowSelfClaim: true,
      },
    );

    await taskService.claimTask(
      memberViewer(testFixture, testFixture.memberA1Id),
      created.id,
    );

    const row = await client.task.findUniqueOrThrow({
      where: { publicId: created.id },
      select: {
        status: true,
        assignments: {
          where: { unassignedAt: null },
          select: { responsibleUserId: true },
        },
      },
    });
    expect(row.status).toBe(TaskStatus.ASSIGNED);
    expect(row.assignments).toEqual([
      { responsibleUserId: testFixture.memberA1Id },
    ]);
  }, 60_000);

  it('applies the same membership boundary to a Super Admin', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const taskService = requireTasks(tasks);

    const error = await captureRejection(
      taskService.createTask(superAdminViewer(testFixture), {
        title: 'Super Admin Team task',
        teamId: testFixture.teamAPublicId,
        responsibleUserId: testFixture.memberB1PublicId,
      }),
    );
    expectTeamMemberNotEligible(error);
    expect(
      await client.task.count({
        where: { title: 'Super Admin Team task' },
      }),
    ).toBe(0);

    const created = await taskService.createTask(
      superAdminViewer(testFixture),
      {
        title: 'Super Admin Team task',
        teamId: testFixture.teamAPublicId,
        responsibleUserId: testFixture.memberA1PublicId,
      },
    );
    expect(created.id).toBeDefined();
  }, 60_000);

  it('preserves a legacy cross-Team assignment and requires a valid reassignment', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const taskService = requireTasks(tasks);
    const legacy = await client.task.create({
      data: {
        referenceCode: `${testFixture.prefix}-LEGACY`,
        title: 'Legacy cross Team task',
        scope: TaskScope.TEAM,
        status: TaskStatus.ASSIGNED,
        completionMode: TaskCompletionMode.REVIEW_REQUIRED,
        teamId: testFixture.teamAId,
        createdById: testFixture.adminAId,
        reviewerUserId: testFixture.adminAId,
        assignments: {
          create: {
            responsibleUserId: testFixture.memberB1Id,
            assignedById: testFixture.adminAId,
          },
        },
      },
      select: { id: true, publicId: true },
    });

    const legacyAssignments = await client.taskAssignment.findMany({
      where: { taskId: legacy.id },
      select: { responsibleUserId: true, unassignedAt: true },
    });
    expect(legacyAssignments).toEqual([
      { responsibleUserId: testFixture.memberB1Id, unassignedAt: null },
    ]);

    await taskService.assignTask(
      adminViewer(testFixture, 'A'),
      legacy.publicId,
      {
        responsibleUserId: testFixture.memberA1PublicId,
      },
    );

    const after = await client.taskAssignment.findMany({
      where: { taskId: legacy.id, unassignedAt: { not: null } },
      select: { responsibleUserId: true, assignedAt: true },
    });
    const active = await client.taskAssignment.findMany({
      where: { taskId: legacy.id, unassignedAt: null },
      select: { responsibleUserId: true },
    });
    expect(after).toHaveLength(1);
    expect(after[0]?.responsibleUserId).toBe(testFixture.memberB1Id);
    expect(active).toEqual([{ responsibleUserId: testFixture.memberA1Id }]);
  }, 60_000);

  it('blocks recurrence generation while the responsible is outside the Team, then resumes', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const recurrenceService = requireRecurrences(recurrences);
    const recurrence = await createTeamRecurrence(client, testFixture);

    await client.task.create({
      data: {
        referenceCode: `${testFixture.prefix}-OCC-1`,
        title: 'Team monthly submission',
        scope: TaskScope.TEAM,
        status: TaskStatus.COMPLETED,
        completionMode: TaskCompletionMode.DIRECT,
        teamId: testFixture.teamAId,
        createdById: testFixture.adminAId,
        recurrenceId: recurrence.id,
        occurrenceKey: '2026-10-05',
        dueAt: new Date('2026-10-05T03:00:00.000Z'),
        completedAt: new Date('2026-10-05T05:00:00.000Z'),
        assignments: {
          create: {
            responsibleUserId: testFixture.memberA1Id,
            assignedById: testFixture.adminAId,
          },
        },
      },
    });
    await client.teamMember.delete({
      where: { memberId: testFixture.memberA1Id },
    });

    await expect(
      recurrenceService.reconcileRecurrence(
        recurrence.id,
        RECURRENCE_EVALUATION_TIME,
      ),
    ).resolves.toBe('blocked');

    expect(
      await client.task.count({ where: { recurrenceId: recurrence.id } }),
    ).toBe(1);
    const blocked = await client.taskRecurrence.findUniqueOrThrow({
      where: { id: recurrence.id },
      select: { lastBlockedReason: true },
    });
    expect(blocked.lastBlockedReason).toBe('TEAM_NOT_AVAILABLE');
    const activity = await client.activityLog.findFirstOrThrow({
      where: {
        entityId: recurrence.id,
        action: 'TASK_RECURRENCE_BLOCKED',
      },
      select: { metadata: true },
    });
    expect(activity.metadata).toMatchObject({
      reason: 'TEAM_NOT_AVAILABLE',
      detail: 'RESPONSIBLE_NOT_IN_TEAM',
    });

    await client.teamMember.create({
      data: { teamId: testFixture.teamAId, memberId: testFixture.memberA1Id },
    });

    await expect(
      recurrenceService.reconcileRecurrence(
        recurrence.id,
        RECURRENCE_EVALUATION_TIME,
      ),
    ).resolves.toBe('generated');

    const occurrences = await client.task.findMany({
      where: { recurrenceId: recurrence.id },
      orderBy: { dueAt: 'asc' },
      select: {
        status: true,
        teamId: true,
        assignments: {
          where: { unassignedAt: null },
          select: { responsibleUserId: true },
        },
      },
    });
    expect(occurrences).toHaveLength(2);
    expect(occurrences[1]).toMatchObject({
      status: TaskStatus.ASSIGNED,
      teamId: testFixture.teamAId,
    });
    expect(occurrences[1]?.assignments).toEqual([
      { responsibleUserId: testFixture.memberA1Id },
    ]);
  }, 60_000);

  it('keeps exactly one active assignment when two Members claim the same Task', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const taskService = requireTasks(tasks);
    const created = await taskService.createTask(
      adminViewer(testFixture, 'A'),
      {
        title: 'Open Team task',
        teamId: testFixture.teamAPublicId,
        allowSelfClaim: true,
      },
    );

    await Promise.allSettled([
      taskService.claimTask(
        memberViewer(testFixture, testFixture.memberA1Id),
        created.id,
      ),
      taskService.claimTask(
        memberViewer(testFixture, testFixture.memberA2Id),
        created.id,
      ),
    ]);

    const active = await client.taskAssignment.count({
      where: { task: { publicId: created.id }, unassignedAt: null },
    });
    expect(active).toBe(1);
  }, 60_000);

  it('generates exactly one occurrence when two reconciliations race', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const recurrenceService = requireRecurrences(recurrences);
    const recurrence = await createTeamRecurrence(client, testFixture);
    await client.task.create({
      data: {
        referenceCode: `${testFixture.prefix}-OCC-RACE`,
        title: 'Team monthly submission',
        scope: TaskScope.TEAM,
        status: TaskStatus.COMPLETED,
        completionMode: TaskCompletionMode.DIRECT,
        teamId: testFixture.teamAId,
        createdById: testFixture.adminAId,
        recurrenceId: recurrence.id,
        occurrenceKey: '2026-10-05',
        dueAt: new Date('2026-10-05T03:00:00.000Z'),
        completedAt: new Date('2026-10-05T05:00:00.000Z'),
      },
    });

    const results = await Promise.allSettled([
      recurrenceService.reconcileRecurrence(
        recurrence.id,
        RECURRENCE_EVALUATION_TIME,
      ),
      recurrenceService.reconcileRecurrence(
        recurrence.id,
        RECURRENCE_EVALUATION_TIME,
      ),
    ]);

    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    expect(
      await client.task.count({ where: { recurrenceId: recurrence.id } }),
    ).toBe(2);
  }, 60_000);
});

async function createTeamRecurrence(
  client: PrismaClient,
  fixtureValue: Fixture,
): Promise<{ id: string; publicId: string }> {
  return client.taskRecurrence.create({
    data: {
      frequency: TaskRecurrenceFrequency.MONTHLY,
      scope: TaskScope.TEAM,
      teamId: fixtureValue.teamAId,
      createdById: fixtureValue.adminAId,
      defaultResponsibleUserId: fixtureValue.memberA1Id,
      title: 'Team monthly submission',
      anchorDueAt: new Date('2026-10-05T03:00:00.000Z'),
      anchorLocalDay: 5,
      anchorLocalTime: '09:00:00',
      nextOccurrenceAt: new Date('2026-11-05T03:00:00.000Z'),
      reminderLeadMinutes: 60,
      isActive: true,
    },
    select: { id: true, publicId: true },
  });
}

async function snapshot(
  client: PrismaClient,
  fixtureValue: Fixture,
): Promise<Record<string, number>> {
  const userIds = fixtureValue.userIds;
  const [tasks, assignments, history, activity, notifications] =
    await Promise.all([
      client.task.count({ where: { createdById: { in: userIds } } }),
      client.taskAssignment.count({
        where: { task: { createdById: { in: userIds } } },
      }),
      client.taskStatusHistory.count({
        where: { task: { createdById: { in: userIds } } },
      }),
      client.activityLog.count({ where: { actorId: { in: userIds } } }),
      client.notification.count({
        where: {
          OR: [{ actorId: { in: userIds } }, { receiverId: { in: userIds } }],
        },
      }),
    ]);
  return { tasks, assignments, history, activity, notifications };
}

function expectTeamMemberNotEligible(error: AppException): void {
  expect(error).toBeInstanceOf(AppException);
  expect(error.getStatus()).toBe(409);
  expect(error.getResponse()).toMatchObject({
    code: TASK_ERROR_CODE.RESPONSIBLE_USER_NOT_ELIGIBLE,
  });
}

async function captureRejection(
  operation: Promise<unknown>,
): Promise<AppException> {
  const error = await operation.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(AppException);
  if (!(error instanceof AppException)) {
    throw new Error('Expected an AppException rejection');
  }
  return error;
}

function superAdminViewer(fixtureValue: Fixture): OperixViewer {
  return {
    userId: fixtureValue.superAdminId,
    role: UserRole.SUPER_ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'GLOBAL' },
  };
}

function adminViewer(
  fixtureValue: Fixture,
  team: 'A' | 'B' = 'A',
): OperixViewer {
  return {
    userId: team === 'A' ? fixtureValue.adminAId : fixtureValue.adminBId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: {
      type: 'ADMIN',
      teamIds: [team === 'A' ? fixtureValue.teamAId : fixtureValue.teamBId],
    },
  };
}

function memberViewer(fixtureValue: Fixture, userId: string): OperixViewer {
  return {
    userId,
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
    scope: {
      type: 'MEMBER',
      teamId:
        userId === fixtureValue.memberB1Id
          ? fixtureValue.teamBId
          : fixtureValue.teamAId,
    },
  };
}

async function createFixture(client: PrismaClient): Promise<Fixture> {
  const prefix = `team-responsibility-${randomUUID()}`;
  const superAdminId = `${prefix}-super-admin`;
  const adminAId = `${prefix}-admin-a`;
  const memberA1Id = `${prefix}-member-a1`;
  const memberA2Id = `${prefix}-member-a2`;
  const adminBId = `${prefix}-admin-b`;
  const memberB1Id = `${prefix}-member-b1`;
  const userIds = [
    superAdminId,
    adminAId,
    memberA1Id,
    memberA2Id,
    adminBId,
    memberB1Id,
  ];

  await client.user.createMany({
    data: [
      user(superAdminId, UserRole.SUPER_ADMIN),
      user(adminAId, UserRole.ADMIN),
      user(memberA1Id, UserRole.MEMBER),
      user(memberA2Id, UserRole.MEMBER),
      user(adminBId, UserRole.ADMIN),
      user(memberB1Id, UserRole.MEMBER),
    ],
  });
  const users = await client.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, publicId: true },
  });
  const publicIds = new Map(users.map((entry) => [entry.id, entry.publicId]));

  const teamA = await client.team.create({
    data: {
      id: `${prefix}-team-a`,
      name: `Team responsibility A ${prefix}`,
      adminId: adminAId,
      members: {
        create: [{ memberId: memberA1Id }, { memberId: memberA2Id }],
      },
    },
    select: { id: true, publicId: true },
  });
  const teamB = await client.team.create({
    data: {
      id: `${prefix}-team-b`,
      name: `Team responsibility B ${prefix}`,
      adminId: adminBId,
      members: { create: [{ memberId: memberB1Id }] },
    },
    select: { id: true, publicId: true },
  });

  return {
    prefix,
    superAdminId,
    adminAId,
    memberA1Id,
    memberA2Id,
    adminBId,
    memberB1Id,
    teamAId: teamA.id,
    teamAPublicId: teamA.publicId,
    teamBId: teamB.id,
    memberA1PublicId: publicIds.get(memberA1Id)!,
    memberA2PublicId: publicIds.get(memberA2Id)!,
    memberB1PublicId: publicIds.get(memberB1Id)!,
    userIds,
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

async function cleanupFixtures(client: PrismaClient): Promise<void> {
  const users = await client.user.findMany({
    where: { id: { startsWith: 'team-responsibility-' } },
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
  const recurrenceRows = await client.taskRecurrence.findMany({
    where: { createdById: { in: userIds } },
    select: { id: true },
  });
  const recurrenceIds = recurrenceRows.map(({ id }) => id);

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
  await client.taskRecurrence.deleteMany({
    where: { id: { in: recurrenceIds } },
  });
  await client.teamMember.deleteMany({
    where: {
      OR: [{ memberId: { in: userIds } }, { teamId: { in: teamIds } }],
    },
  });
  await client.team.deleteMany({ where: { id: { in: teamIds } } });
  await client.user.deleteMany({ where: { id: { in: userIds } } });
}

function requirePrisma(value: PrismaClient | undefined): PrismaClient {
  if (!value) throw new Error('Prisma test client was not initialized');
  return value;
}

function requireFixture(value: Fixture | undefined): Fixture {
  if (!value)
    throw new Error('Team responsibility fixture was not initialized');
  return value;
}

function requireTasks(value: TaskService | undefined): TaskService {
  if (!value) throw new Error('TaskService was not initialized');
  return value;
}

function requireRecurrences(
  value: TaskRecurrenceService | undefined,
): TaskRecurrenceService {
  if (!value) throw new Error('TaskRecurrenceService was not initialized');
  return value;
}
