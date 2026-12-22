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
  ADMIN_PROMOTION_ERROR_CODE,
  ADMIN_PROMOTION_NOTIFICATION,
} from '../../../../src/modules/admin-promotion/admin-promotion.constant';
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
  memberRaceAR: SeededAccount;
  memberRaceApprovals: SeededAccount;
  memberStale: SeededAccount;
}

interface PromotionRequestBody {
  id: string;
  status: AdminPromotionRequestStatus;
  reviewer: { id: string } | null;
  reviewReason: string | null;
  decisionAt: string | null;
}

describe('TASK-WORKFLOW-F1 Admin promotion decision concurrency and eligibility', () => {
  const tag = randomUUID().slice(0, 12);
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let accounts: Accounts | undefined;
  let clients: {
    superAdmin: SessionClient;
    adminA: SessionClient;
    memberRaceAR: SessionClient;
    memberRaceApprovals: SessionClient;
    memberStale: SessionClient;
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
      memberRaceAR: { role: UserRole.MEMBER },
      memberRaceApprovals: { role: UserRole.MEMBER },
      memberStale: { role: UserRole.MEMBER },
    })) as unknown as Accounts;

    await prisma.team.create({
      data: {
        name: `R1 Promotion Race Team A -${tag}`,
        adminId: accounts.adminA.id,
        members: {
          create: [
            { memberId: accounts.memberRaceAR.id },
            { memberId: accounts.memberRaceApprovals.id },
            { memberId: accounts.memberStale.id },
          ],
        },
      },
    });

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
      memberRaceAR: await signInAs(server, {
        email: accounts.memberRaceAR.email,
        password: accounts.memberRaceAR.password,
      }),
      memberRaceApprovals: await signInAs(server, {
        email: accounts.memberRaceApprovals.email,
        password: accounts.memberRaceApprovals.password,
      }),
      memberStale: await signInAs(server, {
        email: accounts.memberStale.email,
        password: accounts.memberStale.password,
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

  it('allows exactly one decision when approval and rejection race for the same request', async () => {
    const created = await clients.memberRaceAR
      .post('/api/v1/admin-promotion-requests')
      .send({ reason: 'Race between approve and reject' })
      .expect(201);
    const request = created.body as PromotionRequestBody;

    const [approve, reject] = await Promise.all([
      clients.superAdmin
        .post(`/api/v1/admin-promotion-requests/${request.id}/approve`)
        .send({ note: 'approve race note' }),
      clients.superAdmin
        .post(`/api/v1/admin-promotion-requests/${request.id}/reject`)
        .send({ reason: 'reject race reason' }),
    ]);
    expect([approve.status, reject.status].sort()).toEqual([200, 409]);
    const winner = approve.status === 200 ? approve : reject;
    const loser = approve.status === 200 ? reject : approve;
    const finalStatus = (winner.body as PromotionRequestBody).status;
    expect([
      AdminPromotionRequestStatus.APPROVED,
      AdminPromotionRequestStatus.REJECTED,
    ]).toContain(finalStatus);
    expect(loser.body).toMatchObject({
      code: ADMIN_PROMOTION_ERROR_CODE.NOT_PENDING,
    });

    const requestRow =
      await requirePrisma().adminPromotionRequest.findUniqueOrThrow({
        where: { publicId: request.id },
        select: {
          id: true,
          status: true,
          reviewerId: true,
          decisionAt: true,
          requester: {
            select: {
              role: true,
              teamMembership: { select: { id: true } },
            },
          },
        },
      });
    expect(requestRow.status).toBe(finalStatus);
    expect(requestRow.reviewerId).toBe(accounts!.superAdmin.id);
    expect(requestRow.decisionAt).not.toBeNull();
    if (finalStatus === AdminPromotionRequestStatus.APPROVED) {
      expect(requestRow.requester.role).toBe(UserRole.ADMIN);
      expect(requestRow.requester.teamMembership).toBeNull();
    } else {
      expect(requestRow.requester.role).toBe(UserRole.MEMBER);
      expect(requestRow.requester.teamMembership).not.toBeNull();
    }

    const approvedActivities = await requirePrisma().activityLog.count({
      where: {
        action: ADMIN_PROMOTION_ACTIVITY.APPROVED,
        entityId: requestRow.id,
      },
    });
    const rejectedActivities = await requirePrisma().activityLog.count({
      where: {
        action: ADMIN_PROMOTION_ACTIVITY.REJECTED,
        entityId: requestRow.id,
      },
    });
    expect(approvedActivities + rejectedActivities).toBe(1);
    expect(approvedActivities).toBe(
      finalStatus === AdminPromotionRequestStatus.APPROVED ? 1 : 0,
    );
    expect(rejectedActivities).toBe(
      finalStatus === AdminPromotionRequestStatus.REJECTED ? 1 : 0,
    );

    const resultNotifications = await requirePrisma().notification.findMany({
      where: {
        receiverId: accounts!.memberRaceAR.id,
        targetId: requestRow.id,
        type: {
          in: [
            ADMIN_PROMOTION_NOTIFICATION.APPROVED,
            ADMIN_PROMOTION_NOTIFICATION.REJECTED,
          ],
        },
      },
      select: { type: true },
    });
    expect(resultNotifications).toHaveLength(1);
    expect(resultNotifications[0]?.type).toBe(
      finalStatus === AdminPromotionRequestStatus.APPROVED
        ? ADMIN_PROMOTION_NOTIFICATION.APPROVED
        : ADMIN_PROMOTION_NOTIFICATION.REJECTED,
    );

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
      expect(notification.resolution).toBe(finalStatus);
    }

    // No later decision can change the outcome.
    await clients.superAdmin
      .post(`/api/v1/admin-promotion-requests/${request.id}/approve`)
      .send({})
      .expect(409)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: ADMIN_PROMOTION_ERROR_CODE.NOT_PENDING,
        });
      });
    await clients.superAdmin
      .post(`/api/v1/admin-promotion-requests/${request.id}/reject`)
      .send({})
      .expect(409)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: ADMIN_PROMOTION_ERROR_CODE.NOT_PENDING,
        });
      });
  }, 90_000);

  it('allows only one approval when two Super Admin approvals race', async () => {
    const created = await clients.memberRaceApprovals
      .post('/api/v1/admin-promotion-requests')
      .send({ reason: 'Race between two approvals' })
      .expect(201);
    const request = created.body as PromotionRequestBody;

    const [left, right] = await Promise.all([
      clients.superAdmin
        .post(`/api/v1/admin-promotion-requests/${request.id}/approve`)
        .send({ note: 'approval one' }),
      clients.superAdmin
        .post(`/api/v1/admin-promotion-requests/${request.id}/approve`)
        .send({ note: 'approval two' }),
    ]);
    expect([left.status, right.status].sort()).toEqual([200, 409]);
    const loser = left.status === 409 ? left : right;
    expect(loser.body).toMatchObject({
      code: ADMIN_PROMOTION_ERROR_CODE.NOT_PENDING,
    });

    const user = await requirePrisma().user.findUniqueOrThrow({
      where: { id: accounts!.memberRaceApprovals.id },
      select: { role: true, teamMembership: { select: { id: true } } },
    });
    expect(user.role).toBe(UserRole.ADMIN);
    expect(user.teamMembership).toBeNull();

    const requestRow =
      await requirePrisma().adminPromotionRequest.findUniqueOrThrow({
        where: { publicId: request.id },
        select: { id: true, status: true },
      });
    expect(requestRow.status).toBe(AdminPromotionRequestStatus.APPROVED);
    expect(
      await requirePrisma().activityLog.count({
        where: {
          action: ADMIN_PROMOTION_ACTIVITY.APPROVED,
          entityId: requestRow.id,
        },
      }),
    ).toBe(1);
    expect(
      await requirePrisma().notification.count({
        where: {
          receiverId: accounts!.memberRaceApprovals.id,
          targetId: requestRow.id,
          type: ADMIN_PROMOTION_NOTIFICATION.APPROVED,
        },
      }),
    ).toBe(1);
  }, 90_000);

  it('blocks decisions when the requester becomes inactive or suspended', async () => {
    const created = await clients.memberStale
      .post('/api/v1/admin-promotion-requests')
      .send({ reason: 'Request before account changes' })
      .expect(201);
    const request = created.body as PromotionRequestBody;
    const requestRow =
      await requirePrisma().adminPromotionRequest.findUniqueOrThrow({
        where: { publicId: request.id },
        select: { id: true },
      });

    await requirePrisma().user.update({
      where: { id: accounts!.memberStale.id },
      data: { status: UserStatus.INACTIVE },
    });
    try {
      await clients.superAdmin
        .post(`/api/v1/admin-promotion-requests/${request.id}/approve`)
        .send({})
        .expect(409)
        .expect((response) => {
          expect(response.body).toMatchObject({
            code: ADMIN_PROMOTION_ERROR_CODE.REQUESTER_NOT_ELIGIBLE,
          });
        });
    } finally {
      await requirePrisma().user.update({
        where: { id: accounts!.memberStale.id },
        data: { status: UserStatus.SUSPENDED },
      });
    }
    try {
      await clients.superAdmin
        .post(`/api/v1/admin-promotion-requests/${request.id}/approve`)
        .send({})
        .expect(409)
        .expect((response) => {
          expect(response.body).toMatchObject({
            code: ADMIN_PROMOTION_ERROR_CODE.REQUESTER_NOT_ELIGIBLE,
          });
        });
    } finally {
      await requirePrisma().user.update({
        where: { id: accounts!.memberStale.id },
        data: { status: UserStatus.ACTIVE },
      });
    }

    const stillPending =
      await requirePrisma().adminPromotionRequest.findUniqueOrThrow({
        where: { publicId: request.id },
        select: {
          status: true,
          requester: {
            select: {
              role: true,
              teamMembership: { select: { id: true } },
            },
          },
        },
      });
    expect(stillPending.status).toBe(AdminPromotionRequestStatus.PENDING);
    expect(stillPending.requester.role).toBe(UserRole.MEMBER);
    expect(stillPending.requester.teamMembership).not.toBeNull();
    expect(
      await requirePrisma().activityLog.count({
        where: {
          action: ADMIN_PROMOTION_ACTIVITY.APPROVED,
          entityId: requestRow.id,
        },
      }),
    ).toBe(0);
    expect(
      await requirePrisma().notification.count({
        where: {
          receiverId: accounts!.memberStale.id,
          targetId: requestRow.id,
          type: ADMIN_PROMOTION_NOTIFICATION.APPROVED,
        },
      }),
    ).toBe(0);
    const reviewNotifications = await requirePrisma().notification.findMany({
      where: {
        targetId: requestRow.id,
        type: ADMIN_PROMOTION_NOTIFICATION.REQUESTED,
      },
      select: { resolvedAt: true },
    });
    expect(
      reviewNotifications.every(
        (notification) => notification.resolvedAt === null,
      ),
    ).toBe(true);
  }, 90_000);

  function requirePrisma(): PrismaService {
    if (!prisma) throw new Error('PrismaService was not initialized');
    return prisma;
  }
});
