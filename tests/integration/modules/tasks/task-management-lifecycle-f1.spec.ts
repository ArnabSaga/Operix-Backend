import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  TaskCompletionMode,
  TaskPriority,
  TaskScope,
  TaskStatus,
  UserRole,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import {
  TASK_ACTIVITY,
  TASK_ERROR_CODE,
  TASK_NOTIFICATION,
} from '../../../../src/modules/task/task.constant';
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
  creator: SeededAccount;
  otherSuperAdmin: SeededAccount;
  admin: SeededAccount;
  member: SeededAccount;
}

describe('TASK-MANAGEMENT-LIFECYCLE-F1 editing, draft and permanent deletion', () => {
  const tag = randomUUID().slice(0, 12);
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let accounts: Accounts | undefined;
  let clients: {
    creator: SessionClient;
    otherSuperAdmin: SessionClient;
    admin: SessionClient;
    member: SessionClient;
  };
  let sequence = 0;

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
      creator: { role: UserRole.SUPER_ADMIN },
      otherSuperAdmin: { role: UserRole.SUPER_ADMIN },
      admin: { role: UserRole.ADMIN },
      member: { role: UserRole.MEMBER },
    })) as unknown as Accounts;
    app = await createTestApplication();
    const server = app.getHttpServer();
    clients = {
      creator: await signInAs(server, {
        email: accounts.creator.email,
        password: accounts.creator.password,
      }),
      otherSuperAdmin: await signInAs(server, {
        email: accounts.otherSuperAdmin.email,
        password: accounts.otherSuperAdmin.password,
      }),
      admin: await signInAs(server, {
        email: accounts.admin.email,
        password: accounts.admin.password,
      }),
      member: await signInAs(server, {
        email: accounts.member.email,
        password: accounts.member.password,
      }),
    };
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    if (prisma) {
      if (accounts) {
        const files = await prisma.fileAsset.findMany({
          where: { storageKey: { contains: tag } },
          select: { id: true },
        });
        if (files.length > 0) {
          await prisma.taskAttachment.deleteMany({
            where: { fileId: { in: files.map((file) => file.id) } },
          });
          await prisma.fileAsset.deleteMany({
            where: { id: { in: files.map((file) => file.id) } },
          });
        }
        await prisma.taskDeletionAudit.deleteMany({
          where: {
            createdById: {
              in: [
                accounts.creator.id,
                accounts.otherSuperAdmin.id,
                accounts.admin.id,
                accounts.member.id,
              ],
            },
          },
        });
      }
      await cleanupWorkflowFixtures(prisma, tag);
      await prisma.onModuleDestroy();
    }
  }, 120_000);

  async function createTask(
    createdById: string,
    overrides: {
      status?: TaskStatus;
      startedAt?: Date | null;
      title?: string;
    } = {},
  ) {
    sequence += 1;
    const task = await prisma!.task.create({
      data: {
        referenceCode: `LIFECYCLE-${tag}-${sequence}`,
        title: overrides.title ?? `Lifecycle fixture ${sequence}`,
        status: overrides.status ?? TaskStatus.PENDING,
        startedAt: overrides.startedAt ?? null,
        completionMode: TaskCompletionMode.DIRECT,
        priority: TaskPriority.MEDIUM,
        scope: TaskScope.INDIVIDUAL,
        createdById,
      },
      select: { id: true, publicId: true, title: true },
    });
    return task;
  }

  async function assign(taskId: string, responsibleUserId: string) {
    return prisma!.taskAssignment.create({
      data: {
        taskId,
        responsibleUserId,
        assignedById: accounts!.creator.id,
      },
      select: { id: true },
    });
  }

  it('lets the creator edit an assigned IN_PROGRESS Task and notifies once', async () => {
    const task = await createTask(accounts!.creator.id, {
      status: TaskStatus.IN_PROGRESS,
      startedAt: new Date('2026-12-01T10:00:00.000Z'),
    });
    await assign(task.id, accounts!.member.id);

    const updated = await clients.creator
      .patch(`/api/v1/tasks/${task.publicId}`)
      .send({ title: 'Creator updated in-progress title' })
      .expect(200);
    expect(updated.body).toMatchObject({
      id: task.publicId,
      title: 'Creator updated in-progress title',
      status: 'IN_PROGRESS',
      responsible: { id: accounts!.member.publicId },
    });

    const notifications = await prisma!.notification.findMany({
      where: {
        receiverId: accounts!.member.id,
        type: TASK_NOTIFICATION.TASK_UPDATED,
      },
    });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.body).not.toContain('remarks');

    // A retry with the same value is a no-op and cannot duplicate notification.
    await clients.creator
      .patch(`/api/v1/tasks/${task.publicId}`)
      .send({ title: 'Creator updated in-progress title' })
      .expect(200);
    expect(
      await prisma!.notification.count({
        where: {
          receiverId: accounts!.member.id,
          type: TASK_NOTIFICATION.TASK_UPDATED,
        },
      }),
    ).toBe(1);

    // Another Super Admin does not gain the creator-only IN_PROGRESS edit.
    const otherAdminResponse = await clients.otherSuperAdmin
      .patch(`/api/v1/tasks/${task.publicId}`)
      .send({ title: 'Unauthorized title' })
      .expect(409);
    expect((otherAdminResponse.body as { code?: string }).code).toBe(
      TASK_ERROR_CODE.TASK_DEFINITION_NOT_EDITABLE,
    );

    // Member reads the updated title through their active assignment.
    const memberRead = await clients.member
      .get(`/api/v1/tasks/${task.publicId}`)
      .expect(200);
    const memberBody = memberRead.body as {
      title: string;
      responsible: { id: string };
    };
    expect(memberBody.title).toBe('Creator updated in-progress title');
    expect(memberBody.responsible.id).toBe(accounts!.member.publicId);
  });

  it('moves an assigned unstarted Task to Draft, hides it and supports publish then reassign', async () => {
    const task = await createTask(accounts!.creator.id, {
      status: TaskStatus.ASSIGNED,
    });
    const original = await assign(task.id, accounts!.member.id);

    const moved = await clients.creator
      .post(`/api/v1/tasks/${task.publicId}/draft`)
      .send({ note: 'Created with wrong details' })
      .expect(200);
    expect(moved.body).toMatchObject({
      id: task.publicId,
      status: 'DRAFT',
      responsible: null,
    });

    const assignment = await prisma!.taskAssignment.findUniqueOrThrow({
      where: { id: original.id },
    });
    expect(assignment.unassignedAt).not.toBeNull();
    expect(
      await prisma!.taskStatusHistory.count({
        where: { taskId: task.id, toStatus: TaskStatus.DRAFT },
      }),
    ).toBe(1);
    expect(
      await prisma!.notification.count({
        where: {
          receiverId: accounts!.member.id,
          type: TASK_NOTIFICATION.TASK_MOVED_TO_DRAFT,
        },
      }),
    ).toBe(1);
    await clients.member.get(`/api/v1/tasks/${task.publicId}`).expect(404);
    await clients.admin.get(`/api/v1/tasks/${task.publicId}`).expect(404);
    await clients.otherSuperAdmin
      .get(`/api/v1/tasks/${task.publicId}`)
      .expect(200);

    // Recovery edit by another Super Admin is permitted.
    await clients.otherSuperAdmin
      .patch(`/api/v1/tasks/${task.publicId}`)
      .send({ title: 'Recovered draft title' })
      .expect(200);

    const published = await clients.otherSuperAdmin
      .post(`/api/v1/tasks/${task.publicId}/publish`)
      .expect(200);
    expect(published.body).toMatchObject({
      status: 'PENDING',
      responsible: null,
      allowSelfClaim: false,
    });

    const reassigned = await clients.creator
      .post(`/api/v1/tasks/${task.publicId}/assignments`)
      .send({ responsibleUserId: accounts!.member.publicId })
      .expect(201);
    expect((reassigned.body as { status: string }).status).toBe('ASSIGNED');
    const history = await prisma!.taskAssignment.findMany({
      where: { taskId: task.id },
      orderBy: { assignedAt: 'asc' },
    });
    expect(history).toHaveLength(2);
    expect(history[0]!.unassignedAt).not.toBeNull();
    expect(history[1]!.unassignedAt).toBeNull();
  });

  it('rejects Draft for started, completed and non-creator Tasks', async () => {
    const started = await createTask(accounts!.creator.id, {
      status: TaskStatus.IN_PROGRESS,
      startedAt: new Date(),
    });
    const draftStarted = await clients.creator
      .post(`/api/v1/tasks/${started.publicId}/draft`)
      .expect(409);
    expect((draftStarted.body as { code?: string }).code).toBe(
      TASK_ERROR_CODE.TASK_NOT_DRAFTABLE,
    );

    const completed = await createTask(accounts!.creator.id, {
      status: TaskStatus.COMPLETED,
    });
    await clients.creator
      .post(`/api/v1/tasks/${completed.publicId}/draft`)
      .expect(409);

    const otherCreated = await createTask(accounts!.otherSuperAdmin.id, {
      status: TaskStatus.PENDING,
    });
    await clients.creator
      .post(`/api/v1/tasks/${otherCreated.publicId}/draft`)
      .expect(403);
  });

  it('permanently deletes only an eligible creator Draft with audit and detached notifications', async () => {
    const task = await createTask(accounts!.creator.id, {
      status: TaskStatus.DRAFT,
    });
    await prisma!.taskStatusHistory.create({
      data: {
        taskId: task.id,
        fromStatus: TaskStatus.PENDING,
        toStatus: TaskStatus.DRAFT,
        changedById: accounts!.creator.id,
        notes: 'Task moved to draft.',
      },
    });
    const historicalAssignment = await assign(task.id, accounts!.member.id);
    await prisma!.taskAssignment.update({
      where: { id: historicalAssignment.id },
      data: { unassignedAt: new Date('2026-12-02T10:00:00.000Z') },
    });
    const notification = await prisma!.notification.create({
      data: {
        receiverId: accounts!.member.id,
        actorId: accounts!.creator.id,
        type: TASK_NOTIFICATION.TASK_ASSIGNED,
        title: 'Historical Task assignment',
        body: 'Preserve my text and read state.',
        targetType: 'TASK',
        targetId: task.id,
        targetPublicId: task.publicId,
        readAt: new Date('2026-12-02T11:00:00.000Z'),
      },
      select: { id: true },
    });

    await clients.otherSuperAdmin
      .delete(`/api/v1/tasks/${task.publicId}`)
      .expect(403);
    await clients.admin.delete(`/api/v1/tasks/${task.publicId}`).expect(403);
    await clients.member.delete(`/api/v1/tasks/${task.publicId}`).expect(403);

    await clients.creator.delete(`/api/v1/tasks/${task.publicId}`).expect(204);
    expect(
      await prisma!.task.findUnique({ where: { id: task.id } }),
    ).toBeNull();
    const audit = await prisma!.taskDeletionAudit.findUniqueOrThrow({
      where: { taskPublicId: task.publicId },
    });
    expect(audit).toMatchObject({
      taskPublicId: task.publicId,
      title: task.title,
      createdById: accounts!.creator.id,
      deletedById: accounts!.creator.id,
    });
    const snapshot = audit.snapshot as {
      statusHistory: unknown[];
      assignments: unknown[];
    };
    expect(snapshot.assignments).toHaveLength(1);
    expect(snapshot.statusHistory.length).toBeGreaterThanOrEqual(1);
    expect(
      await prisma!.activityLog.count({
        where: {
          action: TASK_ACTIVITY.TASK_DELETED,
          entityPublicId: task.publicId,
        },
      }),
    ).toBe(1);

    const detached = await prisma!.notification.findUniqueOrThrow({
      where: { id: notification.id },
    });
    expect(detached).toMatchObject({
      title: 'Historical Task assignment',
      body: 'Preserve my text and read state.',
      targetType: null,
      targetId: null,
      targetPublicId: null,
    });
    expect(detached.readAt).not.toBeNull();

    // Creator retry is idempotent and does not duplicate the tombstone.
    await clients.creator.delete(`/api/v1/tasks/${task.publicId}`).expect(204);
    expect(
      await prisma!.taskDeletionAudit.count({
        where: { taskPublicId: task.publicId },
      }),
    ).toBe(1);
    await clients.otherSuperAdmin
      .delete(`/api/v1/tasks/${task.publicId}`)
      .expect(404);
  });

  it('blocks Draft deletion while Task attachments exist', async () => {
    const task = await createTask(accounts!.creator.id, {
      status: TaskStatus.DRAFT,
    });
    const file = await prisma!.fileAsset.create({
      data: {
        originalName: 'evidence.txt',
        mimeType: 'text/plain',
        sizeBytes: 8,
        storageKey: `lifecycle-${tag}-${sequence}.txt`,
        uploadedById: accounts!.creator.id,
      },
      select: { id: true },
    });
    await prisma!.taskAttachment.create({
      data: { taskId: task.id, fileId: file.id },
    });

    const blocked = await clients.creator
      .delete(`/api/v1/tasks/${task.publicId}`)
      .expect(409);
    expect((blocked.body as { code?: string }).code).toBe(
      TASK_ERROR_CODE.TASK_DELETION_BLOCKED_BY_ATTACHMENTS,
    );
    expect(
      await prisma!.task.findUnique({ where: { id: task.id } }),
    ).not.toBeNull();

    await prisma!.taskAttachment.deleteMany({ where: { taskId: task.id } });
    await prisma!.fileAsset.delete({ where: { id: file.id } });
  });
});
