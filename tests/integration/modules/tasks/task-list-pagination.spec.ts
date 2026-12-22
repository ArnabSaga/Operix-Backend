import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';

import {
  TaskBatchRecipientMode,
  TaskBatchScope,
  TaskCompletionMode,
  TaskPriority,
  TaskRecurrenceFrequency,
  TaskScope,
  TaskStatus,
  UserRole,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import {
  signInAs,
  type SessionClient,
} from '../../../support/auth/session-client';
import {
  cleanupWorkflowFixtures,
  configureWorkflowTestEnvironment,
  seedWorkflowAccounts,
  type SeededAccount,
} from '../../../support/fixtures/r1-workflow.fixture';
import { createTestApplication } from '../../../support/server/create-test-application';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
jestApi.setTimeout(240_000);

interface Accounts {
  superAdmin: SeededAccount;
  adminA: SeededAccount;
  adminB: SeededAccount;
  memberA1: SeededAccount;
  memberA2: SeededAccount;
  memberB: SeededAccount;
}

interface TaskRow {
  id: string;
  referenceCode: string;
  title: string;
  status: string;
  priority: string;
  scope: string;
  dueAt: string | null;
  batchId: string | null;
  team: { name: string } | null;
  responsible: { id: string; name: string } | null;
}

interface TaskListBody {
  data: TaskRow[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

const defaultListQuery = (tag: string): Record<string, string | number> => ({
  q: tag,
  sort: 'CREATED_AT_DESC',
});

describe('TASK-PAGINATION-F1 Task list server pagination', () => {
  const tag = randomUUID().slice(0, 12);
  const deltaTag = randomUUID().slice(0, 8);
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let accounts: Accounts | undefined;
  let clients: {
    superAdmin: SessionClient;
    adminA: SessionClient;
    adminB: SessionClient;
    memberA1: SessionClient;
    memberA2: SessionClient;
    memberB: SessionClient;
  };
  let teamAId: string;
  let teamAPublicId: string;
  let teamBPublicId: string;
  let batchPublicId: string;
  let taskRefs: string[];
  let taskPublicIds: string[];

  beforeAll(async () => {
    const databaseUrl = configureWorkflowTestEnvironment();
    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );
    await cleanupWorkflowFixtures(prisma, tag);

    const seedAuth = createOperixSeedAuth({
      prisma,
      baseUrl: process.env.BETTER_AUTH_URL!,
      secret: process.env.BETTER_AUTH_SECRET!,
    });
    accounts = (await seedWorkflowAccounts(prisma, seedAuth, tag, {
      superAdmin: { role: UserRole.SUPER_ADMIN },
      adminA: { role: UserRole.ADMIN },
      adminB: { role: UserRole.ADMIN },
      memberA1: { role: UserRole.MEMBER },
      memberA2: { role: UserRole.MEMBER },
      memberB: { role: UserRole.MEMBER },
    })) as unknown as Accounts;

    const teamA = await prisma.team.create({
      data: {
        name: `R1 Task Team A -${tag}`,
        adminId: accounts.adminA.id,
        members: {
          create: [
            { memberId: accounts.memberA1.id },
            { memberId: accounts.memberA2.id },
          ],
        },
      },
      select: { id: true, publicId: true },
    });
    teamAId = teamA.id;
    teamAPublicId = teamA.publicId;

    const teamB = await prisma.team.create({
      data: {
        name: `R1 Task Team B -${tag}`,
        adminId: accounts.adminB.id,
        members: { create: { memberId: accounts.memberB.id } },
      },
      select: { id: true, publicId: true },
    });
    teamBPublicId = teamB.publicId;

    const batch = await prisma.taskBatch.create({
      data: {
        createdById: accounts.adminA.id,
        recipientCount: 6,
        scope: TaskBatchScope.TEAM,
        recipientMode: TaskBatchRecipientMode.EVERYONE,
        teamId: teamA.id,
      },
      select: { id: true, publicId: true },
    });
    batchPublicId = batch.publicId;

    const future = new Date(Date.now() + 86_400_000);
    const recurrence = await prisma.taskRecurrence.create({
      data: {
        frequency: TaskRecurrenceFrequency.WEEKLY,
        scope: TaskScope.TEAM,
        createdById: accounts.adminA.id,
        defaultResponsibleUserId: accounts.memberA1.id,
        teamId: teamA.id,
        title: `Recurring ${tag}`,
        anchorDueAt: future,
        anchorLocalTime: '10:00:00',
        nextOccurrenceAt: new Date(future.getTime() + 604_800_000),
      },
      select: { id: true },
    });

    const baseTime = new Date('2026-01-01T09:00:00.000Z').getTime();
    const past = new Date(Date.now() - 3_600_000);
    const soon = new Date(Date.now() + 3_600_000);
    const later = new Date(Date.now() + 7_200_000);
    taskRefs = [];
    taskPublicIds = [];

    for (let index = 0; index < 48; index += 1) {
      const padded = String(index).padStart(2, '0');
      const referenceCode = `PAG-${tag}-${padded}`;
      const status =
        index === 0
          ? TaskStatus.COMPLETED
          : index === 1
            ? TaskStatus.CANCELLED
            : index === 2 || index === 3
              ? TaskStatus.IN_PROGRESS
              : index === 4 || index >= 20
                ? TaskStatus.PENDING
                : index <= 9
                  ? TaskStatus.COMPLETED
                  : index <= 13
                    ? TaskStatus.IN_PROGRESS
                    : TaskStatus.ASSIGNED;
      const dueAt =
        index === 0 || index === 1
          ? new Date(Date.now() + 86_400_000)
          : index === 2
            ? past
            : index === 3
              ? soon
              : index === 4
                ? later
                : null;
      const assignedUserId =
        index < 12
          ? accounts.memberA1.id
          : index < 20
            ? accounts.memberA2.id
            : null;
      const task = await prisma.task.create({
        data: {
          referenceCode,
          title: `PAGE-${tag}-${padded}${index === 0 ? ` needle-${tag}` : ''}`,
          description: 'Synthetic pagination fixture',
          priority: index % 2 === 0 ? TaskPriority.HIGH : TaskPriority.MEDIUM,
          status,
          scope: TaskScope.TEAM,
          teamId: teamA.id,
          createdById: accounts.adminA.id,
          completionMode: TaskCompletionMode.DIRECT,
          dueAt,
          batchId: index >= 10 && index <= 15 ? batch.id : null,
          recurrenceId: index === 16 || index === 17 ? recurrence.id : null,
          occurrenceKey:
            index === 16 ? '2026-01-01' : index === 17 ? '2026-01-02' : null,
          createdAt: new Date(baseTime + index * 60_000),
        },
        select: { id: true, publicId: true },
      });
      if (assignedUserId) {
        await prisma.taskAssignment.create({
          data: {
            taskId: task.id,
            responsibleUserId: assignedUserId,
            assignedById: accounts.adminA.id,
          },
        });
      }
      taskRefs.push(referenceCode);
      taskPublicIds.push(task.publicId);
    }

    for (let index = 0; index < 3; index += 1) {
      const task = await prisma.task.create({
        data: {
          referenceCode: `TMB-${tag}-${index}`,
          title: `TEAM-B-${tag}-${index}`,
          status: TaskStatus.ASSIGNED,
          scope: TaskScope.TEAM,
          teamId: teamB.id,
          createdById: accounts.adminB.id,
          completionMode: TaskCompletionMode.DIRECT,
        },
        select: { id: true },
      });
      await prisma.taskAssignment.create({
        data: {
          taskId: task.id,
          responsibleUserId: accounts.memberB.id,
          assignedById: accounts.adminB.id,
        },
      });
    }

    app = await createTestApplication();
    const server = app.getHttpServer();
    clients = {
      superAdmin: await signInAs(server, {
        email: accounts.superAdmin.email,
        password: accounts.superAdmin.password,
      }),
      adminA: await signInAs(server, {
        email: accounts.adminA.email,
        password: accounts.adminA.password,
      }),
      adminB: await signInAs(server, {
        email: accounts.adminB.email,
        password: accounts.adminB.password,
      }),
      memberA1: await signInAs(server, {
        email: accounts.memberA1.email,
        password: accounts.memberA1.password,
      }),
      memberA2: await signInAs(server, {
        email: accounts.memberA2.email,
        password: accounts.memberA2.password,
      }),
      memberB: await signInAs(server, {
        email: accounts.memberB.email,
        password: accounts.memberB.password,
      }),
    };
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    if (prisma) {
      await cleanupWorkflowFixtures(prisma, tag);
      await prisma.onModuleDestroy();
    }
  }, 120_000);

  async function listAs(
    client: SessionClient,
    query: Record<string, string | number>,
  ): Promise<TaskListBody> {
    const response = await client.get('/api/v1/tasks').query(query).expect(200);
    return response.body as TaskListBody;
  }

  it('paginates the authorized dataset with accurate metadata and page sizes', async () => {
    const first = await listAs(clients.adminA, {
      ...defaultListQuery(tag),
      page: 1,
      limit: 10,
    });
    expect(first.data).toHaveLength(10);
    expect(first.meta).toEqual({
      page: 1,
      limit: 10,
      total: 48,
      totalPages: 5,
    });
    expect(first.data[0]?.referenceCode).toBe(`PAG-${tag}-47`);

    const last = await listAs(clients.adminA, {
      ...defaultListQuery(tag),
      page: 5,
      limit: 10,
    });
    expect(last.data).toHaveLength(8);
    expect(last.meta).toEqual({
      page: 5,
      limit: 10,
      total: 48,
      totalPages: 5,
    });
    expect(last.data.at(-1)?.referenceCode).toBe(`PAG-${tag}-00`);

    const beyond = await listAs(clients.adminA, {
      ...defaultListQuery(tag),
      page: 6,
      limit: 10,
    });
    expect(beyond.data).toHaveLength(0);
    expect(beyond.meta).toEqual({
      page: 6,
      limit: 10,
      total: 48,
      totalPages: 5,
    });

    const twenty = await listAs(clients.adminA, {
      ...defaultListQuery(tag),
      page: 1,
      limit: 20,
    });
    expect(twenty.data).toHaveLength(20);
    expect(twenty.meta.totalPages).toBe(3);

    const fifty = await listAs(clients.adminA, {
      ...defaultListQuery(tag),
      page: 1,
      limit: 50,
    });
    expect(fifty.data).toHaveLength(48);
    expect(fifty.meta.totalPages).toBe(1);
  });

  it('applies search and status filters across the full authorized dataset before pagination', async () => {
    const searched = await listAs(clients.adminA, {
      q: `needle-${tag}`,
      page: 1,
      limit: 10,
    });
    expect(searched.meta).toMatchObject({ total: 1, totalPages: 1 });
    expect(searched.data.map((row) => row.referenceCode)).toEqual([
      `PAG-${tag}-00`,
    ]);

    const completed = await listAs(clients.adminA, {
      q: tag,
      status: TaskStatus.COMPLETED,
      page: 1,
      limit: 10,
    });
    expect(completed.meta).toMatchObject({ total: 6, totalPages: 1 });
    expect(
      completed.data.every((row) => row.status === TaskStatus.COMPLETED),
    ).toBe(true);

    const inProgress = await listAs(clients.adminA, {
      q: tag,
      status: TaskStatus.IN_PROGRESS,
      page: 1,
      limit: 10,
    });
    expect(inProgress.meta).toMatchObject({ total: 6, totalPages: 1 });
    expect(
      inProgress.data.every((row) => row.status === TaskStatus.IN_PROGRESS),
    ).toBe(true);

    const pending = await listAs(clients.adminA, {
      q: tag,
      status: TaskStatus.PENDING,
      page: 3,
      limit: 10,
    });
    expect(pending.meta).toMatchObject({
      page: 3,
      limit: 10,
      total: 29,
      totalPages: 3,
    });
    expect(pending.data).toHaveLength(9);
    expect(pending.data.every((row) => row.status === TaskStatus.PENDING)).toBe(
      true,
    );
  });

  it('enforces Team filters and role isolation without leaking unauthorized Tasks or totals', async () => {
    const foreignForAdmin = await listAs(clients.adminA, {
      ...defaultListQuery(tag),
      teamId: teamBPublicId,
    });
    expect(foreignForAdmin.meta.total).toBe(0);
    expect(foreignForAdmin.data).toEqual([]);

    const foreignForMember = await listAs(clients.memberA1, {
      ...defaultListQuery(tag),
      teamId: teamBPublicId,
    });
    expect(foreignForMember.meta.total).toBe(0);
    expect(foreignForMember.data).toEqual([]);

    const foreignForAdminB = await listAs(clients.adminB, {
      ...defaultListQuery(tag),
      teamId: teamAPublicId,
    });
    expect(foreignForAdminB.meta.total).toBe(0);
    expect(foreignForAdminB.data).toEqual([]);

    const superAdminTeamB = await listAs(clients.superAdmin, {
      ...defaultListQuery(tag),
      teamId: teamBPublicId,
    });
    expect(superAdminTeamB.meta.total).toBe(3);
    expect(superAdminTeamB.data).toHaveLength(3);

    const superAdminAll = await listAs(clients.superAdmin, {
      ...defaultListQuery(tag),
    });
    expect(superAdminAll.meta.total).toBe(51);

    const memberA1First = await listAs(clients.memberA1, {
      ...defaultListQuery(tag),
      page: 1,
      limit: 10,
    });
    expect(memberA1First.meta).toMatchObject({
      total: 12,
      totalPages: 2,
    });
    expect(memberA1First.data).toHaveLength(10);
    const memberA1Second = await listAs(clients.memberA1, {
      ...defaultListQuery(tag),
      page: 2,
      limit: 10,
    });
    expect(memberA1Second.data).toHaveLength(2);
    const memberA1Refs = [...memberA1First.data, ...memberA1Second.data].map(
      (row) => row.referenceCode,
    );
    expect(memberA1Refs.sort()).toEqual(taskRefs.slice(0, 12).sort());

    const memberA2 = await listAs(clients.memberA2, {
      ...defaultListQuery(tag),
      page: 1,
      limit: 10,
      sort: 'CREATED_AT_ASC',
    });
    expect(memberA2.meta).toMatchObject({ total: 8, totalPages: 1 });
    expect(memberA2.data).toHaveLength(8);
    expect(
      memberA2.data.every((row) => row.referenceCode.startsWith(`PAG-${tag}`)),
    ).toBe(true);

    const memberB = await listAs(clients.memberB, {
      ...defaultListQuery(tag),
      page: 1,
      limit: 10,
    });
    expect(memberB.meta).toMatchObject({ total: 3, totalPages: 1 });
    expect(memberB.data).toHaveLength(3);
    expect(
      memberB.data.some((row) => row.referenceCode.startsWith(`PAG-${tag}`)),
    ).toBe(false);
  });

  it('sorts consistently across pages with a stable tie-breaker', async () => {
    const allAtOnce = await listAs(clients.adminA, {
      q: tag,
      sort: 'DUE_AT_ASC',
      page: 1,
      limit: 50,
    });
    const collected: TaskRow[] = [];
    for (let page = 1; page <= 5; page += 1) {
      const response = await listAs(clients.adminA, {
        q: tag,
        sort: 'DUE_AT_ASC',
        page,
        limit: 10,
      });
      collected.push(...response.data);
    }
    expect(collected).toHaveLength(48);
    expect(new Set(collected.map((row) => row.id)).size).toBe(48);
    expect(collected.map((row) => row.referenceCode)).toEqual(
      allAtOnce.data.map((row) => row.referenceCode),
    );

    const defaultAll = await listAs(clients.adminA, {
      ...defaultListQuery(tag),
      page: 1,
      limit: 50,
    });
    const defaultCollected: TaskRow[] = [];
    for (let page = 1; page <= 5; page += 1) {
      const response = await listAs(clients.adminA, {
        ...defaultListQuery(tag),
        page,
        limit: 10,
      });
      defaultCollected.push(...response.data);
    }
    expect(defaultCollected.map((row) => row.referenceCode)).toEqual(
      defaultAll.data.map((row) => row.referenceCode),
    );
  });

  it('preserves bulk and recurring child Tasks across pages without deduplication', async () => {
    const collected: TaskRow[] = [];
    for (let page = 1; page <= 5; page += 1) {
      const response = await listAs(clients.adminA, {
        ...defaultListQuery(tag),
        page,
        limit: 10,
      });
      collected.push(...response.data);
    }

    expect(collected).toHaveLength(48);
    expect(new Set(collected.map((row) => row.id)).size).toBe(48);
    expect(new Set(collected.map((row) => row.id))).toEqual(
      new Set(taskPublicIds),
    );

    const bulkChildren = collected.filter(
      (row) =>
        row.referenceCode >= `PAG-${tag}-10` &&
        row.referenceCode <= `PAG-${tag}-15`,
    );
    expect(bulkChildren).toHaveLength(6);
    expect(bulkChildren.every((row) => row.batchId === batchPublicId)).toBe(
      true,
    );

    const recurringChildren = collected.filter(
      (row) =>
        row.referenceCode === `PAG-${tag}-16` ||
        row.referenceCode === `PAG-${tag}-17`,
    );
    expect(recurringChildren).toHaveLength(2);
  });

  it('filters upcoming deadlines without deriving them from the current page', async () => {
    const upcoming = await listAs(clients.adminA, {
      q: tag,
      upcoming: 'true',
      sort: 'DUE_AT_ASC',
      page: 1,
      limit: 10,
    });
    expect(upcoming.meta).toMatchObject({ total: 2, totalPages: 1 });
    expect(upcoming.data.map((row) => row.referenceCode)).toEqual([
      `PAG-${tag}-03`,
      `PAG-${tag}-04`,
    ]);
    expect(
      upcoming.data.every(
        (row) =>
          row.dueAt !== null &&
          Date.parse(row.dueAt) >= Date.now() &&
          row.status !== TaskStatus.COMPLETED &&
          row.status !== TaskStatus.CANCELLED,
      ),
    ).toBe(true);

    const memberA2Upcoming = await listAs(clients.memberA2, {
      q: tag,
      upcoming: 'true',
      sort: 'DUE_AT_ASC',
      page: 1,
      limit: 10,
    });
    expect(memberA2Upcoming.meta.total).toBe(0);
    expect(memberA2Upcoming.data).toEqual([]);
  });

  it('keeps page counts correct when the filtered list shrinks', async () => {
    for (let index = 0; index < 3; index += 1) {
      await prisma!.task.create({
        data: {
          referenceCode: `DLT-${deltaTag}-${index}`,
          title: `DELTA-${deltaTag}-${index}`,
          status: TaskStatus.PENDING,
          scope: TaskScope.TEAM,
          teamId: teamAId,
          createdById: accounts!.adminA.id,
          completionMode: TaskCompletionMode.DIRECT,
        },
      });
    }

    const before = await listAs(clients.adminA, {
      q: deltaTag,
      page: 2,
      limit: 2,
    });
    expect(before.meta).toMatchObject({ total: 3, totalPages: 2 });
    expect(before.data).toHaveLength(1);

    await prisma!.task.updateMany({
      where: { referenceCode: `DLT-${deltaTag}-0` },
      data: { status: TaskStatus.COMPLETED },
    });

    const after = await listAs(clients.adminA, {
      q: deltaTag,
      status: TaskStatus.PENDING,
      page: 1,
      limit: 2,
    });
    expect(after.meta).toMatchObject({
      page: 1,
      limit: 2,
      total: 2,
      totalPages: 1,
    });
    expect(after.data).toHaveLength(2);
  });

  it('validates page inputs and keeps bounded pagination normalization', async () => {
    await clients.adminA
      .get('/api/v1/tasks')
      .query({ page: 'abc' })
      .expect(400);
    await clients.adminA
      .get('/api/v1/tasks')
      .query({ limit: 'abc' })
      .expect(400);
    await clients.adminA
      .get('/api/v1/tasks')
      .query({ upcoming: 'soon' })
      .expect(400);

    const low = await listAs(clients.adminA, { page: 0, limit: 0 });
    expect(low.meta).toMatchObject({ page: 1, limit: 20 });

    const capped = await listAs(clients.adminA, { limit: 500 });
    expect(capped.meta.limit).toBe(100);
  });
});
