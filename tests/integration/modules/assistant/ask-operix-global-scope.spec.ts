import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import {
  TaskPriority,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import { AppModule } from '../../../../src/app.module';
import { configureApplication } from '../../../../src/app.setup';
import { PrismaService } from '../../../../src/database/prisma.service';
import type { AskOperixResponse } from '../../../../src/modules/assistant/assistant.interface';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { AI_PROVIDER } from '../../../../src/shared/ai/ai.constant';
import type {
  AiGenerationRequest,
  AiProvider,
} from '../../../../src/shared/ai/ai.interface';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
jestApi.setTimeout(60_000);

const password = 'integration-password';
const runId = randomUUID();
const tag = runId.slice(0, 8).toUpperCase();

const emails = {
  chief: `b1-ask-chief-${runId}@operix.test`,
  member: `b1-ask-member-${runId}@operix.test`,
};

/**
 * Forces the planner to emit `scope: GLOBAL` for every Task query. This is the
 * exact request shape that used to be able to select organization-wide scope
 * from an internal caller.
 */
const generate = jestApi.fn((input: AiGenerationRequest) => {
  const isPlanner = input.systemInstruction.includes(
    'classify one user question',
  );

  if (isPlanner) {
    return Promise.resolve({
      text: JSON.stringify({
        intent: 'TASK_QUERY',
        taskQuery: {
          status: null,
          priority: null,
          overdue: null,
          scope: 'GLOBAL',
          recurrenceFrequency: null,
          text: null,
          sort: 'CREATED_AT_DESC',
          limit: 10,
        },
        responseMode: 'LIST',
      }),
      model: 'integration-fake-model',
    });
  }

  const refs = [...input.userPrompt.matchAll(/"taskRef": "(T\d{2})"/g)].map(
    (match) => match[1],
  );
  return Promise.resolve({
    text: JSON.stringify({
      answer: 'Authorized Operix facts are available.',
      highlights: [],
      referencedTaskRefs: refs,
      confidence: 'HIGH',
      limitations: [],
    }),
    model: 'integration-fake-model',
  });
});

const provider: AiProvider = { name: 'gemini', generate };

interface TaskListBody {
  data: {
    referenceCode: string;
    description: string | null;
    owner: { employeeId: string | null };
  }[];
}

const bodyOf = <T>(response: { body: unknown }): T => response.body as T;

describe('Ask Operix stays NARROW for a GLOBAL scope request', () => {
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let memberCookie = '';
  const userIds: string[] = [];
  const taskIds: string[] = [];

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();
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
    process.env.OPERIX_BUSINESS_TIMEZONE = 'Asia/Dhaka';
    process.env.AI_ENABLED = 'true';
    process.env.AI_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'integration-gemini-key';
    process.env.GEMINI_MODEL = 'integration-fake-model';
    process.env.AI_TIMEOUT_MS = '30000';

    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );

    const seedAuth = createOperixSeedAuth({
      prisma,
      baseUrl: process.env.BETTER_AUTH_URL,
      secret: process.env.BETTER_AUTH_SECRET,
    });

    await Promise.all(
      Object.entries(emails).map(([key, email]) =>
        seedAuth.api.signUpEmail({
          body: { email, password, name: `B1 Ask ${key} ${runId}` },
        }),
      ),
    );

    const users = await prisma.user.findMany({
      where: { email: { in: Object.values(emails) } },
      select: { id: true, email: true },
    });
    const idFor = (email: string): string => {
      const user = users.find((candidate) => candidate.email === email);
      if (!user) throw new Error(`Missing seeded user ${email}`);
      return user.id;
    };
    const chiefId = idFor(emails.chief);
    const memberId = idFor(emails.member);
    userIds.push(chiefId, memberId);

    await prisma.$transaction([
      prisma.user.update({
        where: { id: chiefId },
        data: { role: UserRole.SUPER_ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: memberId },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
    ]);

    // The Member intentionally has no Team membership: Global discovery must
    // not depend on it, and the narrow predicate must still work.
    const assigned = await prisma.task.create({
      data: {
        referenceCode: `B1ASK-${tag}-ASSIGNED`,
        title: `B1 Ask assigned Global ${tag}`,
        priority: TaskPriority.HIGH,
        status: TaskStatus.ASSIGNED,
        scope: 'GLOBAL',
        createdById: chiefId,
      },
      select: { id: true },
    });
    const hidden = await prisma.task.create({
      data: {
        referenceCode: `B1ASK-${tag}-HIDDEN`,
        title: `B1 Ask hidden Global ${tag}`,
        description: 'HIDDEN-GLOBAL-DESCRIPTION',
        priority: TaskPriority.HIGH,
        status: TaskStatus.PENDING,
        scope: 'GLOBAL',
        createdById: chiefId,
        allowSelfClaim: true,
      },
      select: { id: true },
    });
    taskIds.push(assigned.id, hidden.id);

    await prisma.taskAssignment.create({
      data: {
        taskId: assigned.id,
        responsibleUserId: memberId,
        assignedById: chiefId,
      },
    });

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

    memberCookie = await signIn(emails.member);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    if (!prisma) return;
    await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
    await prisma.teamMember.deleteMany({
      where: { memberId: { in: userIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.onModuleDestroy();
  }, 60_000);

  it('excludes unassigned Global Tasks from a GLOBAL planner scope', async () => {
    const response = await request(getApp().getHttpServer())
      .post('/api/v1/assistant/ask')
      .set('Cookie', memberCookie)
      .set('X-Forwarded-For', '198.51.100.201')
      .send({ question: 'show me all global tasks' })
      .expect(201);

    const body = response.body as AskOperixResponse;
    const serialized = JSON.stringify(body);

    expect(body.status).toBe('ANSWERED');
    expect(serialized).toContain(`B1ASK-${tag}-ASSIGNED`);
    expect(serialized).not.toContain(`B1ASK-${tag}-HIDDEN`);
    expect(serialized).not.toContain('HIDDEN-GLOBAL-DESCRIPTION');
  });

  it('still lets the public Task list show the same Global Task metadata', async () => {
    const response = await request(getApp().getHttpServer())
      .get('/api/v1/tasks')
      .query({ scope: 'GLOBAL', q: `B1ASK-${tag}` })
      .set('Cookie', memberCookie)
      .expect(200);

    const body = bodyOf<TaskListBody>(response);
    const codes = body.data.map((row) => row.referenceCode);
    expect(codes).toEqual(
      expect.arrayContaining([`B1ASK-${tag}-ASSIGNED`, `B1ASK-${tag}-HIDDEN`]),
    );

    const hidden = body.data.find(
      (row) => row.referenceCode === `B1ASK-${tag}-HIDDEN`,
    );
    expect(hidden?.description).toBe('HIDDEN-GLOBAL-DESCRIPTION');
    expect(hidden?.owner.employeeId).toBeNull();
  });

  function getApp(): NestExpressApplication {
    if (!app) throw new Error('Nest test application was not initialized.');
    return app;
  }

  async function signIn(email: string): Promise<string> {
    const response = await request(getApp().getHttpServer())
      .post('/api/v1/auth/sign-in/email')
      .send({ email, password })
      .expect(200);
    const values = response.headers['set-cookie'] as unknown;
    const cookie = (Array.isArray(values) ? values : [values])
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.split(';', 1)[0])
      .join('; ');
    if (!cookie) throw new Error('Expected an authenticated session cookie.');
    return cookie;
  }
});
