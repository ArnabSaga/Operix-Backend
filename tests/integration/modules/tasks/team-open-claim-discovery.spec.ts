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
import { TaskService } from '../../../../src/modules/task/task.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import type { MailService } from '../../../../src/shared/mail/mail.service';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

interface Fixture {
  prefix: string;
  chiefId: string;
  adminAId: string;
  adminBId: string;
  memberA1Id: string;
  memberA2Id: string;
  memberBId: string;
  teamlessId: string;
  teamAId: string;
  teamBId: string;
  userIds: string[];
}

interface Rejection {
  status: number;
  code: string | undefined;
}

describe('TEAM Open Claim discovery', () => {
  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;
  let service: TaskService | undefined;

  beforeAll(async () => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
    await cleanup(requirePrisma());
  }, 60_000);

  beforeEach(async () => {
    const client = requirePrisma();
    fixture = await createFixture(client);
    service = new TaskService(
      client as unknown as PrismaService,
      {
        sendTaskAssignedEmail: () => Promise.resolve(),
      } as unknown as MailService,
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

  it('lets every current Team Member discover own-Team Open Claim work', async () => {
    const testFixture = requireFixture();
    const teamTask = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'TEAM-A-OPEN',
    });
    const globalTask = await createTask({
      scope: TaskScope.GLOBAL,
      allowSelfClaim: true,
      suffix: 'GLOBAL-OPEN',
    });

    for (const memberId of [testFixture.memberA1Id, testFixture.memberA2Id]) {
      const view = await availableFor(memberViewer(testFixture, memberId));
      expect(codesOf(view)).toEqual(
        expect.arrayContaining([
          teamTask.referenceCode,
          globalTask.referenceCode,
        ]),
      );
      expect(view.meta.total).toBe(2);
    }

    const foreign = await availableFor(
      memberViewer(testFixture, testFixture.memberBId),
    );
    expect(codesOf(foreign)).toEqual([globalTask.referenceCode]);

    const teamless = await availableFor(
      memberViewer(testFixture, testFixture.teamlessId),
    );
    expect(codesOf(teamless)).toEqual([globalTask.referenceCode]);
  }, 60_000);

  it('keeps ADMIN Available GLOBAL-only', async () => {
    const testFixture = requireFixture();
    const teamTask = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'TEAM-A-ADMIN-POOL',
    });
    const globalTask = await createTask({
      scope: TaskScope.GLOBAL,
      allowSelfClaim: true,
      suffix: 'GLOBAL-ADMIN-POOL',
    });

    const view = await availableFor(adminViewer(testFixture));

    const codes = codesOf(view);
    expect(codes).toEqual([globalTask.referenceCode]);
    expect(codes).not.toContain(teamTask.referenceCode);
    expect(view.meta.total).toBe(1);
  }, 60_000);

  it('excludes assigned, disabled, recurring and terminal TEAM work', async () => {
    const testFixture = requireFixture();
    const claimable = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'POOL-KEEP',
    });
    const assigned = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'POOL-ASSIGNED',
      status: TaskStatus.ASSIGNED,
    });
    await assignDirectly(
      assigned.id,
      testFixture.memberA2Id,
      testFixture.adminAId,
    );

    const disabled = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: false,
      suffix: 'POOL-DISABLED',
    });
    const completed = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'POOL-COMPLETED',
      status: TaskStatus.COMPLETED,
    });
    const recurrence = await createRecurrence(testFixture);
    const recurring = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'POOL-RECURRING',
      recurrenceId: recurrence.id,
    });
    const individual = await createTask({
      scope: TaskScope.INDIVIDUAL,
      allowSelfClaim: true,
      suffix: 'POOL-INDIVIDUAL',
    });

    const view = await availableFor(
      memberViewer(testFixture, testFixture.memberA1Id),
    );

    const codes = codesOf(view);
    expect(codes).toEqual([claimable.referenceCode]);
    expect(codes).not.toContain(assigned.referenceCode);
    expect(codes).not.toContain(disabled.referenceCode);
    expect(codes).not.toContain(completed.referenceCode);
    expect(codes).not.toContain(recurring.referenceCode);
    expect(codes).not.toContain(individual.referenceCode);
    expect(view.meta.total).toBe(1);

    // An INDIVIDUAL Task is never discoverable, even by its Team's Member.
    expect(
      await rejectRead(
        requireService().getTask(
          memberViewer(testFixture, testFixture.memberA1Id),
          individual.publicId,
          'ORGANIZATION',
        ),
      ),
    ).toMatchObject({ status: 404, code: TASK_ERROR_CODE.TASK_NOT_FOUND });
  }, 60_000);

  it('opens a reduced but sufficient detail page for a discoverable TEAM Task', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'DETAIL-REDUCED',
      completionNote: 'internal completion note',
      reviewerUserId: testFixture.adminAId,
    });

    const detail = await requireService().getTask(
      memberViewer(testFixture, testFixture.memberA1Id),
      task.publicId,
      'ORGANIZATION',
    );

    expect(detail).toMatchObject({
      id: task.publicId,
      status: TaskStatus.PENDING,
      scope: TaskScope.TEAM,
      responsible: null,
      allowSelfClaim: true,
      team: { name: `Open Claim Team A ${testFixture.prefix}` },
    });
    // Decision facts survive.
    expect(detail.title).toBe(`Open Claim DETAIL-REDUCED`);
    expect(detail.priority).toBe(TaskPriority.MEDIUM);
    // Discovery-only redaction: no private operational fields.
    expect(detail.completionNote).toBeNull();
    expect(detail.reminder).toBeNull();
    expect(detail.owner.employeeId).toBeNull();
    expect(detail.reviewer?.employeeId).toBeNull();
    // The stored row is untouched; redaction is a projection only.
    const stored = await requirePrisma().task.findUniqueOrThrow({
      where: { id: task.id },
      select: { completionNote: true },
    });
    expect(stored.completionNote).toBe('internal completion note');
  }, 60_000);

  it('masks foreign, Teamless and non-claimable details', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'DETAIL-MASK',
    });

    for (const outsider of [
      memberViewer(testFixture, testFixture.memberBId),
      memberViewer(testFixture, testFixture.teamlessId),
      adminViewerFor(testFixture, testFixture.adminBId),
    ]) {
      expect(
        await rejectRead(
          requireService().getTask(outsider, task.publicId, 'ORGANIZATION'),
        ),
      ).toMatchObject({ status: 404, code: TASK_ERROR_CODE.TASK_NOT_FOUND });
    }

    // Once assigned to a different Team Member, discovery-only access ends.
    await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberA2Id),
      task.publicId,
    );
    expect(
      await rejectRead(
        requireService().getTask(
          memberViewer(testFixture, testFixture.memberA1Id),
          task.publicId,
          'ORGANIZATION',
        ),
      ),
    ).toMatchObject({ status: 404, code: TASK_ERROR_CODE.TASK_NOT_FOUND });

    const disabled = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: false,
      suffix: 'DETAIL-DISABLED',
    });
    expect(
      await rejectRead(
        requireService().getTask(
          memberViewer(testFixture, testFixture.memberA1Id),
          disabled.publicId,
          'ORGANIZATION',
        ),
      ),
    ).toMatchObject({ status: 404, code: TASK_ERROR_CODE.TASK_NOT_FOUND });

    const recurrence = await createRecurrence(testFixture);
    const recurring = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'DETAIL-RECURRING',
      recurrenceId: recurrence.id,
    });
    expect(
      await rejectRead(
        requireService().getTask(
          memberViewer(testFixture, testFixture.memberA1Id),
          recurring.publicId,
          'ORGANIZATION',
        ),
      ),
    ).toMatchObject({ status: 404, code: TASK_ERROR_CODE.TASK_NOT_FOUND });
  }, 60_000);

  it('never turns discovery into mutation, review or history authority', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'NO-AUTHORITY',
    });
    const viewer = memberViewer(testFixture, testFixture.memberA1Id);

    // Read works.
    await expect(
      requireService().getTask(viewer, task.publicId, 'ORGANIZATION'),
    ).resolves.toMatchObject({ id: task.publicId });

    // Definition editing.
    expect(
      await rejectRead(
        requireService().updateTask(viewer, task.publicId, {
          title: 'Hijacked',
        }),
      ),
    ).toMatchObject({ status: 404, code: TASK_ERROR_CODE.TASK_NOT_FOUND });

    // Assignment management.
    expect(
      await rejectRead(
        requireService().assignTask(viewer, task.publicId, {
          responsibleUserId: await publicIdOf(testFixture.memberA1Id),
        }),
      ),
    ).toMatchObject({ status: 404, code: TASK_ERROR_CODE.TASK_NOT_FOUND });

    // Voluntary release still requires an active assignment.
    expect(
      await rejectRead(requireService().releaseTask(viewer, task.publicId)),
    ).toMatchObject({ status: 404, code: TASK_ERROR_CODE.TASK_NOT_FOUND });

    // Task history is not part of the discovery contract.
    expect(
      await rejectRead(
        requireService().getTaskHistory(
          viewer,
          task.publicId,
          { page: 1, limit: 20 },
          'ORGANIZATION',
        ),
      ),
    ).toMatchObject({ status: 404, code: TASK_ERROR_CODE.TASK_NOT_FOUND });

    const stored = await requirePrisma().task.findUniqueOrThrow({
      where: { id: task.id },
      select: { title: true, status: true, allowSelfClaim: true },
    });
    expect(stored).toEqual({
      title: task.title,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
    });
  }, 60_000);

  it('supports the full claim → release → claim cycle from the Available view', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'CYCLE',
    });

    const first = memberViewer(testFixture, testFixture.memberA1Id);
    const second = memberViewer(testFixture, testFixture.memberA2Id);

    expect(codesOf(await availableFor(first))).toEqual([task.referenceCode]);
    expect(codesOf(await availableFor(second))).toEqual([task.referenceCode]);

    await requireService().claimTask(first, task.publicId);

    expect(codesOf(await availableFor(first))).toEqual([]);
    expect(codesOf(await availableFor(second))).toEqual([]);
    expect(
      await rejectRead(
        requireService().getTask(second, task.publicId, 'ORGANIZATION'),
      ),
    ).toMatchObject({ status: 404 });

    const released = await requireService().releaseTask(first, task.publicId);
    expect(released).toMatchObject({
      id: task.publicId,
      status: TaskStatus.PENDING,
      responsible: null,
    });

    expect(codesOf(await availableFor(second))).toEqual([task.referenceCode]);
    // The releaser can find it again as a discovery candidate.
    await expect(
      requireService().getTask(first, task.publicId, 'ORGANIZATION'),
    ).resolves.toMatchObject({ status: TaskStatus.PENDING });

    await requireService().claimTask(second, task.publicId);

    const stored = await requirePrisma().task.findUniqueOrThrow({
      where: { id: task.id },
      select: {
        status: true,
        assignments: {
          where: { unassignedAt: null },
          select: { responsibleUserId: true },
        },
      },
    });
    expect(stored.status).toBe(TaskStatus.ASSIGNED);
    expect(stored.assignments).toHaveLength(1);
    expect(stored.assignments[0]?.responsibleUserId).toBe(
      testFixture.memberA2Id,
    );
    expect(codesOf(await availableFor(first))).toEqual([]);
  }, 60_000);

  it('drops discovery access after a live Team transfer', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.TEAM,
      teamId: testFixture.teamAId,
      allowSelfClaim: true,
      suffix: 'TRANSFER',
    });
    const viewer = memberViewer(testFixture, testFixture.memberA1Id);
    expect(codesOf(await availableFor(viewer))).toEqual([task.referenceCode]);

    // Move the Member to Team B. The request snapshot still claims Team A; the
    // predicate must follow the database, not the stale client identifier.
    await requirePrisma().teamMember.update({
      where: { memberId: testFixture.memberA1Id },
      data: { teamId: testFixture.teamBId },
    });

    expect(codesOf(await availableFor(viewer))).toEqual([]);
    expect(
      await rejectRead(
        requireService().getTask(viewer, task.publicId, 'ORGANIZATION'),
      ),
    ).toMatchObject({ status: 404, code: TASK_ERROR_CODE.TASK_NOT_FOUND });
  }, 60_000);

  it('paginates and counts the combined pool on the server', async () => {
    const testFixture = requireFixture();
    for (let index = 0; index < 4; index += 1) {
      await createTask({
        scope: TaskScope.TEAM,
        teamId: testFixture.teamAId,
        allowSelfClaim: true,
        suffix: `PAGE-TEAM-${index}`,
      });
    }
    for (let index = 0; index < 3; index += 1) {
      await createTask({
        scope: TaskScope.GLOBAL,
        allowSelfClaim: true,
        suffix: `PAGE-GLOBAL-${index}`,
      });
    }

    const member = memberViewer(testFixture, testFixture.memberA1Id);
    const firstPage = await availableFor(member, 1, 2);
    expect(firstPage.data).toHaveLength(2);
    expect(firstPage.meta).toMatchObject({
      page: 1,
      limit: 2,
      total: 7,
      totalPages: 4,
    });

    const lastPage = await availableFor(member, 4, 2);
    expect(lastPage.data).toHaveLength(1);
    expect(lastPage.meta.total).toBe(7);

    const seen = new Set<string>();
    for (let page = 1; page <= 4; page += 1) {
      const response = await availableFor(member, page, 2);
      for (const code of codesOf(response)) seen.add(code);
    }
    expect(seen.size).toBe(7);

    const teamless = await availableFor(
      memberViewer(testFixture, testFixture.teamlessId),
      1,
      20,
    );
    expect(teamless.meta.total).toBe(3);
    expect(teamless.data.every((row) => row.scope === TaskScope.GLOBAL)).toBe(
      true,
    );

    const admin = await availableFor(adminViewer(testFixture), 1, 20);
    expect(admin.meta.total).toBe(3);
    expect(admin.data.every((row) => row.scope === TaskScope.GLOBAL)).toBe(
      true,
    );

    // Foreign Team Members keep GLOBAL discovery only.
    const foreign = await availableFor(
      memberViewer(testFixture, testFixture.memberBId),
      1,
      20,
    );
    expect(foreign.meta.total).toBe(3);
  }, 60_000);

  function requireFixture(): Fixture {
    if (!fixture) throw new Error('Fixture was not initialized');
    return fixture;
  }

  function requireService(): TaskService {
    if (!service) throw new Error('Service was not initialized');
    return service;
  }

  function requirePrisma(): PrismaClient {
    if (!prisma) throw new Error('Prisma was not initialized');
    return prisma;
  }

  async function availableFor(viewer: OperixViewer, page = 1, limit = 20) {
    return requireService().listTasks(
      viewer,
      {
        claimable: true,
        status: TaskStatus.PENDING,
        page,
        limit,
        q: requireFixture().prefix,
      },
      'ORGANIZATION',
    );
  }

  function codesOf(response: { data: { referenceCode: string }[] }): string[] {
    return response.data.map((row) => row.referenceCode);
  }

  async function createTask(input: {
    suffix: string;
    scope: TaskScope;
    status?: TaskStatus;
    teamId?: string;
    allowSelfClaim?: boolean;
    completionMode?: TaskCompletionMode;
    recurrenceId?: string;
    completionNote?: string;
    reviewerUserId?: string;
  }) {
    const testFixture = requireFixture();
    return requirePrisma().task.create({
      data: {
        referenceCode: `BR1-${testFixture.prefix}-${input.suffix}`,
        title: `Open Claim ${input.suffix}`,
        status: input.status ?? TaskStatus.PENDING,
        scope: input.scope,
        teamId: input.teamId ?? null,
        createdById:
          input.scope === TaskScope.GLOBAL
            ? testFixture.chiefId
            : testFixture.adminAId,
        allowSelfClaim: input.allowSelfClaim ?? false,
        completionMode: input.completionMode ?? TaskCompletionMode.DIRECT,
        recurrenceId: input.recurrenceId ?? null,
        completionNote: input.completionNote ?? null,
        reviewerUserId: input.reviewerUserId ?? null,
        priority: TaskPriority.MEDIUM,
      },
      select: { id: true, publicId: true, referenceCode: true, title: true },
    });
  }

  async function createRecurrence(testFixture: Fixture) {
    return requirePrisma().taskRecurrence.create({
      data: {
        frequency: TaskRecurrenceFrequency.WEEKLY,
        scope: TaskScope.TEAM,
        teamId: testFixture.teamAId,
        createdById: testFixture.adminAId,
        defaultResponsibleUserId: testFixture.memberA1Id,
        title: `Open Claim recurrence ${testFixture.prefix}`,
        anchorDueAt: new Date(Date.now() + 86_400_000),
        anchorLocalTime: '10:00:00',
        nextOccurrenceAt: new Date(Date.now() + 86_400_000),
      },
      select: { id: true },
    });
  }

  async function assignDirectly(
    taskId: string,
    responsibleUserId: string,
    assignedById: string,
  ) {
    await requirePrisma().taskAssignment.create({
      data: { taskId, responsibleUserId, assignedById },
    });
  }

  async function publicIdOf(userId: string): Promise<string> {
    const user = await requirePrisma().user.findUniqueOrThrow({
      where: { id: userId },
      select: { publicId: true },
    });
    return user.publicId;
  }
});

function memberViewer(testFixture: Fixture, userId: string): OperixViewer {
  return {
    userId,
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
    scope: { type: 'MEMBER', teamId: testFixture.teamAId },
  };
}

function adminViewer(testFixture: Fixture): OperixViewer {
  return adminViewerFor(testFixture, testFixture.adminAId);
}

function adminViewerFor(testFixture: Fixture, userId: string): OperixViewer {
  return {
    userId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: {
      type: 'ADMIN',
      teamIds: [
        userId === testFixture.adminBId
          ? testFixture.teamBId
          : testFixture.teamAId,
      ],
    },
  };
}

async function rejectRead(promise: Promise<unknown>): Promise<Rejection> {
  try {
    await promise;
  } catch (error) {
    const exception = error as {
      getStatus: () => number;
      getResponse: () => { code?: string };
    };
    return {
      status: exception.getStatus(),
      code: exception.getResponse().code,
    };
  }
  throw new Error('Expected the read to be rejected.');
}

async function createFixture(client: PrismaClient): Promise<Fixture> {
  const prefix = `open-claim-${randomUUID()}`;
  const chiefId = `${prefix}-chief`;
  const adminAId = `${prefix}-admin-a`;
  const adminBId = `${prefix}-admin-b`;
  const memberA1Id = `${prefix}-member-a1`;
  const memberA2Id = `${prefix}-member-a2`;
  const memberBId = `${prefix}-member-b`;
  const teamlessId = `${prefix}-teamless`;
  const userIds = [
    chiefId,
    adminAId,
    adminBId,
    memberA1Id,
    memberA2Id,
    memberBId,
    teamlessId,
  ];

  await client.user.createMany({
    data: [
      {
        id: chiefId,
        name: chiefId,
        email: `${chiefId}@operix.test`,
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        id: adminAId,
        name: adminAId,
        email: `${adminAId}@operix.test`,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
        employeeId: 'EMP-ADMIN-A',
      },
      {
        id: adminBId,
        name: adminBId,
        email: `${adminBId}@operix.test`,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        id: memberA1Id,
        name: memberA1Id,
        email: `${memberA1Id}@operix.test`,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
      {
        id: memberA2Id,
        name: memberA2Id,
        email: `${memberA2Id}@operix.test`,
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
      {
        id: teamlessId,
        name: teamlessId,
        email: `${teamlessId}@operix.test`,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
    ],
  });

  const teamA = await client.team.create({
    data: {
      name: `Open Claim Team A ${prefix}`,
      adminId: adminAId,
      members: {
        create: [{ memberId: memberA1Id }, { memberId: memberA2Id }],
      },
    },
    select: { id: true },
  });
  const teamB = await client.team.create({
    data: {
      name: `Open Claim Team B ${prefix}`,
      adminId: adminBId,
      members: { create: [{ memberId: memberBId }] },
    },
    select: { id: true },
  });

  return {
    prefix,
    chiefId,
    adminAId,
    adminBId,
    memberA1Id,
    memberA2Id,
    memberBId,
    teamlessId,
    teamAId: teamA.id,
    teamBId: teamB.id,
    userIds,
  };
}

async function cleanup(client: PrismaClient): Promise<void> {
  const users = await client.user.findMany({
    where: { id: { startsWith: 'open-claim-' } },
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
    where: {
      OR: [{ createdById: { in: userIds } }, { teamId: { in: teamIds } }],
    },
    select: { id: true },
  });
  const taskIds = tasks.map(({ id }) => id);
  const recurrences = await client.taskRecurrence.findMany({
    where: {
      OR: [{ createdById: { in: userIds } }, { teamId: { in: teamIds } }],
    },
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
        { entityId: { in: [...taskIds, ...recurrenceIds, ...teamIds] } },
      ],
    },
  });
  await client.taskStatusHistory.deleteMany({
    where: {
      OR: [{ taskId: { in: taskIds } }, { changedById: { in: userIds } }],
    },
  });
  await client.taskAssignment.deleteMany({
    where: {
      OR: [{ taskId: { in: taskIds } }, { responsibleUserId: { in: userIds } }],
    },
  });
  await client.task.deleteMany({ where: { id: { in: taskIds } } });
  await client.taskRecurrence.deleteMany({
    where: { id: { in: recurrenceIds } },
  });
  await client.taskBatch.deleteMany({
    where: { createdById: { in: userIds } },
  });
  await client.taskBatchRecurrence.deleteMany({
    where: { createdById: { in: userIds } },
  });
  await client.teamMember.deleteMany({
    where: { OR: [{ teamId: { in: teamIds } }, { memberId: { in: userIds } }] },
  });
  await client.team.deleteMany({ where: { id: { in: teamIds } } });
  await client.user.deleteMany({ where: { id: { in: userIds } } });
}
