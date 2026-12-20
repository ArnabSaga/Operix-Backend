import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { PrismaClient } from '../../../../generated/prisma/client';
import {
  TaskCompletionMode,
  TaskPriority,
  TaskRecurrenceFrequency,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { PrismaService } from '../../../../src/database/prisma.service';
import { TASK_ERROR_CODE } from '../../../../src/modules/task/task.constant';
import { TaskRecurrenceService } from '../../../../src/modules/task/task-recurrence.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import { AppException } from '../../../../src/shared/errors/app.exception';
import type { MailService } from '../../../../src/shared/mail/mail.service';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

const seriesATitle = 'Team A monthly submission';
const seriesBTitle = 'Team B monthly submission';
const globalSeriesTitle = 'Global monthly submission';

interface Fixture {
  superAdminId: string;
  adminAId: string;
  adminA2Id: string;
  memberA1Id: string;
  memberA2Id: string;
  adminBId: string;
  memberB1Id: string;
  teamAId: string;
  teamAPublicId: string;
  teamBId: string;
  seriesAPublicId: string;
  seriesBPublicId: string;
  globalSeriesPublicId: string;
  memberATaskIds: string[];
  memberA2TaskId: string;
  userIds: string[];
}

describe('recurrence read privacy', () => {
  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;
  let service: TaskRecurrenceService | undefined;

  beforeAll(async () => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
    await cleanupFixtures(prisma);
  }, 60_000);

  beforeEach(async () => {
    const client = requirePrisma(prisma);
    fixture = await createFixture(client);
    service = new TaskRecurrenceService(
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

  it('reads a Team series for the Admin who currently administers it', async () => {
    const testFixture = requireFixture(fixture);
    const recurrenceService = requireService(service);

    const series = await recurrenceService.getRecurrence(
      adminViewer(testFixture),
      testFixture.seriesAPublicId,
    );
    const occurrences = await recurrenceService.listOccurrences(
      adminViewer(testFixture),
      testFixture.seriesAPublicId,
    );

    expect(series.title).toBe(seriesATitle);
    expect(series.team?.id).toBe(testFixture.teamAPublicId);
    expect(occurrences).toHaveLength(3);
  }, 60_000);

  it('hides a foreign Team series from another Team Admin and Member', async () => {
    const testFixture = requireFixture(fixture);
    const recurrenceService = requireService(service);

    const adminError = await captureRejection(
      recurrenceService.getRecurrence(
        adminViewer(testFixture, 'B'),
        testFixture.seriesAPublicId,
      ),
    );
    expectNotFound(adminError);
    expect(JSON.stringify(adminError.getResponse())).not.toContain(
      seriesATitle,
    );

    const occurrencesError = await captureRejection(
      recurrenceService.listOccurrences(
        adminViewer(testFixture, 'B'),
        testFixture.seriesAPublicId,
      ),
    );
    expectNotFound(occurrencesError);

    const memberError = await captureRejection(
      recurrenceService.getRecurrence(
        memberViewer(testFixture, testFixture.memberB1Id),
        testFixture.seriesAPublicId,
      ),
    );
    expectNotFound(memberError);
  }, 60_000);

  it('revokes the series from a former Team Admin who created it', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const recurrenceService = requireService(service);

    await client.team.update({
      where: { id: testFixture.teamAId },
      data: { adminId: testFixture.adminA2Id },
    });

    const formerAdminError = await captureRejection(
      recurrenceService.getRecurrence(
        adminViewer(testFixture),
        testFixture.seriesAPublicId,
      ),
    );
    expectNotFound(formerAdminError);

    const nextAdmin = await recurrenceService.getRecurrence(
      adminViewer(testFixture, 'A2'),
      testFixture.seriesAPublicId,
    );
    expect(nextAdmin.title).toBe(seriesATitle);
  }, 60_000);

  it('revokes the series from a Member replaced as default responsible', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const recurrenceService = requireService(service);

    await client.taskRecurrence.update({
      where: { publicId: testFixture.seriesAPublicId },
      data: { defaultResponsibleUserId: testFixture.memberA2Id },
    });

    const replacedError = await captureRejection(
      recurrenceService.getRecurrence(
        memberViewer(testFixture, testFixture.memberA1Id),
        testFixture.seriesAPublicId,
      ),
    );
    expectNotFound(replacedError);

    const replacement = await recurrenceService.getRecurrence(
      memberViewer(testFixture, testFixture.memberA2Id),
      testFixture.seriesAPublicId,
    );
    expect(replacement.title).toBe(seriesATitle);
  }, 60_000);

  it('revokes the series from a Member who left the Team', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const recurrenceService = requireService(service);

    await client.teamMember.delete({
      where: { memberId: testFixture.memberA1Id },
    });

    const leftTeamError = await captureRejection(
      recurrenceService.getRecurrence(
        memberViewer(testFixture, testFixture.memberA1Id),
        testFixture.seriesAPublicId,
      ),
    );
    expectNotFound(leftTeamError);

    const occurrencesError = await captureRejection(
      recurrenceService.listOccurrences(
        memberViewer(testFixture, testFixture.memberA1Id),
        testFixture.seriesAPublicId,
      ),
    );
    expectNotFound(occurrencesError);
  }, 60_000);

  it('returns only occurrences the Member is currently responsible for', async () => {
    const testFixture = requireFixture(fixture);
    const recurrenceService = requireService(service);

    const occurrences = await recurrenceService.listOccurrences(
      memberViewer(testFixture, testFixture.memberA1Id),
      testFixture.seriesAPublicId,
    );

    expect(occurrences.map((task) => task.id).sort()).toEqual(
      [...testFixture.memberATaskIds].sort(),
    );
    expect(occurrences.map((task) => task.id)).not.toContain(
      testFixture.memberA2TaskId,
    );
    expect(occurrences.map((task) => task.referenceCode)).not.toContain(
      `${testFixture.seriesAPublicId}-A2`,
    );
  }, 60_000);

  it('returns the full occurrence list to a Super Admin', async () => {
    const testFixture = requireFixture(fixture);
    const recurrenceService = requireService(service);

    const occurrences = await recurrenceService.listOccurrences(
      superAdminViewer(testFixture),
      testFixture.seriesAPublicId,
    );
    const foreignSeries = await recurrenceService.getRecurrence(
      superAdminViewer(testFixture),
      testFixture.seriesBPublicId,
    );

    expect(occurrences).toHaveLength(3);
    expect(foreignSeries.title).toBe(seriesBTitle);
  }, 60_000);

  it('keeps a broadcast global series private to its default responsible', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const recurrenceService = requireService(service);

    const globalSeries = await client.taskRecurrence.findUniqueOrThrow({
      where: { publicId: testFixture.globalSeriesPublicId },
      select: { broadcastAll: true, scope: true },
    });
    expect(globalSeries).toEqual({
      broadcastAll: true,
      scope: TaskScope.GLOBAL,
    });

    const responsibleSeries = await recurrenceService.getRecurrence(
      memberViewer(testFixture, testFixture.memberA1Id),
      testFixture.globalSeriesPublicId,
    );
    expect(responsibleSeries.title).toBe(globalSeriesTitle);

    const responsibleOccurrences = await recurrenceService.listOccurrences(
      memberViewer(testFixture, testFixture.memberA1Id),
      testFixture.globalSeriesPublicId,
    );
    expect(responsibleOccurrences).toHaveLength(1);

    const teamAdminError = await captureRejection(
      recurrenceService.getRecurrence(
        adminViewer(testFixture),
        testFixture.globalSeriesPublicId,
      ),
    );
    expectNotFound(teamAdminError);

    const foreignMemberError = await captureRejection(
      recurrenceService.getRecurrence(
        memberViewer(testFixture, testFixture.memberB1Id),
        testFixture.globalSeriesPublicId,
      ),
    );
    expectNotFound(foreignMemberError);

    const superAdminSeries = await recurrenceService.getRecurrence(
      superAdminViewer(testFixture),
      testFixture.globalSeriesPublicId,
    );
    expect(superAdminSeries.title).toBe(globalSeriesTitle);
  }, 60_000);

  it('never mutates data while serving allowed and denied reads', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const recurrenceService = requireService(service);

    const before = await snapshotCounts(client, testFixture);

    await recurrenceService.getRecurrence(
      adminViewer(testFixture),
      testFixture.seriesAPublicId,
    );
    await recurrenceService.listOccurrences(
      adminViewer(testFixture),
      testFixture.seriesAPublicId,
    );
    await recurrenceService
      .getRecurrence(adminViewer(testFixture, 'B'), testFixture.seriesAPublicId)
      .catch(() => undefined);
    await recurrenceService
      .listOccurrences(
        memberViewer(testFixture, testFixture.memberB1Id),
        testFixture.globalSeriesPublicId,
      )
      .catch(() => undefined);

    expect(await snapshotCounts(client, testFixture)).toEqual(before);
  }, 60_000);
});

function expectNotFound(error: AppException): void {
  expect(error).toBeInstanceOf(AppException);
  expect(error.getStatus()).toBe(404);
  expect(error.getResponse()).toMatchObject({
    code: TASK_ERROR_CODE.TASK_RECURRENCE_NOT_FOUND,
    message: 'Task recurrence not found.',
    details: null,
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
  team: 'A' | 'A2' | 'B' = 'A',
): OperixViewer {
  const members: Record<'A' | 'A2' | 'B', { userId: string; teamId: string }> =
    {
      A: { userId: fixtureValue.adminAId, teamId: fixtureValue.teamAId },
      A2: { userId: fixtureValue.adminA2Id, teamId: fixtureValue.teamAId },
      B: { userId: fixtureValue.adminBId, teamId: fixtureValue.teamBId },
    };
  const selected = members[team];
  return {
    userId: selected.userId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'ADMIN', teamIds: [selected.teamId] },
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

async function snapshotCounts(
  client: PrismaClient,
  fixtureValue: Fixture,
): Promise<Record<string, number>> {
  const userIds = fixtureValue.userIds;
  const [tasks, recurrences, assignments, history, activity, notifications] =
    await Promise.all([
      client.task.count({ where: { createdById: { in: userIds } } }),
      client.taskRecurrence.count({ where: { createdById: { in: userIds } } }),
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
  return {
    tasks,
    recurrences,
    assignments,
    history,
    activity,
    notifications,
  };
}

async function createFixture(client: PrismaClient): Promise<Fixture> {
  const prefix = `recurrence-privacy-${randomUUID()}`;
  const superAdminId = `${prefix}-super-admin`;
  const adminAId = `${prefix}-admin-a`;
  const adminA2Id = `${prefix}-admin-a2`;
  const memberA1Id = `${prefix}-member-a1`;
  const memberA2Id = `${prefix}-member-a2`;
  const adminBId = `${prefix}-admin-b`;
  const memberB1Id = `${prefix}-member-b1`;
  const userIds = [
    superAdminId,
    adminAId,
    adminA2Id,
    memberA1Id,
    memberA2Id,
    adminBId,
    memberB1Id,
  ];

  await client.user.createMany({
    data: [
      user(superAdminId, UserRole.SUPER_ADMIN),
      user(adminAId, UserRole.ADMIN),
      user(adminA2Id, UserRole.ADMIN),
      user(memberA1Id, UserRole.MEMBER),
      user(memberA2Id, UserRole.MEMBER),
      user(adminBId, UserRole.ADMIN),
      user(memberB1Id, UserRole.MEMBER),
    ],
  });

  const teamA = await client.team.create({
    data: {
      id: `${prefix}-team-a`,
      name: `Recurrence privacy A ${prefix}`,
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
      name: `Recurrence privacy B ${prefix}`,
      adminId: adminBId,
      members: { create: [{ memberId: memberB1Id }] },
    },
    select: { id: true, publicId: true },
  });

  const seriesA = await createSeries(client, {
    title: seriesATitle,
    scope: TaskScope.TEAM,
    teamId: teamA.id,
    createdById: adminAId,
    defaultResponsibleUserId: memberA1Id,
    referenceSuffix: 'A',
  });
  const seriesB = await createSeries(client, {
    title: seriesBTitle,
    scope: TaskScope.TEAM,
    teamId: teamB.id,
    createdById: adminBId,
    defaultResponsibleUserId: memberB1Id,
    referenceSuffix: 'B',
  });
  const globalSeries = await createSeries(client, {
    title: globalSeriesTitle,
    scope: TaskScope.GLOBAL,
    teamId: null,
    createdById: superAdminId,
    defaultResponsibleUserId: memberA1Id,
    referenceSuffix: 'G',
    broadcastAll: true,
  });

  const memberATaskIds: string[] = [];
  for (const index of [1, 2]) {
    const task = await createOccurrence(client, {
      id: `${prefix}-task-a1-${index}`,
      referenceCode: `${prefix}-TASK-A1-${index}`,
      title: `${seriesATitle} occurrence ${index}`,
      scope: TaskScope.TEAM,
      teamId: teamA.id,
      createdById: adminAId,
      responsibleUserId: memberA1Id,
      assignedById: adminAId,
      recurrenceId: seriesA.id,
      occurrenceKey: `2026-11-0${index}`,
    });
    memberATaskIds.push(task.publicId);
  }

  const memberA2Task = await createOccurrence(client, {
    id: `${prefix}-task-a2`,
    referenceCode: `${seriesA.publicId}-A2`,
    title: `${seriesATitle} occurrence 3`,
    scope: TaskScope.TEAM,
    teamId: teamA.id,
    createdById: adminAId,
    responsibleUserId: memberA2Id,
    assignedById: adminAId,
    recurrenceId: seriesA.id,
    occurrenceKey: '2026-11-03',
  });

  await createOccurrence(client, {
    id: `${prefix}-task-b1`,
    referenceCode: `${prefix}-TASK-B1`,
    title: `${seriesBTitle} occurrence 1`,
    scope: TaskScope.TEAM,
    teamId: teamB.id,
    createdById: adminBId,
    responsibleUserId: memberB1Id,
    assignedById: adminBId,
    recurrenceId: seriesB.id,
    occurrenceKey: '2026-11-01',
  });

  await createOccurrence(client, {
    id: `${prefix}-task-global`,
    referenceCode: `${prefix}-TASK-G1`,
    title: `${globalSeriesTitle} occurrence 1`,
    scope: TaskScope.GLOBAL,
    teamId: null,
    createdById: superAdminId,
    responsibleUserId: memberA1Id,
    assignedById: superAdminId,
    recurrenceId: globalSeries.id,
    occurrenceKey: '2026-11-01',
  });

  return {
    superAdminId,
    adminAId,
    adminA2Id,
    memberA1Id,
    memberA2Id,
    adminBId,
    memberB1Id,
    teamAId: teamA.id,
    teamAPublicId: teamA.publicId,
    teamBId: teamB.id,
    seriesAPublicId: seriesA.publicId,
    seriesBPublicId: seriesB.publicId,
    globalSeriesPublicId: globalSeries.publicId,
    memberATaskIds,
    memberA2TaskId: memberA2Task.publicId,
    userIds,
  };
}

async function createSeries(
  client: PrismaClient,
  input: {
    title: string;
    scope: TaskScope;
    teamId: string | null;
    createdById: string;
    defaultResponsibleUserId: string;
    referenceSuffix: string;
    broadcastAll?: boolean;
  },
): Promise<{ id: string; publicId: string }> {
  return client.taskRecurrence.create({
    data: {
      frequency: TaskRecurrenceFrequency.MONTHLY,
      scope: input.scope,
      teamId: input.teamId,
      createdById: input.createdById,
      defaultResponsibleUserId: input.defaultResponsibleUserId,
      title: input.title,
      priority: TaskPriority.MEDIUM,
      anchorDueAt: new Date('2026-10-05T03:00:00.000Z'),
      anchorLocalDay: 5,
      anchorLocalWeekday: null,
      anchorLocalTime: '09:00:00',
      nextOccurrenceAt: new Date('2026-11-05T03:00:00.000Z'),
      reminderLeadMinutes: 1_440,
      isActive: true,
      broadcastAll: input.broadcastAll ?? false,
      distributionLeadMinutes: input.broadcastAll ? 120 : null,
    },
    select: { id: true, publicId: true },
  });
}

async function createOccurrence(
  client: PrismaClient,
  input: {
    id: string;
    referenceCode: string;
    title: string;
    scope: TaskScope;
    teamId: string | null;
    createdById: string;
    responsibleUserId: string;
    assignedById: string;
    recurrenceId: string;
    occurrenceKey: string;
  },
): Promise<{ id: string; publicId: string }> {
  return client.task.create({
    data: {
      id: input.id,
      referenceCode: input.referenceCode,
      title: input.title,
      scope: input.scope,
      status: TaskStatus.ASSIGNED,
      completionMode: TaskCompletionMode.DIRECT,
      dueAt: new Date(`${input.occurrenceKey}T03:00:00.000Z`),
      occurrenceKey: input.occurrenceKey,
      recurrenceId: input.recurrenceId,
      teamId: input.teamId,
      createdById: input.createdById,
      assignments: {
        create: {
          responsibleUserId: input.responsibleUserId,
          assignedById: input.assignedById,
        },
      },
    },
    select: { id: true, publicId: true },
  });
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
    where: { id: { startsWith: 'recurrence-privacy-' } },
    select: { id: true },
  });
  const userIds = users.map(({ id }) => id);
  if (userIds.length === 0) return;

  const teams = await client.team.findMany({
    where: { adminId: { in: userIds } },
    select: { id: true },
  });
  const teamIds = teams.map(({ id }) => id);

  await client.notification.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { receiverId: { in: userIds } }],
    },
  });
  await client.activityLog.deleteMany({
    where: { actorId: { in: userIds } },
  });
  await client.task.deleteMany({ where: { createdById: { in: userIds } } });
  await client.taskRecurrence.deleteMany({
    where: { createdById: { in: userIds } },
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
  if (!value) throw new Error('Recurrence privacy fixture was not initialized');
  return value;
}

function requireService(
  value: TaskRecurrenceService | undefined,
): TaskRecurrenceService {
  if (!value) throw new Error('TaskRecurrenceService was not initialized');
  return value;
}
