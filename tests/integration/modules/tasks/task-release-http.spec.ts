import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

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
import {
  TASK_ACTIVITY,
  TASK_ERROR_CODE,
  TASK_NOTIFICATION,
} from '../../../../src/modules/task/task.constant';
import { APP_ERROR_CODE } from '../../../../src/shared/errors/app-error-code.constant';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { createTestApplication } from '../../../support/server/create-test-application';
import {
  signInAs,
  type SessionClient,
} from '../../../support/auth/session-client';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
jestApi.setTimeout(180_000);

const password = 'integration-password';
const runId = randomUUID();
const tag = runId.slice(0, 8).toUpperCase();

const emails = {
  chief: `b4-release-chief-${runId}@operix.test`,
  adminA: `b4-release-admin-a-${runId}@operix.test`,
  adminB: `b4-release-admin-b-${runId}@operix.test`,
  memberA: `b4-release-member-a-${runId}@operix.test`,
  memberB: `b4-release-member-b-${runId}@operix.test`,
};

type EmailKey = keyof typeof emails;

interface Fixture {
  userIds: Record<EmailKey, string>;
  teamIds: { teamA: string; teamB: string };
  tasks: {
    globalClaim: string;
    teamClaim: string;
    adminAssigned: string;
    foreignTeam: string;
  };
}

interface TaskBody {
  id: string;
  status: string;
  responsible: { id: string } | null;
}

interface ErrorBody {
  code: string;
}

const bodyOf = <T>(response: { body: unknown }): T => response.body as T;

describe('Stage B4 release HTTP contract', () => {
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

    await cleanupReleaseFixtures(prisma);

    await Promise.all(
      (Object.keys(emails) as EmailKey[]).map((key) =>
        seedAuth.api.signUpEmail({
          body: { email: emails[key], password, name: `B4 ${key}` },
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
      memberA: userFor(emails.memberA).id,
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
        where: { id: userIds.memberA },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.memberB },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
    ]);

    const teamA = await prisma.team.create({
      data: {
        name: `B4 Release Team A ${tag}`,
        adminId: userIds.adminA,
        members: {
          create: [
            { memberId: userIds.memberA },
            { memberId: userIds.memberB },
          ],
        },
      },
      select: { id: true },
    });
    const teamB = await prisma.team.create({
      data: { name: `B4 Release Team B ${tag}`, adminId: userIds.adminB },
      select: { id: true },
    });

    const createTask = (input: {
      suffix: string;
      scope: TaskScope;
      status: TaskStatus;
      createdById: string;
      teamId?: string;
      allowSelfClaim?: boolean;
      completionMode?: TaskCompletionMode;
    }) =>
      prisma!.task.create({
        data: {
          referenceCode: `B4-${tag}-${input.suffix}`,
          title: `B4 ${input.suffix} ${tag}`,
          priority: TaskPriority.MEDIUM,
          status: input.status,
          scope: input.scope,
          teamId: input.teamId ?? null,
          createdById: input.createdById,
          allowSelfClaim: input.allowSelfClaim ?? false,
          completionMode: input.completionMode ?? TaskCompletionMode.DIRECT,
        },
        select: { id: true, publicId: true },
      });

    const globalClaim = await createTask({
      suffix: 'GLOBAL-CLAIM',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      allowSelfClaim: true,
    });
    const teamClaim = await createTask({
      suffix: 'TEAM-CLAIM',
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      createdById: userIds.adminA,
      teamId: teamA.id,
      allowSelfClaim: true,
      completionMode: TaskCompletionMode.REVIEW_REQUIRED,
    });
    const adminAssigned = await createTask({
      suffix: 'ADMIN-ASSIGNED',
      scope: TaskScope.TEAM,
      status: TaskStatus.ASSIGNED,
      createdById: userIds.adminA,
      teamId: teamA.id,
      allowSelfClaim: false,
      completionMode: TaskCompletionMode.REVIEW_REQUIRED,
    });
    await prisma.taskAssignment.create({
      data: {
        taskId: adminAssigned.id,
        responsibleUserId: userIds.memberB,
        assignedById: userIds.adminA,
      },
    });
    const foreignTeam = await createTask({
      suffix: 'FOREIGN-TEAM',
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      createdById: userIds.adminB,
      teamId: teamB.id,
      allowSelfClaim: true,
    });

    fixture = {
      userIds,
      teamIds: { teamA: teamA.id, teamB: teamB.id },
      tasks: {
        globalClaim: globalClaim.publicId,
        teamClaim: teamClaim.publicId,
        adminAssigned: adminAssigned.publicId,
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
      await cleanupReleaseFixtures(prisma);
      await prisma.onModuleDestroy();
    }
  }, 180_000);

  it('returns 200 then 403 for a repeated GLOBAL release with no duplicate side effects', async () => {
    const testFixture = requireFixture();

    await requireClient('memberA')
      .post(`/api/v1/tasks/${testFixture.tasks.globalClaim}/claim`)
      .expect(201);

    const first = await requireClient('memberA')
      .post(`/api/v1/tasks/${testFixture.tasks.globalClaim}/release`)
      .expect(200);

    expect(bodyOf<TaskBody>(first)).toMatchObject({
      status: TaskStatus.PENDING,
      responsible: null,
    });

    const before = await releaseSideEffects(testFixture.tasks.globalClaim);

    await requireClient('memberA')
      .post(`/api/v1/tasks/${testFixture.tasks.globalClaim}/release`)
      .expect(403)
      .expect((response) => {
        expect(bodyOf<ErrorBody>(response).code).toBe(
          TASK_ERROR_CODE.TASK_NOT_RESPONSIBLE,
        );
      });

    expect(await releaseSideEffects(testFixture.tasks.globalClaim)).toEqual(
      before,
    );
    expect(before).toEqual({
      releaseHistory: 1,
      releaseActivity: 1,
      releaseNotifications: 1,
      activeAssignments: 0,
    });
  });

  it('returns 200 then a privacy-masked 404 for a repeated TEAM release', async () => {
    const testFixture = requireFixture();

    await requireClient('memberB')
      .post(`/api/v1/tasks/${testFixture.tasks.teamClaim}/claim`)
      .expect(201);

    await requireClient('memberB')
      .post(`/api/v1/tasks/${testFixture.tasks.teamClaim}/release`)
      .expect(200)
      .expect((response) => {
        expect(bodyOf<TaskBody>(response)).toMatchObject({
          status: TaskStatus.PENDING,
          responsible: null,
        });
      });

    const before = await releaseSideEffects(testFixture.tasks.teamClaim);

    await requireClient('memberB')
      .post(`/api/v1/tasks/${testFixture.tasks.teamClaim}/release`)
      .expect(404)
      .expect((response) => {
        expect(bodyOf<ErrorBody>(response).code).toBe(
          TASK_ERROR_CODE.TASK_NOT_FOUND,
        );
      });

    expect(await releaseSideEffects(testFixture.tasks.teamClaim)).toEqual(
      before,
    );
    expect(before).toEqual({
      releaseHistory: 1,
      releaseActivity: 1,
      releaseNotifications: 1,
      activeAssignments: 0,
    });
  });

  it('returns 409 for administratively assigned work', async () => {
    const testFixture = requireFixture();

    await requireClient('memberB')
      .post(`/api/v1/tasks/${testFixture.tasks.adminAssigned}/release`)
      .expect(409)
      .expect((response) => {
        expect(bodyOf<ErrorBody>(response).code).toBe(
          TASK_ERROR_CODE.TASK_RELEASE_NOT_ALLOWED,
        );
      });

    expect(await releaseSideEffects(testFixture.tasks.adminAssigned)).toEqual({
      releaseHistory: 0,
      releaseActivity: 0,
      releaseNotifications: 0,
      activeAssignments: 1,
    });
  });

  it('masks a foreign Team Task as 404', async () => {
    const testFixture = requireFixture();

    await requireClient('memberA')
      .post(`/api/v1/tasks/${testFixture.tasks.foreignTeam}/release`)
      .expect(404)
      .expect((response) => {
        expect(bodyOf<ErrorBody>(response).code).toBe(
          TASK_ERROR_CODE.TASK_NOT_FOUND,
        );
      });
  });

  it('requires authentication', async () => {
    const testFixture = requireFixture();

    await request(app!.getHttpServer())
      .post(`/api/v1/tasks/${testFixture.tasks.foreignTeam}/release`)
      .expect(401)
      .expect((response) => {
        expect(bodyOf<ErrorBody>(response).code).toBe(
          APP_ERROR_CODE.AUTH_REQUIRED,
        );
      });
  });

  async function releaseSideEffects(taskPublicId: string) {
    const client = requirePrisma();
    const task = await client.task.findUniqueOrThrow({
      where: { publicId: taskPublicId },
      select: { id: true },
    });
    const [
      releaseHistory,
      releaseActivity,
      releaseNotifications,
      activeAssignments,
    ] = await Promise.all([
      client.taskStatusHistory.count({
        where: { taskId: task.id, notes: 'Task released.' },
      }),
      client.activityLog.count({
        where: { action: TASK_ACTIVITY.TASK_RELEASED, entityId: task.id },
      }),
      client.notification.count({
        where: { type: TASK_NOTIFICATION.TASK_RELEASED, targetId: task.id },
      }),
      client.taskAssignment.count({
        where: { taskId: task.id, unassignedAt: null },
      }),
    ]);
    return {
      releaseHistory,
      releaseActivity,
      releaseNotifications,
      activeAssignments,
    };
  }

  function requireFixture(): Fixture {
    if (!fixture) throw new Error('Fixture was not initialized');
    return fixture;
  }

  function requirePrisma(): PrismaService {
    if (!prisma) throw new Error('Prisma was not initialized');
    return prisma;
  }

  function requireClient(key: EmailKey): SessionClient {
    const client = clients[key];
    if (!client) throw new Error(`Missing session for ${key}`);
    return client;
  }
});

async function cleanupReleaseFixtures(prisma: PrismaService): Promise<void> {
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
