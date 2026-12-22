import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  TaskBatchRecipientMode,
  TaskCompletionMode,
  TaskReminderStatus,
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
import {
  signInAs,
  type SessionClient,
} from '../../../support/auth/session-client';
import {
  cleanupWorkflowFixtures,
  configureWorkflowTestEnvironment,
  futureDate,
  seedWorkflowAccounts,
  type SeededAccount,
} from '../../../support/fixtures/r1-workflow.fixture';
import { createTestApplication } from '../../../support/server/create-test-application';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
jestApi.setTimeout(240_000);

interface Accounts {
  superAdmin: SeededAccount;
  adminA: SeededAccount;
  adminB: SeededAccount;
  memberA1: SeededAccount;
  memberA2: SeededAccount;
  memberB1: SeededAccount;
  inactiveMemberA: SeededAccount;
  suspendedMemberA: SeededAccount;
}

interface TaskBody {
  id: string;
  status: string;
  title: string;
  categoryId: string | null;
  responsible: { id: string } | null;
  reviewer: { id: string } | null;
  batchId: string | null;
  recurrence: {
    id: string;
    reminderLeadMinutes: number | null;
    isActive: boolean;
    nextOccurrenceAt: string;
  } | null;
  reminder: {
    status: string;
    scheduledAt: string;
    sentAt: string | null;
  } | null;
  cancelledAt: string | null;
}

interface BulkResponse {
  batchId: string;
  recipients: { total: number; admins: number; members: number };
  createdTasks: number;
}

interface NotificationListBody {
  data: {
    type: string;
    targetType: string | null;
    targetId: string | null;
  }[];
}

describe('TASK-WORKFLOW-F1 task management, cancellation and recurring reminders', () => {
  const tag = randomUUID().slice(0, 12);
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let accounts: Accounts | undefined;
  let teamAPublicId: string;
  let categoryPublicId: string;
  let clients: {
    superAdmin: SessionClient;
    adminA: SessionClient;
    adminB: SessionClient;
    memberA1: SessionClient;
    memberA2: SessionClient;
    memberB1: SessionClient;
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
      adminB: { role: UserRole.ADMIN },
      memberA1: { role: UserRole.MEMBER },
      memberA2: { role: UserRole.MEMBER },
      memberB1: { role: UserRole.MEMBER },
      inactiveMemberA: { role: UserRole.MEMBER, status: UserStatus.INACTIVE },
      suspendedMemberA: { role: UserRole.MEMBER, status: UserStatus.SUSPENDED },
    })) as unknown as Accounts;

    const teamA = await prisma.team.create({
      data: {
        name: `R1 Task Team A -${tag}`,
        adminId: accounts.adminA.id,
        members: {
          create: [
            { memberId: accounts.memberA1.id },
            { memberId: accounts.memberA2.id },
            { memberId: accounts.inactiveMemberA.id },
            { memberId: accounts.suspendedMemberA.id },
          ],
        },
      },
      select: { publicId: true },
    });
    teamAPublicId = teamA.publicId;
    await prisma.team.create({
      data: {
        name: `R1 Task Team B -${tag}`,
        adminId: accounts.adminB.id,
        members: { create: { memberId: accounts.memberB1.id } },
      },
    });

    const category = await prisma.taskCategory.create({
      data: {
        name: `r1-${tag} compliance`,
        description: 'R1 category fixture',
      },
      select: { publicId: true },
    });
    categoryPublicId = category.publicId;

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
      adminB: await signInAs(server, {
        email: accounts.adminB.email,
        password: accounts.adminB.password,
      }),
      memberA1: await signInAs(server, {
        email: accounts.memberA1.email,
        password: accounts.memberA1.password,
      }),
      memberA2: await signInAs(server, {
        email: accounts.memberA2.email,
        password: accounts.memberA2.password,
      }),
      memberB1: await signInAs(server, {
        email: accounts.memberB1.email,
        password: accounts.memberB1.password,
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

  it('serves categories to creation roles and validates authorized Task edits', async () => {
    const categories = await clients.adminA
      .get('/api/v1/tasks/categories')
      .expect(200);
    expect(categories.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: categoryPublicId,
          name: `r1-${tag} compliance`,
          isActive: true,
        }),
      ]),
    );
    await clients.memberA1.get('/api/v1/tasks/categories').expect(403);

    const created = await createTask({
      title: 'category task',
      categoryId: categoryPublicId,
      responsibleUserId: accounts!.memberA1.publicId,
    });
    expect(created.categoryId).toBe(categoryPublicId);

    const updated = await clients.adminA
      .patch(`/api/v1/tasks/${created.id}`)
      .send({ title: 'category task renamed', priority: 'HIGH' })
      .expect(200);
    expect(updated.body).toMatchObject({
      title: 'category task renamed',
      priority: 'HIGH',
      categoryId: categoryPublicId,
    });

    await clients.adminB
      .patch(`/api/v1/tasks/${created.id}`)
      .send({ title: 'foreign edit' })
      .expect(404);
    await clients.memberA1
      .patch(`/api/v1/tasks/${created.id}`)
      .send({ title: 'member edit' })
      .expect(403);
  }, 60_000);

  it('enforces assignment/reassignment authorization and labels-ready responses', async () => {
    const task = await createTask({
      title: 'assign versus reassign',
      responsibleUserId: accounts!.memberA1.publicId,
    });
    expect(task.responsible).toMatchObject({
      id: accounts!.memberA1.publicId,
    });

    const reassigned = await clients.adminA
      .post(`/api/v1/tasks/${task.id}/assignments`)
      .send({
        responsibleUserId: accounts!.memberA2.publicId,
        note: 'Reassign coverage',
      })
      .expect(201);
    expect(reassigned.body).toMatchObject({
      responsible: { id: accounts!.memberA2.publicId },
    });

    await clients.adminB
      .post(`/api/v1/tasks/${task.id}/assignments`)
      .send({ responsibleUserId: accounts!.memberB1.publicId })
      .expect(404);
    await clients.memberA1
      .post(`/api/v1/tasks/${task.id}/assignments`)
      .send({ responsibleUserId: accounts!.memberA1.publicId })
      .expect(403);
  }, 60_000);

  it('cancels only eligible unstarted Tasks with audit, history and notification', async () => {
    const pending = await createTask({ title: 'cancellable pending' });
    expect(pending.status).toBe('PENDING');

    await clients.adminB
      .post(`/api/v1/tasks/${pending.id}/cancel`)
      .send({ note: 'foreign' })
      .expect(404);
    await clients.memberA1
      .post(`/api/v1/tasks/${pending.id}/cancel`)
      .send({})
      .expect(403);

    const cancelled = await clients.adminA
      .post(`/api/v1/tasks/${pending.id}/cancel`)
      .send({ note: 'duplicate entry' })
      .expect(201);
    expect(cancelled.body).toMatchObject({
      status: TaskStatus.CANCELLED,
      cancelledAt: expect.any(String) as string,
    });

    const history = await clients.adminA
      .get(`/api/v1/tasks/${pending.id}/history`)
      .expect(200);
    const historyEntry = (
      history.body as {
        data: { toStatus: string; notes: string | null }[];
      }
    ).data.find((entry) => entry.toStatus === TaskStatus.CANCELLED);
    expect(historyEntry?.notes).toContain('Task cancelled: duplicate entry');

    const audit = await requirePrisma().activityLog.findFirst({
      where: {
        action: TASK_ACTIVITY.TASK_CANCELLED,
        actorId: accounts!.adminA.id,
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).not.toBeNull();

    await clients.adminA
      .post(`/api/v1/tasks/${pending.id}/cancel`)
      .send({})
      .expect(409)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: TASK_ERROR_CODE.TASK_NOT_CANCELLABLE,
        });
      });

    const startedTask = await createTask({
      title: 'in progress cannot cancel',
      responsibleUserId: accounts!.memberA1.publicId,
    });
    await clients.memberA1
      .post(`/api/v1/tasks/${startedTask.id}/start`)
      .expect(201);
    await clients.adminA
      .post(`/api/v1/tasks/${startedTask.id}/cancel`)
      .send({})
      .expect(409)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: TASK_ERROR_CODE.TASK_NOT_CANCELLABLE,
        });
      });

    const submittedTask = await createTask({
      title: 'submitted cannot cancel',
      responsibleUserId: accounts!.memberA1.publicId,
    });
    await clients.memberA1
      .post(`/api/v1/tasks/${submittedTask.id}/start`)
      .expect(201);
    await clients.memberA1
      .post(`/api/v1/tasks/${submittedTask.id}/submissions`)
      .send({ submissionText: 'work submitted' })
      .expect(201);
    await clients.adminA
      .post(`/api/v1/tasks/${submittedTask.id}/cancel`)
      .send({})
      .expect(409);
  }, 60_000);

  it('cancels a recurring occurrence without pausing the series and cancels each batch child independently', async () => {
    const recurring = await createTask({
      title: 'recurring cancellation',
      responsibleUserId: accounts!.memberA2.publicId,
      dueAt: futureDate(),
      recurrence: { frequency: 'WEEKLY', reminderLeadMinutes: 60 },
    });
    if (!recurring.recurrence) throw new Error('Recurrence missing');
    expect(recurring.reminder?.status).toBe(TaskReminderStatus.PENDING);

    const cancelledOccurrence = await clients.adminA
      .post(`/api/v1/tasks/${recurring.id}/cancel`)
      .send({})
      .expect(201);
    expect(cancelledOccurrence.body).toMatchObject({
      status: TaskStatus.CANCELLED,
      reminder: { status: TaskReminderStatus.CANCELLED },
    });

    const series = await clients.adminA
      .get(`/api/v1/task-recurrences/${recurring.recurrence.id}`)
      .expect(200);
    expect(series.body).toMatchObject({
      isActive: true,
      reminderLeadMinutes: 60,
    });

    // Bulk siblings remain unaffected and the responsible recipient receives
    // the cancellation notification.
    const batchResponse = await clients.superAdmin
      .post('/api/v1/tasks/bulk')
      .send({
        title: `R1 sibling grouping -${tag}`,
        description: 'R1 bulk fixture',
        priority: 'MEDIUM',
        dueAt: futureDate(),
        scope: 'TEAM',
        teamId: teamAPublicId,
        recipientMode: TaskBatchRecipientMode.EVERYONE,
      })
      .expect(201);
    const batch = batchResponse.body as BulkResponse;
    const batchTasks = await batchTaskRows(batch.batchId);
    expect(batchTasks).toHaveLength(3);
    const memberA2Task = batchTasks.find(
      (task) =>
        task.assignments[0]?.responsibleUserId === accounts!.memberA2.id,
    );
    const memberA1Task = batchTasks.find(
      (task) =>
        task.assignments[0]?.responsibleUserId === accounts!.memberA1.id,
    );
    if (!memberA2Task || !memberA1Task) {
      throw new Error('Bulk sibling tasks missing');
    }
    expect(new Set(batchTasks.map((task) => task.publicId)).size).toBe(3);

    await clients.adminA
      .post(`/api/v1/tasks/${memberA2Task.publicId}/cancel`)
      .send({ note: 'per-child cancellation' })
      .expect(201);

    const after = await batchTaskRows(batch.batchId);
    expect(after).toHaveLength(3);
    expect(after.find((task) => task.id === memberA1Task.id)?.status).toBe(
      TaskStatus.ASSIGNED,
    );
    expect(after.find((task) => task.id === memberA2Task.id)?.status).toBe(
      TaskStatus.CANCELLED,
    );
    expect(after.map((task) => task.id).sort()).toEqual(
      batchTasks.map((task) => task.id).sort(),
    );

    const notifications = await clients.memberA2
      .get('/api/v1/notifications?limit=50')
      .expect(200);
    expect(
      (notifications.body as NotificationListBody).data.some(
        (item) =>
          item.type === TASK_NOTIFICATION.TASK_CANCELLED &&
          item.targetId === memberA2Task.publicId,
      ),
    ).toBe(true);
  }, 60_000);

  it('persists recurring reminder opt-out, syncs pending reminders and restores correct values on reload', async () => {
    const oneTime = await createTask({ title: 'one time reminder' });
    expect(oneTime.recurrence).toBeNull();
    expect(oneTime.reminder).toBeNull();

    const startedAt = futureDate();
    const created = await createTask({
      title: 'reminder toggle',
      responsibleUserId: accounts!.memberA1.publicId,
      dueAt: startedAt,
      recurrence: { frequency: 'WEEKLY', reminderLeadMinutes: null },
    });
    if (!created.recurrence) throw new Error('Recurrence missing');
    expect(created.recurrence.reminderLeadMinutes).toBeNull();
    expect(created.reminder).toBeNull();

    const reloaded = await clients.adminA
      .get(`/api/v1/tasks/${created.id}`)
      .expect(200);
    expect(reloaded.body).toMatchObject({
      reminder: null,
      recurrence: { reminderLeadMinutes: null },
    });
    const series = await clients.adminA
      .get(`/api/v1/task-recurrences/${created.recurrence.id}`)
      .expect(200);
    expect(series.body).toMatchObject({ reminderLeadMinutes: null });

    const editTitle = await clients.adminA
      .patch(`/api/v1/task-recurrences/${created.recurrence.id}`)
      .send({ title: 'reminder toggle renamed' })
      .expect(200);
    expect(editTitle.body).toMatchObject({
      title: 'reminder toggle renamed',
      reminderLeadMinutes: null,
    });

    const enabled = await clients.adminA
      .patch(`/api/v1/task-recurrences/${created.recurrence.id}`)
      .send({ reminderLeadMinutes: 60 })
      .expect(200);
    expect(enabled.body).toMatchObject({ reminderLeadMinutes: 60 });
    const afterEnable = await clients.adminA
      .get(`/api/v1/tasks/${created.id}`)
      .expect(200);
    const enabledTask = afterEnable.body as TaskBody;
    expect(enabledTask.reminder?.status).toBe(TaskReminderStatus.PENDING);
    expect(new Date(enabledTask.reminder!.scheduledAt).getTime()).toBe(
      new Date(startedAt).getTime() - 60 * 60_000,
    );

    const preserved = await clients.adminA
      .patch(`/api/v1/task-recurrences/${created.recurrence.id}`)
      .send({ title: 'reminder toggle renamed again' })
      .expect(200);
    expect(preserved.body).toMatchObject({ reminderLeadMinutes: 60 });

    const disabled = await clients.adminA
      .patch(`/api/v1/task-recurrences/${created.recurrence.id}`)
      .send({ reminderLeadMinutes: null })
      .expect(200);
    expect(disabled.body).toMatchObject({ reminderLeadMinutes: null });
    const afterDisable = await clients.adminA
      .get(`/api/v1/tasks/${created.id}`)
      .expect(200);
    expect(afterDisable.body).toMatchObject({
      reminder: { status: TaskReminderStatus.CANCELLED },
      recurrence: { reminderLeadMinutes: null },
    });

    // Re-enabling restores the pending reminder for the still-open occurrence.
    await clients.adminA
      .patch(`/api/v1/task-recurrences/${created.recurrence.id}`)
      .send({ reminderLeadMinutes: 120 })
      .expect(200);
    const restored = await clients.adminA
      .get(`/api/v1/tasks/${created.id}`)
      .expect(200);
    const restoredTask = restored.body as TaskBody;
    expect(restoredTask.reminder?.status).toBe(TaskReminderStatus.PENDING);
    expect(new Date(restoredTask.reminder!.scheduledAt).getTime()).toBe(
      new Date(startedAt).getTime() - 120 * 60_000,
    );
  }, 90_000);

  it('dispatches enabled reminders through the cron endpoint, keeps in-app notifications, and rejects unauthorized cron calls', async () => {
    await clients.superAdmin
      .get('/api/v1/internal/cron/task-automation')
      .expect(401)
      .expect((response) => {
        expect(response.body).toMatchObject({ code: 'CRON_AUTH_REQUIRED' });
      });
    await clients.superAdmin
      .get('/api/v1/internal/cron/task-automation')
      .set('Authorization', 'Bearer wrong-secret')
      .expect(401);

    // Omitted single-Task recurrence lead defaults to 1440 minutes; due in
    // 30 minutes schedules the reminder in the past so the scheduler sends it.
    const dueAt = futureDate(30 * 60 * 1000);
    const created = await createTask({
      title: 'due reminder dispatch',
      responsibleUserId: accounts!.memberA2.publicId,
      dueAt,
      recurrence: { frequency: 'WEEKLY' },
    });
    if (!created.recurrence) throw new Error('Recurrence missing');
    expect(created.recurrence.reminderLeadMinutes).toBe(1_440);
    expect(created.reminder?.status).toBe(TaskReminderStatus.PENDING);
    expect(new Date(created.reminder!.scheduledAt).getTime()).toBe(
      new Date(dueAt).getTime() - 1_440 * 60_000,
    );

    const cron = await clients.superAdmin
      .get('/api/v1/internal/cron/task-automation')
      .set('Authorization', `Bearer ${process.env.CRON_SECRET!}`)
      .expect(200);
    expect(cron.body).toMatchObject({
      reminders: {
        eligible: expect.any(Number) as number,
        sent: expect.any(Number) as number,
      },
    });

    const after = await clients.memberA2
      .get(`/api/v1/tasks/${created.id}`)
      .expect(200);
    expect(after.body).toMatchObject({
      reminder: {
        status: TaskReminderStatus.SENT,
        sentAt: expect.any(String) as string,
      },
    });

    const notifications = await clients.memberA2
      .get('/api/v1/notifications?limit=50')
      .expect(200);
    expect(
      (notifications.body as NotificationListBody).data.some(
        (item) =>
          item.type === TASK_NOTIFICATION.TASK_REMINDER &&
          item.targetId === created.id,
      ),
    ).toBe(true);

    const reminderActivity = await requirePrisma().activityLog.findFirst({
      where: {
        action: TASK_ACTIVITY.TASK_REMINDER_SENT,
        entityId: await taskInternalId(created.id),
      },
    });
    expect(reminderActivity).not.toBeNull();
  }, 90_000);

  async function createTask(input: {
    title: string;
    categoryId?: string;
    responsibleUserId?: string;
    dueAt?: string;
    recurrence?: {
      frequency: 'WEEKLY' | 'MONTHLY';
      reminderLeadMinutes?: number | null;
    };
  }): Promise<TaskBody> {
    const response = await clients.adminA.post('/api/v1/tasks').send({
      title: `R1 ${input.title} -${tag}`,
      description: 'R1 task fixture',
      priority: 'MEDIUM',
      dueAt: input.dueAt ?? futureDate(),
      scope: TaskScope.TEAM,
      teamId: teamAPublicId,
      completionMode: input.recurrence
        ? TaskCompletionMode.DIRECT
        : TaskCompletionMode.REVIEW_REQUIRED,
      ...(input.categoryId ? { categoryId: input.categoryId } : {}),
      ...(input.responsibleUserId
        ? { responsibleUserId: input.responsibleUserId }
        : {}),
      ...(input.recurrence ? { recurrence: input.recurrence } : {}),
    });
    if (response.status !== 201) {
      throw new Error(
        `Task creation failed (${response.status}): ${JSON.stringify(response.body)}`,
      );
    }
    return response.body as TaskBody;
  }

  async function batchTaskRows(publicId: string) {
    const batch = await requirePrisma().taskBatch.findUniqueOrThrow({
      where: { publicId },
      select: {
        tasks: {
          select: {
            id: true,
            publicId: true,
            status: true,
            assignments: {
              where: { unassignedAt: null },
              select: { responsibleUserId: true },
            },
          },
        },
      },
    });
    return batch.tasks;
  }

  async function taskInternalId(publicId: string): Promise<string> {
    const task = await requirePrisma().task.findUniqueOrThrow({
      where: { publicId },
      select: { id: true },
    });
    return task.id;
  }

  function requirePrisma(): PrismaService {
    if (!prisma) throw new Error('PrismaService was not initialized');
    return prisma;
  }
});
