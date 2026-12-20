import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';

import {
  TaskCompletionMode,
  TaskPriority,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { TASK_ERROR_CODE } from '../../../../src/modules/task/task.constant';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { createTestApplication } from '../../../support/server/create-test-application';
import {
  signInAs,
  type SessionClient,
} from '../../../support/auth/session-client';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
jestApi.setTimeout(240_000);

const password = 'integration-password';
const runId = randomUUID();
const tag = runId.slice(0, 8).toUpperCase();

const emails = {
  chief: `br1-discovery-chief-${runId}@operix.test`,
  adminA: `br1-discovery-admin-a-${runId}@operix.test`,
  adminB: `br1-discovery-admin-b-${runId}@operix.test`,
  memberA1: `br1-discovery-member-a1-${runId}@operix.test`,
  memberA2: `br1-discovery-member-a2-${runId}@operix.test`,
  memberB: `br1-discovery-member-b-${runId}@operix.test`,
};

type EmailKey = keyof typeof emails;

interface Fixture {
  userIds: Record<EmailKey, string>;
  teamIds: { teamA: string; teamB: string };
  tasks: { teamCycle: string; globalOpen: string; foreignTeam: string };
}

interface TaskListBody {
  data: {
    referenceCode: string;
    scope: string;
    completionNote: string | null;
  }[];
  meta: { total: number };
}

interface TaskBody {
  id: string;
  status: string;
  scope: string;
  responsible: { id: string } | null;
  completionNote: string | null;
  owner: { employeeId: string | null };
}

interface ErrorBody {
  code: string;
}

const bodyOf = <T>(response: { body: unknown }): T => response.body as T;

describe('TEAM Open Claim discovery HTTP contract', () => {
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let fixture: Fixture | undefined;
  const clients: Partial<Record<EmailKey, SessionClient>> = {};

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();
    process.env.NODE_ENV = 'test';
    process.env.PORT = '3000';
    process.env.DATABASE_URL = databaseUrl;
    process.env.FRONTEND_URL = 'http://localhost:3001';
    process.env.FRONTEND_APP_URL = 'http://localhost:3001';
    process.env.SWAGGER_ENABLED = 'false';
    process.env.SMTP_ENABLED = 'false';
    process.env.BETTER_AUTH_SECRET = 'test-secret-that-is-long-enough-for-auth';
    process.env.BETTER_AUTH_URL = 'http://localhost:3000';
    process.env.OPERIX_BUSINESS_TIMEZONE = 'Asia/Dhaka';

    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );

    const seedAuth = createOperixSeedAuth({
      prisma,
      baseUrl: process.env.BETTER_AUTH_URL,
      secret: process.env.BETTER_AUTH_SECRET,
    });

    await cleanupDiscoveryFixtures(prisma);

    await Promise.all(
      (Object.keys(emails) as EmailKey[]).map((key) =>
        seedAuth.api.signUpEmail({
          body: { email: emails[key], password, name: `BR1 ${key}` },
        }),
      ),
    );

    const users = await prisma.user.findMany({
      where: { email: { in: Object.values(emails) } },
      select: { id: true, email: true },
    });
    const userFor = (email: string) => {
      const user = users.find((candidate) => candidate.email === email);
      if (!user) throw new Error(`Missing seeded user ${email}`);
      return user;
    };

    const userIds = {
      chief: userFor(emails.chief).id,
      adminA: userFor(emails.adminA).id,
      adminB: userFor(emails.adminB).id,
      memberA1: userFor(emails.memberA1).id,
      memberA2: userFor(emails.memberA2).id,
      memberB: userFor(emails.memberB).id,
    };

    await prisma.$transaction([
      prisma.user.update({
        where: { id: userIds.chief },
        data: { role: UserRole.SUPER_ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.adminA },
        data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.adminB },
        data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.memberA1 },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.memberA2 },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.memberB },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
    ]);

    const teamA = await prisma.team.create({
      data: {
        name: `BR1 Discovery Team A ${tag}`,
        adminId: userIds.adminA,
        members: {
          create: [
            { memberId: userIds.memberA1 },
            { memberId: userIds.memberA2 },
          ],
        },
      },
      select: { id: true },
    });
    const teamB = await prisma.team.create({
      data: {
        name: `BR1 Discovery Team B ${tag}`,
        adminId: userIds.adminB,
        members: { create: [{ memberId: userIds.memberB }] },
      },
      select: { id: true },
    });

    const createTask = (input: {
      suffix: string;
      scope: TaskScope;
      teamId?: string;
      createdById: string;
      completionNote?: string;
    }) =>
      prisma!.task.create({
        data: {
          referenceCode: `BR1-${tag}-${input.suffix}`,
          title: `BR1 ${input.suffix} ${tag}`,
          priority: TaskPriority.MEDIUM,
          status: TaskStatus.PENDING,
          scope: input.scope,
          teamId: input.teamId ?? null,
          createdById: input.createdById,
          allowSelfClaim: true,
          completionMode: TaskCompletionMode.DIRECT,
          completionNote: input.completionNote ?? null,
        },
        select: { publicId: true },
      });

    const teamCycle = await createTask({
      suffix: 'TEAM-CYCLE',
      scope: TaskScope.TEAM,
      teamId: teamA.id,
      createdById: userIds.adminA,
      completionNote: 'internal team note',
    });
    const globalOpen = await createTask({
      suffix: 'GLOBAL-OPEN',
      scope: TaskScope.GLOBAL,
      createdById: userIds.chief,
    });
    const foreignTeam = await createTask({
      suffix: 'FOREIGN-TEAM',
      scope: TaskScope.TEAM,
      teamId: teamB.id,
      createdById: userIds.adminB,
    });

    fixture = {
      userIds,
      teamIds: { teamA: teamA.id, teamB: teamB.id },
      tasks: {
        teamCycle: teamCycle.publicId,
        globalOpen: globalOpen.publicId,
        foreignTeam: foreignTeam.publicId,
      },
    };

    app = await createTestApplication();
    for (const key of Object.keys(emails) as EmailKey[]) {
      clients[key] = await signInAs(app.getHttpServer(), {
        email: emails[key],
        password,
      });
    }
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    if (prisma) {
      await cleanupDiscoveryFixtures(prisma);
      await prisma.onModuleDestroy();
    }
  }, 180_000);

  it('lists own-Team TEAM Open Claims with GLOBAL work and keeps ADMIN GLOBAL-only', async () => {
    const member = await available(`/api/v1/tasks`, 'memberA1');
    const memberCodes = member.data.map((row) => row.referenceCode);
    expect(memberCodes).toEqual(
      expect.arrayContaining([
        `BR1-${tag}-TEAM-CYCLE`,
        `BR1-${tag}-GLOBAL-OPEN`,
      ]),
    );
    expect(memberCodes).not.toContain(`BR1-${tag}-FOREIGN-TEAM`);
    expect(member.meta.total).toBe(2);

    const foreignTeamMember = await available(`/api/v1/tasks`, 'memberB');
    const foreignCodes = foreignTeamMember.data.map((row) => row.referenceCode);
    // Team B's Member sees their own Team's Open Claim plus GLOBAL work, never
    // Team A's.
    expect(foreignCodes).toEqual(
      expect.arrayContaining([
        `BR1-${tag}-GLOBAL-OPEN`,
        `BR1-${tag}-FOREIGN-TEAM`,
      ]),
    );
    expect(foreignCodes).not.toContain(`BR1-${tag}-TEAM-CYCLE`);
    expect(foreignTeamMember.meta.total).toBe(2);

    const admin = await available(`/api/v1/tasks`, 'adminA');
    expect(admin.data.map((row) => row.referenceCode)).toEqual([
      `BR1-${tag}-GLOBAL-OPEN`,
    ]);
    expect(admin.data[0]?.scope).toBe(TaskScope.GLOBAL);
  });

  it('opens a reduced own-Team detail and masks the foreign Team', async () => {
    const testFixture = requireFixture();

    const detail = await requireClient('memberA1')
      .get(`/api/v1/tasks/${testFixture.tasks.teamCycle}`)
      .expect(200);

    expect(bodyOf<TaskBody>(detail)).toMatchObject({
      id: testFixture.tasks.teamCycle,
      status: TaskStatus.PENDING,
      scope: TaskScope.TEAM,
      responsible: null,
      completionNote: null,
      owner: { employeeId: null },
    });

    await requireClient('memberB')
      .get(`/api/v1/tasks/${testFixture.tasks.teamCycle}`)
      .expect(404)
      .expect((response) => {
        expect(bodyOf<ErrorBody>(response).code).toBe(
          TASK_ERROR_CODE.TASK_NOT_FOUND,
        );
      });

    await requireClient('adminB')
      .get(`/api/v1/tasks/${testFixture.tasks.teamCycle}`)
      .expect(404);
  });

  it('runs claim → release → claim through the API and the list', async () => {
    const testFixture = requireFixture();

    await requireClient('memberA1')
      .post(`/api/v1/tasks/${testFixture.tasks.teamCycle}/claim`)
      .expect(201);

    const afterClaim = await available('/api/v1/tasks', 'memberA2');
    expect(afterClaim.data.map((row) => row.referenceCode)).not.toContain(
      `BR1-${tag}-TEAM-CYCLE`,
    );

    await requireClient('memberA1')
      .get(`/api/v1/tasks/${testFixture.tasks.teamCycle}`)
      .expect(200);

    // A non-responsible Team Member cannot read the assigned Task any more.
    await requireClient('memberA2')
      .get(`/api/v1/tasks/${testFixture.tasks.teamCycle}`)
      .expect(404);

    await requireClient('memberA1')
      .post(`/api/v1/tasks/${testFixture.tasks.teamCycle}/release`)
      .expect(200)
      .expect((response) => {
        expect(bodyOf<TaskBody>(response)).toMatchObject({
          status: TaskStatus.PENDING,
          responsible: null,
        });
      });

    const afterRelease = await available('/api/v1/tasks', 'memberA2');
    expect(afterRelease.data.map((row) => row.referenceCode)).toContain(
      `BR1-${tag}-TEAM-CYCLE`,
    );

    const claim = await requireClient('memberA2')
      .post(`/api/v1/tasks/${testFixture.tasks.teamCycle}/claim`)
      .expect(201);
    expect(bodyOf<TaskBody>(claim)).toMatchObject({
      status: TaskStatus.ASSIGNED,
    });

    // Discovery is not authority: the previous claimant lost the detail.
    await requireClient('memberA1')
      .get(`/api/v1/tasks/${testFixture.tasks.teamCycle}`)
      .expect(404);
  });

  async function available(path: string, key: EmailKey): Promise<TaskListBody> {
    const response = await requireClient(key)
      .get(path)
      .query({ claimable: 'true', q: `BR1-${tag}` })
      .expect(200);
    return bodyOf<TaskListBody>(response);
  }

  function requireFixture(): Fixture {
    if (!fixture) throw new Error('Fixture was not initialized');
    return fixture;
  }

  function requireClient(key: EmailKey): SessionClient {
    const client = clients[key];
    if (!client) throw new Error(`Missing session for ${key}`);
    return client;
  }
});

async function cleanupDiscoveryFixtures(prisma: PrismaService): Promise<void> {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `-${runId}@operix.test` } },
    select: { id: true },
  });
  const userIds = users.map(({ id }) => id);
  if (userIds.length === 0) return;

  const teams = await prisma.team.findMany({
    where: { adminId: { in: userIds } },
    select: { id: true },
  });
  const teamIds = teams.map(({ id }) => id);
  const tasks = await prisma.task.findMany({
    where: {
      OR: [
        { createdById: { in: userIds } },
        { assignments: { some: { responsibleUserId: { in: userIds } } } },
      ],
    },
    select: { id: true },
  });
  const taskIds = tasks.map(({ id }) => id);

  await prisma.notification.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { receiverId: { in: userIds } }],
    },
  });
  await prisma.activityLog.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { entityId: { in: taskIds } }],
    },
  });
  await prisma.taskStatusHistory.deleteMany({
    where: {
      OR: [{ taskId: { in: taskIds } }, { changedById: { in: userIds } }],
    },
  });
  await prisma.taskAssignment.deleteMany({
    where: {
      OR: [{ taskId: { in: taskIds } }, { responsibleUserId: { in: userIds } }],
    },
  });
  await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
  await prisma.teamMember.deleteMany({ where: { teamId: { in: teamIds } } });
  await prisma.team.deleteMany({ where: { id: { in: teamIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
}
