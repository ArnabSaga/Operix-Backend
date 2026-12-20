import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { UserRole, UserStatus } from '../../../../generated/prisma/enums';
import { AppModule } from '../../../../src/app.module';
import { configureApplication } from '../../../../src/app.setup';
import { PrismaService } from '../../../../src/database/prisma.service';
import type {
  AssistantConversationResponse,
  PaginatedAssistantMessagesResponse,
} from '../../../../src/modules/assistant/assistant-conversation.interface';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { AI_PROVIDER } from '../../../../src/shared/ai/ai.constant';
import type { AiProvider } from '../../../../src/shared/ai/ai.interface';
import { assertDisposableTestDatabase } from '../../../support/database/disposable-database-preflight';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
const runId = randomUUID();
const email = `aiops-disabled-${runId}@operix.test`;
const password = 'integration-password';

const generate = jestApi.fn();
const provider: AiProvider = { name: 'gemini', generate };

describe('Open Ops AI-disabled behavior', () => {
  jestApi.setTimeout(90_000);

  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let userId = '';
  let cookie = '';
  const originalAiEnabled = process.env.AI_ENABLED;

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();
    assertDisposableTestDatabase(process.env);
    configureDisabledEnvironment(databaseUrl);
    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );
    const seedAuth = createOperixSeedAuth({
      prisma,
      baseUrl: process.env.BETTER_AUTH_URL!,
      secret: process.env.BETTER_AUTH_SECRET!,
    });
    await seedAuth.api.signUpEmail({
      body: { email, password, name: `Open Ops disabled ${runId}` },
    });
    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
      select: { id: true },
    });
    userId = user.id;
    await prisma.user.update({
      where: { id: userId },
      data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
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

    const response = await request(server())
      .post('/api/v1/auth/sign-in/email')
      .send({ email, password })
      .expect(200);
    const values = response.headers['set-cookie'] as unknown;
    cookie = (Array.isArray(values) ? values : [values])
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.split(';', 1)[0])
      .join('; ');
    if (!cookie) throw new Error('Expected an authenticated session cookie.');
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    if (prisma) {
      await prisma.assistantConversation.deleteMany({
        where: { ownerId: userId },
      });
      if (userId) {
        await prisma.user.deleteMany({ where: { id: userId } });
      }
      await prisma.onModuleDestroy();
    }
    if (originalAiEnabled === undefined) {
      delete process.env.AI_ENABLED;
    } else {
      process.env.AI_ENABLED = originalAiEnabled;
    }
  }, 90_000);

  it('keeps conversation CRUD available while rejecting AI generation with AI_DISABLED', async () => {
    const created = await request(server())
      .post('/api/v1/assistant/conversations')
      .set('Cookie', cookie)
      .send({ title: 'Disabled AI' })
      .expect(201);
    const conversation = created.body as AssistantConversationResponse;

    const renamed = await request(server())
      .patch(`/api/v1/assistant/conversations/${conversation.id}`)
      .set('Cookie', cookie)
      .send({ title: 'Still renamable' })
      .expect(200);
    expect((renamed.body as AssistantConversationResponse).title).toBe(
      'Still renamable',
    );

    const send = await request(server())
      .post(`/api/v1/assistant/conversations/${conversation.id}/messages`)
      .set('Cookie', cookie)
      .send({ content: 'Show my Tasks' })
      .expect(503);
    expect(send.body).toMatchObject({ code: 'AI_DISABLED' });

    const ask = await request(server())
      .post('/api/v1/assistant/ask')
      .set('Cookie', cookie)
      .send({ question: 'Show my Tasks' })
      .expect(503);
    expect(ask.body).toMatchObject({ code: 'AI_DISABLED' });
    expect(generate).not.toHaveBeenCalled();

    const history = await request(server())
      .get(`/api/v1/assistant/conversations/${conversation.id}/messages`)
      .set('Cookie', cookie)
      .expect(200);
    expect(
      (history.body as PaginatedAssistantMessagesResponse).meta.total,
    ).toBe(0);

    const fetched = await request(server())
      .get(`/api/v1/assistant/conversations/${conversation.id}`)
      .set('Cookie', cookie)
      .expect(200);
    expect(
      (fetched.body as AssistantConversationResponse).lastMessageAt,
    ).toBeNull();

    await request(server())
      .delete(`/api/v1/assistant/conversations/${conversation.id}?confirm=true`)
      .set('Cookie', cookie)
      .expect(200);
  });

  function server() {
    if (!app) throw new Error('Nest test application was not initialized.');
    return app.getHttpServer();
  }
});

function configureDisabledEnvironment(databaseUrl: string): void {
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
  process.env.AI_ENABLED = 'false';
  process.env.AI_PROVIDER = 'gemini';
  process.env.GEMINI_API_KEY = '';
  process.env.GEMINI_MODEL = '';
  process.env.AI_TIMEOUT_MS = '30000';
}
