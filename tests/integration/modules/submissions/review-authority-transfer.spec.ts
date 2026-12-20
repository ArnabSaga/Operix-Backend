import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { PrismaClient } from '../../../../generated/prisma/client';
import {
  TaskCompletionMode,
  TaskPriority,
  TaskReviewAction,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { PrismaService } from '../../../../src/database/prisma.service';
import { ActivityService } from '../../../../src/modules/activity/activity.service';
import { DashboardService } from '../../../../src/modules/dashboard/dashboard.service';
import { NotificationService } from '../../../../src/modules/notification/notification.service';
import { ReviewService } from '../../../../src/modules/submission/review.service';
import { SubmissionAiService } from '../../../../src/modules/submission/submission-ai.service';
import { SubmissionService } from '../../../../src/modules/submission/submission.service';
import { TaskAttachmentService } from '../../../../src/modules/task/task-attachment.service';
import { TaskService } from '../../../../src/modules/task/task.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;

interface Fixture {
  prefix: string;
  superAdminId: string;
  adminAId: string;
  adminBId: string;
  adminCId: string;
  memberA1Id: string;
  teamAId: string;
  performanceAdminId: string;
  teamTaskPublicId: string;
  teamTaskId: string;
  teamlessTaskPublicId: string;
  userIds: string[];
}

interface Services {
  submissions: SubmissionService;
  reviews: ReviewService;
  tasks: TaskService;
  attachments: TaskAttachmentService;
  ai: SubmissionAiService;
  dashboard: DashboardService;
  assertEnabled: jest.Mock;
}

describe('Team transfer reviewer authority', () => {
  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;
  let services: Services | undefined;

  beforeAll(async () => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
    await cleanupFixtures(prisma);
  }, 60_000);

  beforeEach(async () => {
    const client = requirePrisma(prisma);
    fixture = await createFixture(client);
    services = createServices(client);
  }, 60_000);

  afterEach(async () => {
    if (!prisma) return;
    await cleanupFixtures(prisma);
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
  }, 60_000);

  it('lets the current Team Admin read and approve a pending Team submission', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);
    const currentAdmin = adminViewer(client, testFixture.adminAId);

    const submission = await testServices.submissions.createSubmission(
      memberViewer(testFixture),
      testFixture.teamTaskPublicId,
      { submissionText: 'Batch record completed.' },
    );

    await expect(
      testServices.submissions.getSubmission(await currentAdmin, submission.id),
    ).resolves.toMatchObject({ id: submission.id });

    const list = await testServices.submissions.listTaskSubmissions(
      await currentAdmin,
      testFixture.teamTaskPublicId,
      { page: 1, limit: 10 },
    );
    expect(list.meta.total).toBe(1);

    await expect(
      testServices.reviews.createReview(await currentAdmin, submission.id, {
        action: TaskReviewAction.APPROVE,
      }),
    ).resolves.toMatchObject({ action: TaskReviewAction.APPROVE });

    const stored = await client.task.findUniqueOrThrow({
      where: { id: testFixture.teamTaskId },
      select: {
        status: true,
        createdById: true,
        reviewerUserId: true,
        submissions: { select: { reviews: { select: { reviewerId: true } } } },
      },
    });
    expect(stored.status).toBe(TaskStatus.COMPLETED);
    expect(stored.submissions[0]?.reviews[0]?.reviewerId).toBe(
      testFixture.adminAId,
    );
    // Attribution is never rewritten by review.
    expect(stored.createdById).toBe(testFixture.adminAId);
    expect(stored.reviewerUserId).toBe(testFixture.adminAId);
  }, 60_000);

  it('revokes every review capability from the former Team Admin after transfer', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);

    const submission = await testServices.submissions.createSubmission(
      memberViewer(testFixture),
      testFixture.teamTaskPublicId,
      { submissionText: 'Batch record completed.' },
    );
    await transferTeamAdmin(client, testFixture.teamAId, testFixture.adminBId);

    // A real request resolves the viewer after the transfer commits, so the
    // Admin scope no longer contains the Team.
    const postTransferFormerAdmin = await adminViewer(
      client,
      testFixture.adminAId,
    );

    const before = await reviewSnapshot(client, testFixture, submission.id);

    await expectNotFound(
      testServices.submissions.getSubmission(
        postTransferFormerAdmin,
        submission.id,
      ),
    );
    await expectNotFound(
      testServices.submissions.listSubmissionAttachments(
        postTransferFormerAdmin,
        submission.id,
      ),
    );
    await expectNotFound(
      testServices.tasks.getTask(
        postTransferFormerAdmin,
        testFixture.teamTaskPublicId,
      ),
    );
    await expectNotFound(
      testServices.attachments.listTaskAttachments(
        postTransferFormerAdmin,
        testFixture.teamTaskPublicId,
      ),
    );

    const list = await testServices.submissions.listTaskSubmissions(
      postTransferFormerAdmin,
      testFixture.teamTaskPublicId,
      { page: 1, limit: 10 },
    );
    expect(list.meta.total).toBe(0);

    await expectNotFound(
      testServices.reviews.createReview(
        postTransferFormerAdmin,
        submission.id,
        {
          action: TaskReviewAction.APPROVE,
        },
      ),
    );
    await expectNotFound(
      testServices.reviews.createReview(
        postTransferFormerAdmin,
        submission.id,
        {
          action: TaskReviewAction.REQUEST_REVISION,
          feedback: 'Please redo this.',
        },
      ),
    );
    await expectNotFound(
      testServices.ai.analyze(postTransferFormerAdmin, submission.id),
    );
    // The AI gate runs before any provider work.
    expect(testServices.assertEnabled).not.toHaveBeenCalled();

    expect(await reviewSnapshot(client, testFixture, submission.id)).toEqual(
      before,
    );
  }, 60_000);

  it('grants the newly appointed Team Admin access and approval', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);

    const submission = await testServices.submissions.createSubmission(
      memberViewer(testFixture),
      testFixture.teamTaskPublicId,
      { submissionText: 'Batch record completed.' },
    );
    await transferTeamAdmin(client, testFixture.teamAId, testFixture.adminBId);
    const appointedAdmin = await adminViewer(client, testFixture.adminBId);

    await expect(
      testServices.submissions.getSubmission(appointedAdmin, submission.id),
    ).resolves.toMatchObject({ id: submission.id });

    const list = await testServices.submissions.listTaskSubmissions(
      appointedAdmin,
      testFixture.teamTaskPublicId,
      { page: 1, limit: 10 },
    );
    expect(list.meta.total).toBe(1);

    await testServices.reviews.createReview(appointedAdmin, submission.id, {
      action: TaskReviewAction.APPROVE,
    });

    const stored = await client.task.findUniqueOrThrow({
      where: { id: testFixture.teamTaskId },
      select: {
        status: true,
        createdById: true,
        reviewerUserId: true,
        submissions: { select: { reviews: { select: { reviewerId: true } } } },
      },
    });
    expect(stored.status).toBe(TaskStatus.COMPLETED);
    expect(stored.submissions[0]?.reviews[0]?.reviewerId).toBe(
      testFixture.adminBId,
    );
    // Historical attribution stays with the predecessor.
    expect(stored.createdById).toBe(testFixture.adminAId);
    expect(stored.reviewerUserId).toBe(testFixture.adminAId);
  }, 60_000);

  it('preserves the historical reviewer identity across a transfer', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);
    const previousAdmin = await adminViewer(client, testFixture.adminAId);

    const submission = await testServices.submissions.createSubmission(
      memberViewer(testFixture),
      testFixture.teamTaskPublicId,
      { submissionText: 'Batch record completed.' },
    );
    await testServices.reviews.createReview(previousAdmin, submission.id, {
      action: TaskReviewAction.APPROVE,
    });

    await transferTeamAdmin(client, testFixture.teamAId, testFixture.adminBId);

    const stored = await client.task.findUniqueOrThrow({
      where: { id: testFixture.teamTaskId },
      select: {
        status: true,
        reviewerUserId: true,
        submissions: {
          select: { reviews: { select: { reviewerId: true } } },
        },
      },
    });
    expect(stored.status).toBe(TaskStatus.COMPLETED);
    expect(stored.reviewerUserId).toBe(testFixture.adminAId);
    expect(stored.submissions[0]?.reviews[0]?.reviewerId).toBe(
      testFixture.adminAId,
    );

    // The new Team Admin can still read the completed record.
    await expect(
      testServices.submissions.getSubmission(
        await adminViewer(client, testFixture.adminBId),
        submission.id,
      ),
    ).resolves.toBeDefined();
  }, 60_000);

  it('routes new review notifications to the new Team Admin only', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);

    await transferTeamAdmin(client, testFixture.teamAId, testFixture.adminBId);

    await testServices.submissions.createSubmission(
      memberViewer(testFixture),
      testFixture.teamTaskPublicId,
      { submissionText: 'Batch record completed.' },
    );

    const notifications = await client.notification.findMany({
      where: { type: 'TASK_SUBMITTED' },
      select: { receiverId: true },
    });
    expect(notifications).toEqual([{ receiverId: testFixture.adminBId }]);
  }, 60_000);

  it('preserves the submission without notifying anyone when no eligible Team Admin exists', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);

    await client.user.update({
      where: { id: testFixture.adminAId },
      data: { status: UserStatus.SUSPENDED },
    });

    const submission = await testServices.submissions.createSubmission(
      memberViewer(testFixture),
      testFixture.teamTaskPublicId,
      { submissionText: 'Batch record completed.' },
    );

    const stored = await client.taskSubmission.findUniqueOrThrow({
      where: { publicId: submission.id },
      select: { id: true },
    });
    expect(stored.id).toBeTruthy();

    const notifications = await client.notification.findMany({
      where: { type: 'TASK_SUBMITTED' },
      select: { receiverId: true },
    });
    expect(notifications).toEqual([]);

    // Submission state and history were still written.
    const task = await client.task.findUniqueOrThrow({
      where: { id: testFixture.teamTaskId },
      select: { status: true, statusHistory: { select: { toStatus: true } } },
    });
    expect(task.status).toBe(TaskStatus.SUBMITTED);
    expect(task.statusHistory.map((entry) => entry.toStatus)).toContain(
      TaskStatus.SUBMITTED,
    );
  }, 60_000);

  it('keeps Teamless review authority with the named reviewer', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);

    const submission = await testServices.submissions.createSubmission(
      adminViewerFor(testFixture, testFixture.performanceAdminId),
      testFixture.teamlessTaskPublicId,
      { submissionText: 'Upward review report.' },
    );

    // A Team Admin who is not the named reviewer stays out.
    await expectNotFound(
      testServices.submissions.getSubmission(
        await adminViewer(client, testFixture.adminAId),
        submission.id,
      ),
    );
    await expectNotFound(
      testServices.reviews.createReview(
        await adminViewer(client, testFixture.adminAId),
        submission.id,
        { action: TaskReviewAction.APPROVE },
      ),
    );

    await expect(
      testServices.reviews.createReview(
        superAdminViewer(testFixture),
        submission.id,
        { action: TaskReviewAction.APPROVE },
      ),
    ).resolves.toMatchObject({ action: TaskReviewAction.APPROVE });
  }, 60_000);

  it('keeps the Team review queue and dashboard counts on the current Team Admin', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);

    await testServices.submissions.createSubmission(
      memberViewer(testFixture),
      testFixture.teamTaskPublicId,
      { submissionText: 'Batch record completed.' },
    );

    const beforeFormer = await testServices.dashboard.getOverview(
      await adminViewer(client, testFixture.adminAId),
    );
    const beforeAppointed = await testServices.dashboard.getOverview(
      await adminViewer(client, testFixture.adminBId),
    );
    expect(reviewQueueOf(beforeFormer)).toBe(1);
    expect(reviewQueueOf(beforeAppointed)).toBe(0);

    await transferTeamAdmin(client, testFixture.teamAId, testFixture.adminBId);

    const afterFormer = await testServices.dashboard.getOverview(
      await adminViewer(client, testFixture.adminAId),
    );
    const afterAppointed = await testServices.dashboard.getOverview(
      await adminViewer(client, testFixture.adminBId),
    );
    expect(reviewQueueOf(afterFormer)).toBe(0);
    expect(reviewQueueOf(afterAppointed)).toBe(1);
  }, 60_000);

  it('rejects every concurrent stale review after the transfer commits', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);

    const submission = await testServices.submissions.createSubmission(
      memberViewer(testFixture),
      testFixture.teamTaskPublicId,
      { submissionText: 'Batch record completed.' },
    );
    const formerAdmin = await adminViewer(client, testFixture.adminAId);

    await transferTeamAdmin(client, testFixture.teamAId, testFixture.adminBId);

    const results = await Promise.allSettled([
      testServices.reviews.createReview(formerAdmin, submission.id, {
        action: TaskReviewAction.APPROVE,
      }),
      testServices.reviews.createReview(formerAdmin, submission.id, {
        action: TaskReviewAction.APPROVE,
      }),
      testServices.reviews.createReview(formerAdmin, submission.id, {
        action: TaskReviewAction.REQUEST_REVISION,
      }),
    ]);

    for (const result of results) {
      expect(result.status).toBe('rejected');
      const error = (result as PromiseRejectedResult).reason as {
        getStatus: () => number;
      };
      expect(error.getStatus()).toBe(404);
    }

    const [reviews, task] = await Promise.all([
      client.taskReview.count({ where: { submissionId: submission.id } }),
      client.task.findUniqueOrThrow({
        where: { id: testFixture.teamTaskId },
        select: { status: true },
      }),
    ]);
    expect(reviews).toBe(0);
    expect(task.status).toBe(TaskStatus.SUBMITTED);
  }, 60_000);

  it('serializes an overlapping transfer and review without an inconsistent write', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);

    const submission = await testServices.submissions.createSubmission(
      memberViewer(testFixture),
      testFixture.teamTaskPublicId,
      { submissionText: 'Batch record completed.' },
    );
    const previousAdmin = await adminViewer(client, testFixture.adminAId);

    const [transferResult, reviewResult] = await Promise.allSettled([
      transferTeamAdmin(client, testFixture.teamAId, testFixture.adminBId),
      testServices.reviews.createReview(previousAdmin, submission.id, {
        action: TaskReviewAction.APPROVE,
      }),
    ]);

    expect(transferResult.status).toBe('fulfilled');

    const stored = await client.task.findUniqueOrThrow({
      where: { id: testFixture.teamTaskId },
      select: {
        status: true,
        team: { select: { adminId: true } },
        submissions: {
          select: { reviews: { select: { reviewerId: true } } },
        },
      },
    });
    const reviews = stored.submissions[0]?.reviews ?? [];

    if (reviewResult.status === 'fulfilled') {
      // The review won the race and was decided while the Admin still owned the
      // Team. The write must be complete and correctly attributed.
      expect(reviews).toHaveLength(1);
      expect(reviews[0]?.reviewerId).toBe(testFixture.adminAId);
      expect(stored.status).toBe(TaskStatus.COMPLETED);
    } else {
      expect(reviews).toHaveLength(0);
      expect(stored.status).toBe(TaskStatus.SUBMITTED);
    }

    // After the transfer is committed, the former Admin can never decide again.
    await expectNotFound(
      testServices.reviews.createReview(previousAdmin, submission.id, {
        action: TaskReviewAction.APPROVE,
      }),
    );
    expect(stored.team?.adminId).toBe(testFixture.adminBId);
  }, 60_000);
});

function createServices(client: PrismaClient): Services {
  const prismaService = client as unknown as PrismaService;
  const assertEnabled = jestApi.fn();
  const aiService = {
    assertEnabled,
    getTimeoutMs: jestApi.fn().mockReturnValue(30_000),
    getProviderName: jestApi.fn().mockReturnValue('gemini'),
    generate: jestApi.fn(),
  };

  return {
    submissions: new SubmissionService(prismaService),
    reviews: new ReviewService(prismaService),
    tasks: new TaskService(prismaService, {
      sendTaskAssignedEmail: () => Promise.resolve(),
    } as never),
    attachments: new TaskAttachmentService(prismaService, {} as never),
    ai: new SubmissionAiService(
      prismaService,
      aiService as never,
      {} as never,
      {} as never,
      { get: () => 'Asia/Dhaka' } as never,
    ),
    dashboard: new DashboardService(
      prismaService,
      new ActivityService(prismaService),
      new NotificationService(prismaService),
      { get: () => 'Asia/Dhaka' } as never,
    ),
    assertEnabled,
  };
}

async function createFixture(client: PrismaClient): Promise<Fixture> {
  const prefix = `review-transfer-${randomUUID()}`;
  const superAdminId = `${prefix}-super-admin`;
  const adminAId = `${prefix}-admin-a`;
  const adminBId = `${prefix}-admin-b`;
  const adminCId = `${prefix}-admin-c`;
  const memberA1Id = `${prefix}-member-a1`;
  const performanceAdminId = `${prefix}-admin-perf`;
  const userIds = [
    superAdminId,
    adminAId,
    adminBId,
    adminCId,
    memberA1Id,
    performanceAdminId,
  ];

  await client.user.createMany({
    data: [
      user(superAdminId, UserRole.SUPER_ADMIN),
      user(adminAId, UserRole.ADMIN),
      user(adminBId, UserRole.ADMIN),
      user(adminCId, UserRole.ADMIN),
      user(memberA1Id, UserRole.MEMBER),
      user(performanceAdminId, UserRole.ADMIN),
    ],
  });

  const teamA = await client.team.create({
    data: {
      id: `${prefix}-team-a`,
      name: `Review A ${prefix}`,
      adminId: adminAId,
      members: { create: [{ memberId: memberA1Id }] },
    },
    select: { id: true },
  });
  await client.team.create({
    data: {
      id: `${prefix}-team-b`,
      name: `Review B ${prefix}`,
      adminId: adminBId,
    },
    select: { id: true },
  });
  await client.team.create({
    data: {
      id: `${prefix}-team-c`,
      name: `Review C ${prefix}`,
      adminId: adminCId,
    },
    select: { id: true },
  });

  const teamTask = await client.task.create({
    data: {
      referenceCode: `${prefix}-TASK-A`,
      title: 'Batch record review probe',
      scope: TaskScope.TEAM,
      status: TaskStatus.IN_PROGRESS,
      priority: TaskPriority.MEDIUM,
      completionMode: TaskCompletionMode.REVIEW_REQUIRED,
      teamId: teamA.id,
      createdById: adminAId,
      reviewerUserId: adminAId,
      startedAt: new Date(),
      assignments: {
        create: [
          {
            responsibleUserId: memberA1Id,
            assignedById: adminAId,
            assignedAt: new Date(),
          },
        ],
      },
    },
    select: { id: true, publicId: true },
  });

  const teamlessTask = await client.task.create({
    data: {
      referenceCode: `${prefix}-TASK-TEAMLESS`,
      title: 'Teamless upward review probe',
      scope: TaskScope.INDIVIDUAL,
      status: TaskStatus.IN_PROGRESS,
      priority: TaskPriority.MEDIUM,
      completionMode: TaskCompletionMode.REVIEW_REQUIRED,
      teamId: null,
      createdById: superAdminId,
      reviewerUserId: superAdminId,
      startedAt: new Date(),
      assignments: {
        create: [
          {
            responsibleUserId: performanceAdminId,
            assignedById: superAdminId,
            assignedAt: new Date(),
          },
        ],
      },
    },
    select: { id: true, publicId: true },
  });

  return {
    prefix,
    superAdminId,
    adminAId,
    adminBId,
    adminCId,
    memberA1Id,
    teamAId: teamA.id,
    performanceAdminId,
    teamTaskId: teamTask.id,
    teamTaskPublicId: teamTask.publicId,
    teamlessTaskPublicId: teamlessTask.publicId,
    userIds,
  };
}

function user(id: string, role: UserRole) {
  return {
    id,
    name: id,
    email: `${id}@operix.test`,
    role,
    status: UserStatus.ACTIVE,
  };
}

async function transferTeamAdmin(
  client: PrismaClient,
  teamId: string,
  adminId: string,
): Promise<void> {
  await client.team.update({ where: { id: teamId }, data: { adminId } });
}

async function reviewSnapshot(
  client: PrismaClient,
  fixtureValue: Fixture,
  submissionPublicId: string,
) {
  const [submission, task, reviews, history, activity, notifications] =
    await Promise.all([
      client.taskSubmission.findUniqueOrThrow({
        where: { publicId: submissionPublicId },
        select: { id: true, version: true, submissionText: true },
      }),
      client.task.findUniqueOrThrow({
        where: { id: fixtureValue.teamTaskId },
        select: { status: true, completedAt: true, reviewerUserId: true },
      }),
      client.taskReview.count({
        where: { submission: { publicId: submissionPublicId } },
      }),
      client.taskStatusHistory.count({
        where: { taskId: fixtureValue.teamTaskId },
      }),
      client.activityLog.count({
        where: { entityId: fixtureValue.teamTaskId },
      }),
      client.notification.count({
        where: {
          OR: [
            { receiverId: { in: fixtureValue.userIds } },
            { type: { in: ['TASK_SUBMITTED', 'TASK_RESUBMITTED'] } },
          ],
        },
      }),
    ]);

  return { submission, task, reviews, history, activity, notifications };
}

function reviewQueueOf(overview: unknown): number | undefined {
  const value = overview as {
    kpis?: { reviewQueueTasks?: number };
    taskKpis?: { reviewQueueTasks?: number };
    taskSummary?: { reviewQueueTasks?: number };
  };

  return (
    value.kpis?.reviewQueueTasks ??
    value.taskKpis?.reviewQueueTasks ??
    value.taskSummary?.reviewQueueTasks
  );
}

async function cleanupFixtures(client: PrismaClient): Promise<void> {
  const users = await client.user.findMany({
    where: { id: { startsWith: 'review-transfer-' } },
    select: { id: true },
  });
  const userIds = users.map(({ id }) => id);
  if (userIds.length === 0) return;

  const teams = await client.team.findMany({
    where: { adminId: { in: userIds } },
    select: { id: true },
  });
  const teamIds = teams.map(({ id }) => id);
  const tasks = await client.task.findMany({
    where: {
      OR: [{ createdById: { in: userIds } }, { teamId: { in: teamIds } }],
    },
    select: { id: true },
  });
  const taskIds = tasks.map(({ id }) => id);

  await client.notification.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { receiverId: { in: userIds } }],
    },
  });
  await client.activityLog.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { entityId: { in: taskIds } }],
    },
  });
  await client.task.deleteMany({ where: { id: { in: taskIds } } });
  await client.fileAsset.deleteMany({
    where: { uploadedById: { in: userIds } },
  });
  await client.teamMember.deleteMany({
    where: {
      OR: [{ memberId: { in: userIds } }, { teamId: { in: teamIds } }],
    },
  });
  await client.team.deleteMany({ where: { id: { in: teamIds } } });
  await client.user.deleteMany({ where: { id: { in: userIds } } });
}

async function adminViewer(
  client: PrismaClient,
  userId: string,
): Promise<OperixViewer> {
  const teams = await client.team.findMany({
    where: { adminId: userId },
    select: { id: true },
  });

  return {
    userId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'ADMIN', teamIds: teams.map((team) => team.id) },
  };
}

function adminViewerFor(fixtureValue: Fixture, userId: string): OperixViewer {
  void fixtureValue;

  return {
    userId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'ADMIN', teamIds: [] },
  };
}

function memberViewer(fixtureValue: Fixture): OperixViewer {
  return {
    userId: fixtureValue.memberA1Id,
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
    scope: { type: 'MEMBER', teamId: fixtureValue.teamAId },
  };
}

function superAdminViewer(fixtureValue: Fixture): OperixViewer {
  return {
    userId: fixtureValue.superAdminId,
    role: UserRole.SUPER_ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'GLOBAL' },
  };
}

async function expectNotFound(operation: Promise<unknown>): Promise<void> {
  const error = await capture(operation);
  expect(error?.getStatus()).toBe(404);
}

async function capture(operation: Promise<unknown>): Promise<{
  getStatus: () => number;
  getResponse: () => Record<string, unknown>;
} | null> {
  try {
    await operation;
    return null;
  } catch (error: unknown) {
    return error as {
      getStatus: () => number;
      getResponse: () => Record<string, unknown>;
    };
  }
}

function requirePrisma(value: PrismaClient | undefined): PrismaClient {
  if (!value) throw new Error('Prisma test client was not initialized');
  return value;
}

function requireFixture(value: Fixture | undefined): Fixture {
  if (!value) throw new Error('Review transfer fixture was not initialized');
  return value;
}

function requireServices(value: Services | undefined): Services {
  if (!value) throw new Error('Submission services were not initialized');
  return value;
}
