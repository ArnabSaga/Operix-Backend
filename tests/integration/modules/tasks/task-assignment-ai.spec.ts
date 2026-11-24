import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  TaskCompletionMode,
  TaskPriority,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import { AppModule } from '../../../../src/app.module';
import { configureApplication } from '../../../../src/app.setup';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import type { TaskAssignmentAiResponse } from '../../../../src/modules/task/task-assignment-ai.interface';
import { TASK_ERROR_CODE } from '../../../../src/modules/task/task.constant';
import { AI_PROVIDER } from '../../../../src/shared/ai/ai.constant';
import type {
  AiGenerationRequest,
  AiProvider,
} from '../../../../src/shared/ai/ai.interface';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
const runId = randomUUID();
const password = 'integration-password';
const emails = {
  owner: `assignment-ai-owner-${runId}@operix.test`,
  otherAdmin: `assignment-ai-other-admin-${runId}@operix.test`,
  member: `assignment-ai-member-${runId}@operix.test`,
  memberB: `assignment-ai-member-b-${runId}@operix.test`,
  superAdmin: `assignment-ai-chief-${runId}@operix.test`,
};
// Seeded display names. The seed creates users as `Assignment AI <key> <runId>`.
const memberNames = {
  a: `Assignment AI member ${runId}`,
  b: `Assignment AI memberB ${runId}`,
};
const teamNames = {
  a: `Assignment AI Team A ${runId}`,
  b: `Assignment AI Team B ${runId}`,
  c: `Assignment AI Team C ${runId}`,
};

const providerResponse = JSON.stringify({
  summary: 'One eligible Member is available for manual assignment review.',
  decision: 'RECOMMEND',
  recommendations: [
    {
      candidateRef: 'C01',
      rationale: 'The supplied Operix metrics show no active or overdue Tasks.',
      strengths: ['No current overdue workload'],
      cautions: ['Availability is not modeled'],
    },
  ],
  confidence: 'MEDIUM',
  limitations: [],
});

describe('Task assignment AI recommendation integration', () => {
  jestApi.setTimeout(60_000);

  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let ownerCookie = '';
  let otherAdminCookie = '';
  let memberCookie = '';
  let superAdminCookie = '';
  let memberBId = '';
  let teamAId = '';
  let teamBId = '';
  const taskPublicIds = { a: '', b: '', c: '', g: '' };
  const userIds: string[] = [];
  const teamIds: string[] = [];
  const taskIds: string[] = [];
  const generate = jestApi.fn((input: AiGenerationRequest) => {
    void input;
    return Promise.resolve({
      text: providerResponse,
      model: 'integration-fake-model',
    });
  });
  const provider: AiProvider = { name: 'gemini', generate };

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();
    configureTestEnvironment(databaseUrl);
    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );
    const seedAuth = createOperixSeedAuth({
      prisma,
      baseUrl: process.env.BETTER_AUTH_URL!,
      secret: process.env.BETTER_AUTH_SECRET!,
    });

    await Promise.all(
      Object.entries(emails).map(([key, email]) =>
        seedAuth.api.signUpEmail({
          body: { email, password, name: `Assignment AI ${key} ${runId}` },
        }),
      ),
    );
    const users = await prisma.user.findMany({
      where: { email: { in: Object.values(emails) } },
      select: { id: true, email: true },
    });
    const ownerId = userIdFor(users, emails.owner);
    const otherAdminId = userIdFor(users, emails.otherAdmin);
    const memberId = userIdFor(users, emails.member);
    memberBId = userIdFor(users, emails.memberB);
    const superAdminId = userIdFor(users, emails.superAdmin);
    userIds.push(ownerId, otherAdminId, memberId, memberBId, superAdminId);

    await prisma.$transaction([
      prisma.user.update({
        where: { id: ownerId },
        data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: otherAdminId },
        data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: memberId },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: memberBId },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: superAdminId },
        data: { role: UserRole.SUPER_ADMIN, status: UserStatus.ACTIVE },
      }),
    ]);

    // `owner` administers three Teams, so a Task bound to the second or third
    // Team proves the candidate pool follows the Task Team rather than the
    // viewer's whole Team scope.
    const teamA = await prisma.team.create({
      data: { name: teamNames.a, adminId: ownerId },
    });
    const teamB = await prisma.team.create({
      data: { name: teamNames.b, adminId: ownerId },
    });
    const teamC = await prisma.team.create({
      data: { name: teamNames.c, adminId: ownerId },
    });
    teamAId = teamA.id;
    teamBId = teamB.id;
    teamIds.push(teamA.id, teamB.id, teamC.id);
    await prisma.teamMember.createMany({
      data: [
        { teamId: teamA.id, memberId },
        { teamId: teamB.id, memberId: memberBId },
      ],
    });

    const [taskA, taskB, taskC, taskG] = await Promise.all([
      prisma.task.create({
        data: {
          referenceCode: `ASSIGN-AI-A-${runId}`,
          title: 'Verify Team A assignment recommendation',
          priority: TaskPriority.HIGH,
          status: TaskStatus.PENDING,
          teamId: teamA.id,
          createdById: ownerId,
        },
        select: { id: true, publicId: true },
      }),
      prisma.task.create({
        data: {
          referenceCode: `ASSIGN-AI-B-${runId}`,
          title: 'Verify Team B assignment recommendation',
          priority: TaskPriority.HIGH,
          status: TaskStatus.PENDING,
          teamId: teamB.id,
          createdById: ownerId,
        },
        select: { id: true, publicId: true },
      }),
      prisma.task.create({
        data: {
          referenceCode: `ASSIGN-AI-C-${runId}`,
          title: 'Verify empty Team assignment recommendation',
          priority: TaskPriority.HIGH,
          status: TaskStatus.PENDING,
          teamId: teamC.id,
          createdById: ownerId,
        },
        select: { id: true, publicId: true },
      }),
      prisma.task.create({
        data: {
          referenceCode: `ASSIGN-AI-G-${runId}`,
          title: 'Verify Teamless assignment recommendation',
          priority: TaskPriority.HIGH,
          status: TaskStatus.PENDING,
          scope: TaskScope.GLOBAL,
          completionMode: TaskCompletionMode.DIRECT,
          createdById: superAdminId,
        },
        select: { id: true, publicId: true },
      }),
    ]);
    taskIds.push(...[taskA, taskB, taskC, taskG].map((task) => task.id));
    taskPublicIds.a = taskA.publicId;
    taskPublicIds.b = taskB.publicId;
    taskPublicIds.c = taskC.publicId;
    taskPublicIds.g = taskG.publicId;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AI_PROVIDER)
      .useValue(provider)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    app.set('trust proxy', true);
    configureApplication(app);
    await app.init();

    ownerCookie = await signIn(emails.owner);
    otherAdminCookie = await signIn(emails.otherAdmin);
    memberCookie = await signIn(emails.member);
    superAdminCookie = await signIn(emails.superAdmin);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (!prisma) return;
    if (taskIds.length > 0) {
      await prisma.taskAssignment.deleteMany({
        where: { taskId: { in: taskIds } },
      });
      await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
    }
    if (userIds.length > 0) {
      await prisma.teamMember.deleteMany({
        where: { memberId: { in: userIds } },
      });
    }
    if (teamIds.length > 0) {
      await prisma.team.deleteMany({ where: { id: { in: teamIds } } });
    }
    if (userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.onModuleDestroy();
  }, 60_000);

  it('recommends only Team A Members to the Admin of Team A for a Team A Task', async () => {
    const before = await prismaOrThrow().taskAssignment.count({
      where: { taskId: { in: taskIds } },
    });
    const response = await postTaskAs(
      ownerCookie,
      taskPublicIds.a,
      '198.51.100.81',
    ).expect(201);
    const body = response.body as TaskAssignmentAiResponse;

    expect(body).toMatchObject({
      taskId: taskPublicIds.a,
      decision: 'RECOMMEND',
      recommendations: [
        {
          rank: 1,
          member: { name: memberNames.a, teamName: teamNames.a },
          metrics: { activeTasks: 0, overdueTasks: 0 },
        },
      ],
      meta: {
        provider: 'gemini',
        model: 'integration-fake-model',
        eligibleCandidates: 1,
        consideredCandidates: 1,
      },
    });
    expect(JSON.stringify(body)).not.toContain('responsibleUserId');
    expect(
      await prismaOrThrow().taskAssignment.count({
        where: { taskId: { in: taskIds } },
      }),
    ).toBe(before);
  });

  it('recommends only Team B Members to the same Admin for a Team B Task', async () => {
    const response = await postTaskAs(
      ownerCookie,
      taskPublicIds.b,
      '198.51.100.82',
    ).expect(201);
    const body = response.body as TaskAssignmentAiResponse;

    expect(body.meta.eligibleCandidates).toBe(1);
    expect(body.meta.consideredCandidates).toBe(1);
    expect(body.recommendations[0]).toMatchObject({
      rank: 1,
      member: { name: memberNames.b, teamName: teamNames.b },
    });
  });

  it('never widens a Super Admin to every active Member for a Team Task', async () => {
    const response = await postTaskAs(
      superAdminCookie,
      taskPublicIds.a,
      '198.51.100.83',
    ).expect(201);
    const body = response.body as TaskAssignmentAiResponse;

    expect(body.meta.eligibleCandidates).toBe(1);
    expect(body.recommendations[0]?.member).toMatchObject({
      name: memberNames.a,
      teamName: teamNames.a,
    });
  });

  it('keeps the approved candidate pool for a Teamless Task', async () => {
    const response = await postTaskAs(
      superAdminCookie,
      taskPublicIds.g,
      '198.51.100.84',
    ).expect(201);
    const body = response.body as TaskAssignmentAiResponse;

    expect(body.meta.eligibleCandidates).toBe(2);
    expect([teamNames.a, teamNames.b]).toContain(
      body.recommendations[0]?.member.teamName,
    );
  });

  it('excludes a Member transferred out of the Task Team', async () => {
    await prismaOrThrow().teamMember.update({
      where: { memberId: memberBId },
      data: { teamId: teamAId },
    });
    const inside = await postTaskAs(
      superAdminCookie,
      taskPublicIds.a,
      '198.51.100.85',
    ).expect(201);
    expect(
      (inside.body as TaskAssignmentAiResponse).meta.eligibleCandidates,
    ).toBe(2);

    await prismaOrThrow().teamMember.update({
      where: { memberId: memberBId },
      data: { teamId: teamBId },
    });
    const outside = await postTaskAs(
      superAdminCookie,
      taskPublicIds.a,
      '198.51.100.86',
    ).expect(201);
    const afterTransfer = outside.body as TaskAssignmentAiResponse;

    expect(afterTransfer.meta.eligibleCandidates).toBe(1);
    expect(afterTransfer.recommendations[0]?.member.name).toBe(memberNames.a);
  });

  it('refuses a Team Task without an eligible Member before provider work', async () => {
    const callsBefore = generate.mock.calls.length;
    const response = await postTaskAs(
      ownerCookie,
      taskPublicIds.c,
      '198.51.100.87',
    ).expect(409);

    expect(response.body).toMatchObject({
      code: TASK_ERROR_CODE.TASK_ASSIGNMENT_RECOMMENDATIONS_UNAVAILABLE,
    });
    expect(generate).toHaveBeenCalledTimes(callsBefore);
  });

  it('rejects a non-owner Admin and Member before provider work', async () => {
    const callsBefore = generate.mock.calls.length;
    // Stage A3: a Task outside the Admin's current Team scope is masked as a
    // missing Task, while the wrong role still fails the route guard with 403.
    await postTaskAs(otherAdminCookie, taskPublicIds.a, '198.51.100.88').expect(
      404,
    );
    await postTaskAs(memberCookie, taskPublicIds.a, '198.51.100.89').expect(
      403,
    );
    expect(generate).toHaveBeenCalledTimes(callsBefore);
  });

  async function signIn(email: string): Promise<string> {
    const response = await request(getApp().getHttpServer())
      .post('/api/v1/auth/sign-in/email')
      .send({ email, password })
      .expect(200);
    const setCookie = response.headers['set-cookie'] as unknown;
    const cookies = Array.isArray(setCookie) ? setCookie : [setCookie];
    const cookie = cookies
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.split(';', 1)[0])
      .join('; ');
    if (!cookie) throw new Error('Expected an authenticated session cookie.');
    return cookie;
  }

  function postTaskAs(cookie: string, taskId: string, address: string) {
    return request(getApp().getHttpServer())
      .post(`/api/v1/tasks/${taskId}/ai-assignment-recommendations`)
      .set('Cookie', cookie)
      .set('X-Forwarded-For', address);
  }

  function getApp(): NestExpressApplication {
    if (!app) throw new Error('Nest test application was not initialized.');
    return app;
  }

  function prismaOrThrow(): PrismaService {
    if (!prisma) throw new Error('Prisma test client was not initialized.');
    return prisma;
  }
});

function configureTestEnvironment(databaseUrl: string): void {
  process.env.NODE_ENV = 'test';
  process.env.PORT = '3000';
  process.env.DATABASE_URL = databaseUrl;
  process.env.FRONTEND_URL = 'http://localhost:3001';
  process.env.FRONTEND_APP_URL = 'http://localhost:3001';
  process.env.SWAGGER_ENABLED = 'false';
  process.env.SMTP_ENABLED = 'false';
  process.env.FILE_STORAGE_ENABLED = 'false';
  process.env.BETTER_AUTH_SECRET = 'test-secret-that-is-long-enough-for-auth';
  process.env.BETTER_AUTH_URL = 'http://localhost:3000';
  process.env.REGISTRATION_RATE_LIMIT_SECRET =
    'integration-registration-secret';
  process.env.CRON_SECRET = 'integration-cron-secret-that-is-long-enough';
  process.env.API_RATE_LIMIT_SECRET =
    'integration-api-secret-that-is-long-enough';
  process.env.OPERIX_BUSINESS_TIMEZONE = 'Asia/Dhaka';
  process.env.AI_ENABLED = 'true';
  process.env.AI_PROVIDER = 'gemini';
  process.env.GEMINI_API_KEY = 'integration-gemini-key';
  process.env.GEMINI_MODEL = 'integration-fake-model';
  process.env.AI_TIMEOUT_MS = '30000';
}

function userIdFor(
  users: { id: string; email: string }[],
  email: string,
): string {
  const user = users.find((candidate) => candidate.email === email);
  if (!user) throw new Error(`Expected seeded integration user ${email}.`);
  return user.id;
}
