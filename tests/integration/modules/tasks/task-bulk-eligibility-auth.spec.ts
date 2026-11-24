import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { UserRole, UserStatus } from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { APP_ERROR_CODE } from '../../../../src/shared/errors/app-error-code.constant';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { createTestApplication } from '../../../support/server/create-test-application';
import {
  signInAs,
  type SessionClient,
} from '../../../support/auth/session-client';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
jestApi.setTimeout(60_000);

describe('bulk recipient diagnostics authorization', () => {
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let superAdminAgent: SessionClient | undefined;
  let adminAgent: SessionClient | undefined;

  const runId = randomUUID();
  const password = 'integration-password';
  const emails = {
    superAdmin: `bulk-preview-chief-${runId}@operix.test`,
    admin: `bulk-preview-admin-${runId}@operix.test`,
  };

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();
    process.env.NODE_ENV = 'test';
    process.env.PORT = '3000';
    process.env.DATABASE_URL = databaseUrl;
    process.env.FRONTEND_URL = 'http://localhost:3001';
    process.env.SWAGGER_ENABLED = 'false';
    process.env.BETTER_AUTH_SECRET = 'test-secret-that-is-long-enough-for-auth';
    process.env.BETTER_AUTH_URL = 'http://localhost:3000';

    prisma = new PrismaService(
      new ConfigService({
        database: {
          url: databaseUrl,
        },
      }),
    );

    const seedAuth = createOperixSeedAuth({
      prisma,
      baseUrl: process.env.BETTER_AUTH_URL,
      secret: process.env.BETTER_AUTH_SECRET,
    });

    for (const email of Object.values(emails)) {
      await seedAuth.api.signUpEmail({
        body: { email, password, name: `Bulk preview ${email}` },
      });
    }

    await prisma.user.update({
      where: { email: emails.superAdmin },
      data: { role: UserRole.SUPER_ADMIN, status: UserStatus.ACTIVE },
    });
    await prisma.user.update({
      where: { email: emails.admin },
      data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
    });

    app = await createTestApplication();
    superAdminAgent = await signInAs(app.getHttpServer(), {
      email: emails.superAdmin,
      password,
    });
    adminAgent = await signInAs(app.getHttpServer(), {
      email: emails.admin,
      password,
    });
  }, 120_000);

  afterAll(async () => {
    await app?.close();

    if (prisma) {
      await prisma.user.deleteMany({
        where: { email: { endsWith: `-${runId}@operix.test` } },
      });
      await prisma.onModuleDestroy();
    }
  }, 60_000);

  it('rejects an anonymous caller', async () => {
    await request(getApp().getHttpServer())
      .get('/api/v1/tasks/bulk/recipients?scope=GLOBAL')
      .expect(401)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: APP_ERROR_CODE.AUTH_REQUIRED,
        });
      });
  });

  it('rejects a non Super Admin caller', async () => {
    await requireAdminAgent()
      .get('/api/v1/tasks/bulk/recipients?scope=GLOBAL')
      .expect(403)
      .expect((response) => {
        expect(response.body).toMatchObject({ code: APP_ERROR_CODE.FORBIDDEN });
      });
  });

  it('returns the read-only eligibility summary to a Super Admin', async () => {
    await requireSuperAdminAgent()
      .get('/api/v1/tasks/bulk/recipients?scope=GLOBAL')
      .expect(200)
      .expect((response) => {
        expect(response.body).toMatchObject({
          scope: 'GLOBAL',
          team: null,
          eligibility: {
            status: 'ELIGIBLE',
            reason: null,
            counts: {
              admins: expect.any(Number) as number,
              members: expect.any(Number) as number,
              eligible: expect.any(Number) as number,
              blocked: 0,
            },
          },
        });
      });
  }, 60_000);

  it('rejects an inconsistent scope and Team pairing', async () => {
    await requireSuperAdminAgent()
      .get('/api/v1/tasks/bulk/recipients?scope=TEAM')
      .expect(400)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: APP_ERROR_CODE.VALIDATION_ERROR,
        });
      });
  });

  function getApp(): NestExpressApplication {
    if (!app) throw new Error('Test application was not initialized');
    return app;
  }

  function requireSuperAdminAgent(): SessionClient {
    if (!superAdminAgent) throw new Error('Super Admin session missing');
    return superAdminAgent;
  }

  function requireAdminAgent(): SessionClient {
    if (!adminAgent) throw new Error('Admin session missing');
    return adminAgent;
  }
});
