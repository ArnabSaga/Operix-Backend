import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  AdminPromotionRequestStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import {
  ADMIN_PROMOTION_ACTIVITY,
  ADMIN_PROMOTION_NOTIFICATION,
} from '../../../../src/modules/admin-promotion/admin-promotion.constant';
import { APP_ERROR_CODE } from '../../../../src/shared/errors/app-error-code.constant';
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
  memberReject: SeededAccount;
  memberOther: SeededAccount;
  memberInactive: SeededAccount;
  memberSuspended: SeededAccount;
}

interface PromotionRequestBody {
  id: string;
  status: AdminPromotionRequestStatus;
  reason: string;
  requester: { id: string; role: string; team: { id: string } | null };
  reviewer: { id: string } | null;
  reviewReason: string | null;
  decisionAt: string | null;
}

interface MyStatusBody {
  canRequest: boolean;
  latestRequest: PromotionRequestBody | null;
  requests: PromotionRequestBody[];
}

describe('TASK-WORKFLOW-F1 Admin promotion request validation, rejection and account status gates', () => {
  const tag = randomUUID().slice(0, 12);
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let accounts: Accounts | undefined;
  let teamAPublicId: string;
  let clients: {
    superAdmin: SessionClient;
    adminA: SessionClient;
    memberReject: SessionClient;
    memberOther: SessionClient;
    memberInactive: SessionClient;
    memberSuspended: SessionClient;
  };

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
      memberReject: { role: UserRole.MEMBER },
      memberOther: { role: UserRole.MEMBER },
      memberInactive: { role: UserRole.MEMBER },
      memberSuspended: { role: UserRole.MEMBER },
    })) as unknown as Accounts;

    const teamA = await prisma.team.create({
      data: {
        name: `R1 Promotion Request Team A -${tag}`,
        adminId: accounts.adminA.id,
        members: {
          create: [
            { memberId: accounts.memberReject.id },
            { memberId: accounts.memberOther.id },
          ],
        },
      },
      select: { publicId: true },
    });
    teamAPublicId = teamA.publicId;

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
      memberReject: await signInAs(server, {
        email: accounts.memberReject.email,
        password: accounts.memberReject.password,
      }),
      memberOther: await signInAs(server, {
        email: accounts.memberOther.email,
        password: accounts.memberOther.password,
      }),
      memberInactive: await signInAs(server, {
        email: accounts.memberInactive.email,
        password: accounts.memberInactive.password,
      }),
      memberSuspended: await signInAs(server, {
        email: accounts.memberSuspended.email,
        password: accounts.memberSuspended.password,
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

  it('requires a non-empty reason, rejects without changing role/Team, and allows a later request', async () => {
    await clients.memberReject
      .post('/api/v1/admin-promotion-requests')
      .send({ reason: '   ' })
      .expect(400)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: APP_ERROR_CODE.VALIDATION_ERROR,
        });
      });

    const created = await clients.memberReject
      .post('/api/v1/admin-promotion-requests')
      .send({ reason: 'Request to be rejected first' })
      .expect(201);
    const request = created.body as PromotionRequestBody;

    // Cross-user privacy: another Member cannot inspect this request and only
    // sees their own empty status.
    await clients.memberOther
      .get(`/api/v1/admin-promotion-requests/${request.id}`)
      .expect(403);
    const otherStatus = await clients.memberOther
      .get('/api/v1/admin-promotion-requests/me')
      .expect(200);
    expect(otherStatus.body as MyStatusBody).toEqual({
      canRequest: true,
      latestRequest: null,
      requests: [],
    });

    const rejected = await clients.superAdmin
      .post(`/api/v1/admin-promotion-requests/${request.id}/reject`)
      .send({ reason: 'Please complete more review work first.' })
      .expect(200);
    expect(rejected.body).toMatchObject({
      id: request.id,
      status: AdminPromotionRequestStatus.REJECTED,
      reviewReason: 'Please complete more review work first.',
      reviewer: { id: accounts!.superAdmin.publicId },
      decisionAt: expect.any(String) as string,
    });

    const member = await requirePrisma().user.findUniqueOrThrow({
      where: { id: accounts!.memberReject.id },
      select: {
        role: true,
        teamMembership: { select: { teamId: true } },
      },
    });
    expect(member.role).toBe(UserRole.MEMBER);
    expect(member.teamMembership?.teamId).toBeDefined();

    const requestRow =
      await requirePrisma().adminPromotionRequest.findUniqueOrThrow({
        where: { publicId: request.id },
        select: { id: true },
      });
    const rejectActivity = await requirePrisma().activityLog.findFirst({
      where: {
        action: ADMIN_PROMOTION_ACTIVITY.REJECTED,
        entityId: requestRow.id,
      },
      select: { metadata: true },
    });
    expect(rejectActivity?.metadata).toMatchObject({ reasonProvided: true });

    const reviewNotifications = await requirePrisma().notification.findMany({
      where: {
        targetId: requestRow.id,
        type: ADMIN_PROMOTION_NOTIFICATION.REQUESTED,
      },
      select: { resolvedAt: true, resolution: true },
    });
    expect(reviewNotifications.length).toBeGreaterThanOrEqual(1);
    for (const notification of reviewNotifications) {
      expect(notification.resolvedAt).not.toBeNull();
      expect(notification.resolution).toBe(
        AdminPromotionRequestStatus.REJECTED,
      );
    }
    expect(
      await requirePrisma().notification.count({
        where: {
          receiverId: accounts!.memberReject.id,
          targetId: requestRow.id,
          type: ADMIN_PROMOTION_NOTIFICATION.REJECTED,
        },
      }),
    ).toBe(1);

    // A rejected Member may request again subject to existing rate limits.
    const second = await clients.memberReject
      .post('/api/v1/admin-promotion-requests')
      .send({ reason: 'Second request after rejection' })
      .expect(201);
    expect(second.body).toMatchObject({
      status: AdminPromotionRequestStatus.PENDING,
      reason: 'Second request after rejection',
    });

    const myStatus = await clients.memberReject
      .get('/api/v1/admin-promotion-requests/me')
      .expect(200);
    const statusBody = myStatus.body as MyStatusBody;
    expect(statusBody.canRequest).toBe(false);
    expect(statusBody.requests).toHaveLength(2);
    expect(statusBody.requests.map((item) => item.status).sort()).toEqual(
      [
        AdminPromotionRequestStatus.PENDING,
        AdminPromotionRequestStatus.REJECTED,
      ].sort(),
    );
    expect(statusBody.latestRequest?.id).toBe(
      (second.body as PromotionRequestBody).id,
    );
    expect(
      statusBody.requests.every(
        (item) => item.requester.id === accounts!.memberReject.publicId,
      ),
    ).toBe(true);
    expect(teamAPublicId).toEqual(expect.any(String));
  }, 90_000);

  it('denies inactive and suspended accounts server-side', async () => {
    await requirePrisma().user.update({
      where: { id: accounts!.memberInactive.id },
      data: { status: UserStatus.INACTIVE },
    });
    try {
      await clients.memberInactive
        .post('/api/v1/admin-promotion-requests')
        .send({ reason: 'Inactive account request' })
        .expect(403)
        .expect((response) => {
          expect(response.body).toMatchObject({
            code: APP_ERROR_CODE.ACCOUNT_INACTIVE,
          });
        });
    } finally {
      await requirePrisma().user.update({
        where: { id: accounts!.memberInactive.id },
        data: { status: UserStatus.ACTIVE },
      });
    }

    await requirePrisma().user.update({
      where: { id: accounts!.memberSuspended.id },
      data: { status: UserStatus.SUSPENDED },
    });
    try {
      await clients.memberSuspended
        .post('/api/v1/admin-promotion-requests')
        .send({ reason: 'Suspended account request' })
        .expect(403)
        .expect((response) => {
          expect(response.body).toMatchObject({
            code: APP_ERROR_CODE.ACCOUNT_SUSPENDED,
          });
        });
    } finally {
      await requirePrisma().user.update({
        where: { id: accounts!.memberSuspended.id },
        data: { status: UserStatus.ACTIVE },
      });
    }

    expect(
      await requirePrisma().adminPromotionRequest.count({
        where: {
          requesterId: {
            in: [accounts!.memberInactive.id, accounts!.memberSuspended.id],
          },
        },
      }),
    ).toBe(0);
    await clients.adminA.get('/api/v1/admin-promotion-requests').expect(403);
  }, 90_000);

  function requirePrisma(): PrismaService {
    if (!prisma) throw new Error('PrismaService was not initialized');
    return prisma;
  }
});
