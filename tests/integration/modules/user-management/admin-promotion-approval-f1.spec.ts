import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  AdminPromotionRequestStatus,
  TaskBatchRecipientMode,
  TaskBatchScope,
  TaskCompletionMode,
  TaskPriority,
  TaskRecurrenceFrequency,
  TaskReviewAction,
  TaskScope,
  TaskStatus,
  UserRole,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import {
  ADMIN_PROMOTION_ACTIVITY,
  ADMIN_PROMOTION_BLOCKER,
  ADMIN_PROMOTION_ERROR_CODE,
  ADMIN_PROMOTION_NOTIFICATION,
  ADMIN_PROMOTION_NOTIFICATION_TARGET,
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
  memberApprove: SeededAccount;
  memberDup: SeededAccount;
  memberBlocked: SeededAccount;
  memberOther: SeededAccount;
}

interface PromotionRequestBody {
  id: string;
  requestedRole: string;
  reason: string;
  status: string;
  requester: {
    id: string;
    role: string;
    status: string;
    team: { id: string; name: string } | null;
  };
  reviewer: { id: string; name: string } | null;
  reviewReason: string | null;
  decisionAt: string | null;
}

interface MyStatusBody {
  canRequest: boolean;
  latestRequest: PromotionRequestBody | null;
  requests: PromotionRequestBody[];
}

interface NotificationListBody {
  data: {
    type: string;
    targetType: string | null;
    targetId: string | null;
    resolvedAt: string | null;
    resolution: string | null;
  }[];
}

describe('TASK-WORKFLOW-F1 Admin promotion approval, blockers and authorization', () => {
  const tag = randomUUID().slice(0, 12);
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let accounts: Accounts | undefined;
  let teamAId: string;
  let teamAPublicId: string;
  let clients: Record<keyof Accounts, SessionClient>;
  let approveRequest: PromotionRequestBody;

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
      memberApprove: { role: UserRole.MEMBER },
      memberDup: { role: UserRole.MEMBER },
      memberBlocked: { role: UserRole.MEMBER },
      memberOther: { role: UserRole.MEMBER },
    })) as unknown as Accounts;

    const teamA = await prisma.team.create({
      data: {
        name: `R1 Promotion Team A -${tag}`,
        adminId: accounts.adminA.id,
        members: {
          create: [
            { memberId: accounts.memberApprove.id },
            { memberId: accounts.memberDup.id },
            { memberId: accounts.memberBlocked.id },
            { memberId: accounts.memberOther.id },
          ],
        },
      },
      select: { id: true, publicId: true },
    });
    teamAId = teamA.id;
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
      memberApprove: await signInAs(server, {
        email: accounts.memberApprove.email,
        password: accounts.memberApprove.password,
      }),
      memberDup: await signInAs(server, {
        email: accounts.memberDup.email,
        password: accounts.memberDup.password,
      }),
      memberBlocked: await signInAs(server, {
        email: accounts.memberBlocked.email,
        password: accounts.memberBlocked.password,
      }),
      memberOther: await signInAs(server, {
        email: accounts.memberOther.email,
        password: accounts.memberOther.password,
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

  it('accepts an active Member request and blocks sequential or concurrent duplicate pending requests', async () => {
    const created = await clients.memberApprove
      .post('/api/v1/admin-promotion-requests')
      .send({ reason: 'Ready to help administer the team.' })
      .expect(201);
    approveRequest = created.body as PromotionRequestBody;
    expect(approveRequest).toMatchObject({
      requestedRole: UserRole.ADMIN,
      status: AdminPromotionRequestStatus.PENDING,
      reason: 'Ready to help administer the team.',
      requester: {
        id: accounts!.memberApprove.publicId,
        role: UserRole.MEMBER,
        team: { id: teamAPublicId },
      },
    });

    const [left, right] = await Promise.all([
      clients.memberDup
        .post('/api/v1/admin-promotion-requests')
        .send({ reason: 'Concurrent duplicate request A' }),
      clients.memberDup
        .post('/api/v1/admin-promotion-requests')
        .send({ reason: 'Concurrent duplicate request B' }),
    ]);
    expect([left.status, right.status].sort()).toEqual([201, 409]);
    const winner = left.status === 201 ? left : right;
    const loser = left.status === 201 ? right : left;
    expect(winner.body).toMatchObject({
      status: AdminPromotionRequestStatus.PENDING,
      requester: { id: accounts!.memberDup.publicId },
    });
    expect(loser.body).toMatchObject({
      code: ADMIN_PROMOTION_ERROR_CODE.ALREADY_PENDING,
    });

    const pendingRows = await requirePrisma().adminPromotionRequest.findMany({
      where: {
        requesterId: {
          in: [accounts!.memberApprove.id, accounts!.memberDup.id],
        },
        status: AdminPromotionRequestStatus.PENDING,
      },
      select: { requesterId: true },
    });
    expect(pendingRows).toHaveLength(2);
  }, 60_000);

  it('notifies Super Admins, exposes a Super Admin-only list/detail, and protects other users’ requests', async () => {
    const notifications = await clients.superAdmin
      .get('/api/v1/notifications?limit=100')
      .expect(200);
    const requestNotification = (
      notifications.body as NotificationListBody
    ).data.find(
      (item) =>
        item.type === ADMIN_PROMOTION_NOTIFICATION.REQUESTED &&
        item.targetId === approveRequest.id,
    );
    expect(requestNotification).toMatchObject({
      targetType: ADMIN_PROMOTION_NOTIFICATION_TARGET.REVIEW,
      resolvedAt: null,
      resolution: null,
    });

    const list = await clients.superAdmin
      .get('/api/v1/admin-promotion-requests?status=PENDING&q=memberApprove')
      .expect(200);
    const listBody = list.body as { data: PromotionRequestBody[] };
    expect(listBody.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: approveRequest.id,
          status: AdminPromotionRequestStatus.PENDING,
        }),
      ]),
    );

    const detail = await clients.superAdmin
      .get(`/api/v1/admin-promotion-requests/${approveRequest.id}`)
      .expect(200);
    expect(detail.body).toMatchObject({
      id: approveRequest.id,
      requester: { id: accounts!.memberApprove.publicId },
    });

    // Non-Super-Admin roles cannot list, inspect or decide any request.
    for (const client of [clients.adminA, clients.memberOther]) {
      await client.get('/api/v1/admin-promotion-requests').expect(403);
      await client
        .get(`/api/v1/admin-promotion-requests/${approveRequest.id}`)
        .expect(403);
      await client
        .post(`/api/v1/admin-promotion-requests/${approveRequest.id}/approve`)
        .send({})
        .expect(403);
      await client
        .post(`/api/v1/admin-promotion-requests/${approveRequest.id}/reject`)
        .send({})
        .expect(403);
    }

    // Cross-user privacy: another Member sees only their own request state.
    const otherStatus = await clients.memberOther
      .get('/api/v1/admin-promotion-requests/me')
      .expect(200);
    expect(otherStatus.body as MyStatusBody).toEqual({
      canRequest: true,
      latestRequest: null,
      requests: [],
    });

    const approveStatus = await clients.memberApprove
      .get('/api/v1/admin-promotion-requests/me')
      .expect(200);
    const approveStatusBody = approveStatus.body as MyStatusBody;
    expect(approveStatusBody.canRequest).toBe(false);
    expect(approveStatusBody.latestRequest?.id).toBe(approveRequest.id);
    expect(
      approveStatusBody.requests.every(
        (request) => request.requester.id === accounts!.memberApprove.publicId,
      ),
    ).toBe(true);

    // Admin and Super Admin can read their own status but cannot request.
    const adminStatus = await clients.adminA
      .get('/api/v1/admin-promotion-requests/me')
      .expect(200);
    expect((adminStatus.body as MyStatusBody).canRequest).toBe(false);
  }, 60_000);

  it('approves a safe Member atomically: role changes, TeamMember is removed, historical attribution stays and no Team authority is granted', async () => {
    // Historical completed work attributed to the Member before promotion.
    const historicalTask = await requirePrisma().task.create({
      data: {
        referenceCode: `PROMO-HIST-${tag}`,
        title: `R1 historical task -${tag}`,
        priority: TaskPriority.MEDIUM,
        status: TaskStatus.COMPLETED,
        scope: TaskScope.TEAM,
        teamId: teamAId,
        createdById: accounts!.adminA.id,
        completionMode: TaskCompletionMode.REVIEW_REQUIRED,
        reviewerUserId: accounts!.adminA.id,
        completedAt: new Date(),
        assignments: {
          create: {
            responsibleUserId: accounts!.memberApprove.id,
            assignedById: accounts!.adminA.id,
          },
        },
        submissions: {
          create: {
            submittedById: accounts!.memberApprove.id,
            version: 1,
            submissionText: 'historical completed submission',
            reviews: {
              create: {
                reviewerId: accounts!.adminA.id,
                action: TaskReviewAction.APPROVE,
              },
            },
          },
        },
      },
      select: { id: true, publicId: true, teamId: true },
    });

    const approved = await clients.superAdmin
      .post(`/api/v1/admin-promotion-requests/${approveRequest.id}/approve`)
      .send({ note: 'Approved by Super Admin' })
      .expect(200);
    expect(approved.body).toMatchObject({
      id: approveRequest.id,
      status: AdminPromotionRequestStatus.APPROVED,
      reviewReason: 'Approved by Super Admin',
      reviewer: { id: accounts!.superAdmin.publicId },
      decisionAt: expect.any(String) as string,
    });

    const user = await requirePrisma().user.findUniqueOrThrow({
      where: { id: accounts!.memberApprove.id },
      select: {
        role: true,
        teamMembership: { select: { id: true } },
        administeredTeams: { select: { id: true } },
      },
    });
    expect(user.role).toBe(UserRole.ADMIN);
    expect(user.teamMembership).toBeNull();
    expect(user.administeredTeams).toHaveLength(0);

    const team = await requirePrisma().team.findUniqueOrThrow({
      where: { id: teamAId },
      select: {
        adminId: true,
        members: { where: { memberId: accounts!.memberApprove.id } },
      },
    });
    expect(team.adminId).toBe(accounts!.adminA.id);
    expect(team.members).toHaveLength(0);

    const preserved = await requirePrisma().task.findUniqueOrThrow({
      where: { id: historicalTask.id },
      select: {
        teamId: true,
        status: true,
        assignments: {
          select: { responsibleUserId: true, unassignedAt: true },
        },
      },
    });
    expect(preserved.teamId).toBe(teamAId);
    expect(preserved.status).toBe(TaskStatus.COMPLETED);
    expect(preserved.assignments).toEqual([
      { responsibleUserId: accounts!.memberApprove.id, unassignedAt: null },
    ]);

    // Existing session cookie now observes the promoted role from trusted
    // viewer, with no Team authority, and server enforcement follows it.
    const viewer = await clients.memberApprove
      .get('/api/v1/viewer/me')
      .expect(200);
    expect(viewer.body).toMatchObject({
      role: UserRole.ADMIN,
      scope: { type: 'ADMIN', teamIds: [] },
    });
    const profile = await clients.memberApprove
      .get('/api/v1/profile')
      .expect(200);
    expect(profile.body).toMatchObject({
      role: UserRole.ADMIN,
      team: null,
      administeredTeams: [],
    });
    // Historical attribution to the member's own completed Task remains
    // readable, but no Team A authority is granted over unrelated Team work.
    const ownHistorical = await clients.memberApprove
      .get(`/api/v1/tasks/${historicalTask.publicId}`)
      .expect(200);
    expect(ownHistorical.body).toMatchObject({
      id: historicalTask.publicId,
      team: { id: teamAPublicId },
    });
    const unrelatedTeamTask = await requirePrisma().task.create({
      data: {
        referenceCode: `PROMO-UNRELATED-${tag}`,
        title: `R1 unrelated team task -${tag}`,
        status: TaskStatus.PENDING,
        scope: TaskScope.TEAM,
        teamId: teamAId,
        createdById: accounts!.adminA.id,
        completionMode: TaskCompletionMode.REVIEW_REQUIRED,
        reviewerUserId: accounts!.adminA.id,
      },
      select: { publicId: true },
    });
    await clients.memberApprove
      .get(`/api/v1/tasks/${unrelatedTeamTask.publicId}`)
      .expect(404);
    await clients.memberApprove
      .patch(`/api/v1/tasks/${unrelatedTeamTask.publicId}`)
      .send({ title: 'promoted admin edit attempt' })
      .expect(404);
    await clients.memberApprove.get('/api/v1/tasks/categories').expect(200);
    await clients.memberApprove
      .post('/api/v1/admin-promotion-requests')
      .send({ reason: 'Now an Admin' })
      .expect(403);
    const me = await clients.memberApprove
      .get('/api/v1/admin-promotion-requests/me')
      .expect(200);
    expect((me.body as MyStatusBody).canRequest).toBe(false);

    // Notifications and audit trail are resolved/emitted exactly once.
    const reviewNotification =
      await requirePrisma().notification.findFirstOrThrow({
        where: {
          receiverId: accounts!.superAdmin.id,
          type: ADMIN_PROMOTION_NOTIFICATION.REQUESTED,
          targetId: (
            await requirePrisma().adminPromotionRequest.findUniqueOrThrow({
              where: { publicId: approveRequest.id },
              select: { id: true },
            })
          ).id,
        },
        select: { resolvedAt: true, resolution: true },
      });
    expect(reviewNotification.resolvedAt).not.toBeNull();
    expect(reviewNotification.resolution).toBe(
      AdminPromotionRequestStatus.APPROVED,
    );

    const resultNotifications = await clients.memberApprove
      .get('/api/v1/notifications?limit=50')
      .expect(200);
    expect(
      (resultNotifications.body as NotificationListBody).data.filter(
        (item) =>
          item.type === ADMIN_PROMOTION_NOTIFICATION.APPROVED &&
          item.targetId === approveRequest.id,
      ),
    ).toHaveLength(1);

    const requestRow =
      await requirePrisma().adminPromotionRequest.findUniqueOrThrow({
        where: { publicId: approveRequest.id },
        select: { id: true },
      });
    const activities = await requirePrisma().activityLog.findMany({
      where: {
        action: ADMIN_PROMOTION_ACTIVITY.APPROVED,
        entityId: requestRow.id,
      },
      select: { metadata: true },
    });
    expect(activities).toHaveLength(1);
    expect(activities[0]?.metadata).toMatchObject({
      previousRole: UserRole.MEMBER,
      newRole: UserRole.ADMIN,
      teamMembershipRemoved: true,
    });

    // A decided request cannot be decided again.
    await clients.superAdmin
      .post(`/api/v1/admin-promotion-requests/${approveRequest.id}/approve`)
      .send({})
      .expect(409)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: ADMIN_PROMOTION_ERROR_CODE.NOT_PENDING,
        });
      });
  }, 90_000);

  it('blocks unresolved work with all blocker codes, then approves once blockers are resolved', async () => {
    const created = await clients.memberBlocked
      .post('/api/v1/admin-promotion-requests')
      .send({ reason: 'Promote after clearing work' })
      .expect(201);
    const request = created.body as PromotionRequestBody;

    // 1. Active task assignment.
    await requirePrisma().task.create({
      data: {
        referenceCode: `PROMO-ACTIVE-${tag}`,
        title: `R1 active task -${tag}`,
        status: TaskStatus.IN_PROGRESS,
        scope: TaskScope.TEAM,
        teamId: teamAId,
        createdById: accounts!.adminA.id,
        completionMode: TaskCompletionMode.REVIEW_REQUIRED,
        reviewerUserId: accounts!.adminA.id,
        assignments: {
          create: {
            responsibleUserId: accounts!.memberBlocked.id,
            assignedById: accounts!.adminA.id,
          },
        },
      },
    });
    // 2. Pending submission on a SUBMITTED task.
    await requirePrisma().task.create({
      data: {
        referenceCode: `PROMO-SUBMITTED-${tag}`,
        title: `R1 submitted task -${tag}`,
        status: TaskStatus.SUBMITTED,
        scope: TaskScope.TEAM,
        teamId: teamAId,
        createdById: accounts!.adminA.id,
        completionMode: TaskCompletionMode.REVIEW_REQUIRED,
        reviewerUserId: accounts!.adminA.id,
        assignments: {
          create: {
            responsibleUserId: accounts!.memberBlocked.id,
            assignedById: accounts!.adminA.id,
          },
        },
        submissions: {
          create: {
            submittedById: accounts!.memberBlocked.id,
            version: 1,
            submissionText: 'pending review submission',
          },
        },
      },
    });
    // 3. Pending review obligation for a Teamless Task.
    await requirePrisma().task.create({
      data: {
        referenceCode: `PROMO-REVIEW-${tag}`,
        title: `R1 review obligation task -${tag}`,
        status: TaskStatus.SUBMITTED,
        scope: TaskScope.GLOBAL,
        createdById: accounts!.superAdmin.id,
        completionMode: TaskCompletionMode.REVIEW_REQUIRED,
        reviewerUserId: accounts!.memberBlocked.id,
        assignments: {
          create: {
            responsibleUserId: accounts!.memberOther.id,
            assignedById: accounts!.superAdmin.id,
          },
        },
        submissions: {
          create: {
            submittedById: accounts!.memberOther.id,
            version: 1,
            submissionText: 'awaiting memberBlocked review',
          },
        },
      },
    });
    // 4. Active Team recurrence responsibility.
    const anchor = new Date(Date.now() + 86_400_000);
    const teamRecurrence = await requirePrisma().taskRecurrence.create({
      data: {
        frequency: TaskRecurrenceFrequency.WEEKLY,
        scope: TaskScope.TEAM,
        createdById: accounts!.adminA.id,
        defaultResponsibleUserId: accounts!.memberBlocked.id,
        teamId: teamAId,
        title: `R1 blocker recurrence -${tag}`,
        anchorDueAt: anchor,
        anchorLocalTime: '09:00',
        nextOccurrenceAt: anchor,
        reminderLeadMinutes: 60,
      },
      select: { id: true },
    });
    // 5. Active selected-individual batch recurrence.
    const batchRecurrence = await requirePrisma().taskBatchRecurrence.create({
      data: {
        createdById: accounts!.superAdmin.id,
        scope: TaskBatchScope.GLOBAL,
        recipientMode: TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
        title: `R1 blocker batch recurrence -${tag}`,
        frequency: TaskRecurrenceFrequency.WEEKLY,
        anchorDueAt: anchor,
        anchorLocalTime: '10:00',
        nextOccurrenceAt: anchor,
        reminderLeadMinutes: null,
        selectedRecipients: {
          create: { userId: accounts!.memberBlocked.id },
        },
      },
      select: { id: true },
    });

    const blocked = await clients.superAdmin
      .post(`/api/v1/admin-promotion-requests/${request.id}/approve`)
      .send({})
      .expect(409);
    expect(blocked.body).toMatchObject({
      code: ADMIN_PROMOTION_ERROR_CODE.BLOCKED_BY_UNRESOLVED_WORK,
      details: {
        blockers: expect.arrayContaining([
          expect.objectContaining({
            code: ADMIN_PROMOTION_BLOCKER.ACTIVE_TASK_ASSIGNMENTS,
            count: 2,
          }),
          expect.objectContaining({
            code: ADMIN_PROMOTION_BLOCKER.PENDING_SUBMISSIONS,
            count: 1,
          }),
          expect.objectContaining({
            code: ADMIN_PROMOTION_BLOCKER.PENDING_REVIEW_OBLIGATIONS,
            count: 1,
          }),
          expect.objectContaining({
            code: ADMIN_PROMOTION_BLOCKER.ACTIVE_TEAM_RECURRENCES,
            count: 1,
          }),
          expect.objectContaining({
            code: ADMIN_PROMOTION_BLOCKER.ACTIVE_BATCH_RECURRENCES,
            count: 1,
          }),
        ]) as unknown,
      },
    });

    // Promotion transaction left the Member and Team unchanged.
    const stillMember = await requirePrisma().user.findUniqueOrThrow({
      where: { id: accounts!.memberBlocked.id },
      select: { role: true, teamMembership: { select: { id: true } } },
    });
    expect(stillMember.role).toBe(UserRole.MEMBER);
    expect(stillMember.teamMembership).not.toBeNull();

    // Resolve every blocker and retry.
    await requirePrisma().task.updateMany({
      where: {
        OR: [
          {
            assignments: {
              some: { responsibleUserId: accounts!.memberBlocked.id },
            },
          },
          { reviewerUserId: accounts!.memberBlocked.id },
        ],
      },
      data: { status: TaskStatus.COMPLETED, completedAt: new Date() },
    });
    await requirePrisma().taskRecurrence.update({
      where: { id: teamRecurrence.id },
      data: { isActive: false },
    });
    await requirePrisma().taskBatchRecurrence.update({
      where: { id: batchRecurrence.id },
      data: { isActive: false },
    });

    const approved = await clients.superAdmin
      .post(`/api/v1/admin-promotion-requests/${request.id}/approve`)
      .send({})
      .expect(200);
    expect(approved.body).toMatchObject({
      status: AdminPromotionRequestStatus.APPROVED,
    });
    const promoted = await requirePrisma().user.findUniqueOrThrow({
      where: { id: accounts!.memberBlocked.id },
      select: { role: true, teamMembership: { select: { id: true } } },
    });
    expect(promoted.role).toBe(UserRole.ADMIN);
    expect(promoted.teamMembership).toBeNull();
  }, 120_000);

  function requirePrisma(): PrismaService {
    if (!prisma) throw new Error('PrismaService was not initialized');
    return prisma;
  }
});
