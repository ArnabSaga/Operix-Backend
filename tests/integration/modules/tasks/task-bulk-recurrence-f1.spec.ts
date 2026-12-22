import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  TaskBatchRecipientMode,
  TaskReminderStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import {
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
}

interface BulkResponse {
  batchId: string;
  recipients: { total: number; admins: number; members: number };
  createdTasks: number;
}

interface BulkPayload {
  scope: 'TEAM' | 'GLOBAL';
  title: string;
  dueAt?: string;
  teamId?: string;
  recipientMode?: TaskBatchRecipientMode;
  recipientUserIds?: string[];
  idempotencyKey?: string;
  recurrence?: {
    frequency: 'WEEKLY' | 'MONTHLY';
    reminderLeadMinutes?: number | null;
  };
}

describe('TASK-WORKFLOW-F1 bulk idempotency and recurring reminder automation', () => {
  const tag = randomUUID().slice(0, 12);
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let accounts: Accounts | undefined;
  let teamAPublicId: string;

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
    })) as unknown as Accounts;

    const teamA = await prisma.team.create({
      data: {
        name: `R1 Bulk Recurrence Team A -${tag}`,
        adminId: accounts.adminA.id,
        members: {
          create: [
            { memberId: accounts.memberA1.id },
            { memberId: accounts.memberA2.id },
          ],
        },
      },
      select: { publicId: true },
    });
    teamAPublicId = teamA.publicId;
    await prisma.team.create({
      data: {
        name: `R1 Bulk Recurrence Team B -${tag}`,
        adminId: accounts.adminB.id,
        members: { create: { memberId: accounts.memberB1.id } },
      },
    });

    app = await createTestApplication();
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    if (prisma) {
      await cleanupWorkflowFixtures(prisma, tag);
      await prisma.onModuleDestroy();
    }
  }, 120_000);

  it('replays creator-scoped idempotent bulk creation without duplicate Tasks or notifications', async () => {
    const adminA = await signIn('adminA');
    const idempotencyKey = `idem-${tag}-retry`;
    const payload: BulkPayload = {
      scope: 'TEAM',
      teamId: teamAPublicId,
      title: `idempotent bulk -${tag}`,
      dueAt: futureDate(),
      recipientMode: TaskBatchRecipientMode.TEAM_MEMBERS_ONLY,
      idempotencyKey,
    };
    const first = await postBulk(adminA, payload, 201);
    const firstBatch = await requirePrisma().taskBatch.findUniqueOrThrow({
      where: { publicId: first.batchId },
      select: {
        id: true,
        idempotencyKey: true,
        tasks: { select: { id: true, publicId: true } },
      },
    });
    expect(firstBatch.idempotencyKey).toBe(idempotencyKey);
    expect(firstBatch.tasks).toHaveLength(2);

    const notificationWhere = {
      receiverId: { in: [accounts!.memberA1.id, accounts!.memberA2.id] },
      type: TASK_NOTIFICATION.TASK_ASSIGNED,
      targetId: { in: firstBatch.tasks.map((task) => task.id) },
    };
    const notificationsBefore = await requirePrisma().notification.count({
      where: notificationWhere,
    });
    expect(notificationsBefore).toBe(2);

    const retry = await postBulk(adminA, payload, 201);
    expect(retry).toEqual(first);
    const batches = await requirePrisma().taskBatch.findMany({
      where: { createdById: accounts!.adminA.id, idempotencyKey },
      select: { publicId: true, tasks: { select: { publicId: true } } },
    });
    expect(batches).toHaveLength(1);
    expect(batches[0]?.tasks).toHaveLength(2);
    expect(
      await requirePrisma().notification.count({ where: notificationWhere }),
    ).toBe(notificationsBefore);
  }, 90_000);

  it('generates recurring selected occurrences with reminders, blocks stale targets and keeps disabled series reminder-free', async () => {
    const superAdmin = await signIn('superAdmin');
    const recurrenceDueAt = futureDate(3 * 24 * 60 * 60 * 1000);
    const created = await postBulk(
      superAdmin,
      {
        scope: 'GLOBAL',
        title: `recurring selected -${tag}`,
        recipientMode: TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
        recipientUserIds: [
          accounts!.memberA1.publicId,
          accounts!.memberB1.publicId,
        ],
        dueAt: recurrenceDueAt,
        recurrence: { frequency: 'WEEKLY', reminderLeadMinutes: 120 },
      },
      201,
    );
    const recurrence =
      await requirePrisma().taskBatchRecurrence.findFirstOrThrow({
        where: {
          createdById: accounts!.superAdmin.id,
          title: `R1 recurring selected -${tag} -${tag}`,
        },
        select: {
          id: true,
          publicId: true,
          recipientMode: true,
          reminderLeadMinutes: true,
          selectedRecipients: { select: { userId: true } },
          nextOccurrenceAt: true,
          batches: {
            select: {
              publicId: true,
              occurrenceKey: true,
              tasks: {
                select: {
                  publicId: true,
                  dueAt: true,
                  reminder: { select: { scheduledAt: true, status: true } },
                },
              },
            },
          },
        },
      });
    expect(recurrence.publicId).not.toBe(created.batchId);
    expect(recurrence.recipientMode).toBe(
      TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
    );
    expect(recurrence.reminderLeadMinutes).toBe(120);
    expect(
      recurrence.selectedRecipients.map((item) => item.userId).sort(),
    ).toEqual([accounts!.memberA1.id, accounts!.memberB1.id].sort());
    expect(recurrence.batches).toHaveLength(1);
    expect(recurrence.batches[0]?.publicId).toBe(created.batchId);
    expect(recurrence.batches[0]?.tasks).toHaveLength(2);
    for (const task of recurrence.batches[0]?.tasks ?? []) {
      expect(task.reminder?.status).toBe(TaskReminderStatus.PENDING);
      expect(new Date(task.reminder!.scheduledAt).getTime()).toBe(
        new Date(task.dueAt!).getTime() - 120 * 60_000,
      );
    }

    const pastOccurrence = new Date(Date.now() - 60_000);
    await requirePrisma().taskBatchRecurrence.update({
      where: { id: recurrence.id },
      data: { nextOccurrenceAt: pastOccurrence },
    });
    const cron = await superAdmin
      .get('/api/v1/internal/cron/task-automation')
      .set('Authorization', `Bearer ${process.env.CRON_SECRET!}`)
      .expect(200);
    expect(cron.body).toMatchObject({
      bulkRecurrences: {
        eligible: expect.any(Number) as number,
        generated: expect.any(Number) as number,
      },
    });
    const afterCron =
      await requirePrisma().taskBatchRecurrence.findUniqueOrThrow({
        where: { id: recurrence.id },
        select: {
          batches: {
            select: {
              occurrenceKey: true,
              tasks: {
                select: {
                  dueAt: true,
                  reminder: { select: { scheduledAt: true, status: true } },
                },
              },
            },
          },
        },
      });
    expect(afterCron.batches).toHaveLength(2);
    const generatedBatch = afterCron.batches.find(
      (batch) => batch.occurrenceKey !== recurrence.batches[0]?.occurrenceKey,
    );
    expect(generatedBatch?.tasks).toHaveLength(2);
    for (const task of generatedBatch?.tasks ?? []) {
      expect(task.reminder?.status).toBe(TaskReminderStatus.PENDING);
      expect(new Date(task.reminder!.scheduledAt).getTime()).toBe(
        new Date(task.dueAt!).getTime() - 120 * 60_000,
      );
    }

    await requirePrisma().user.update({
      where: { id: accounts!.memberB1.id },
      data: { status: UserStatus.INACTIVE },
    });
    try {
      await requirePrisma().taskBatchRecurrence.update({
        where: { id: recurrence.id },
        data: {
          nextOccurrenceAt: new Date(
            pastOccurrence.getTime() - 3 * 24 * 60 * 60 * 1000,
          ),
        },
      });
      await superAdmin
        .get('/api/v1/internal/cron/task-automation')
        .set('Authorization', `Bearer ${process.env.CRON_SECRET!}`)
        .expect(200);
      const blocked =
        await requirePrisma().taskBatchRecurrence.findUniqueOrThrow({
          where: { id: recurrence.id },
          select: {
            lastBlockedReason: true,
            lastBlockedOccurrenceKey: true,
            _count: { select: { batches: true } },
          },
        });
      expect(blocked._count.batches).toBe(2);
      expect(blocked.lastBlockedReason).not.toBeNull();
      expect(blocked.lastBlockedOccurrenceKey).not.toBeNull();
    } finally {
      await requirePrisma().user.update({
        where: { id: accounts!.memberB1.id },
        data: { status: UserStatus.ACTIVE },
      });
    }

    const disabled = await postBulk(
      superAdmin,
      {
        scope: 'GLOBAL',
        title: `recurring disabled reminder -${tag}`,
        recipientMode: TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
        recipientUserIds: [accounts!.memberA1.publicId],
        dueAt: futureDate(2 * 24 * 60 * 60 * 1000),
        recurrence: { frequency: 'WEEKLY' },
      },
      201,
    );
    const disabledBatch = await requirePrisma().taskBatch.findUniqueOrThrow({
      where: { publicId: disabled.batchId },
      select: { recurrenceId: true, tasks: { select: { id: true } } },
    });
    const disabledRecurrence =
      await requirePrisma().taskBatchRecurrence.findUniqueOrThrow({
        where: { id: disabledBatch.recurrenceId! },
        select: {
          reminderLeadMinutes: true,
          batches: {
            select: {
              tasks: {
                select: {
                  id: true,
                  reminder: { select: { id: true } },
                },
              },
            },
          },
        },
      });
    expect(disabledRecurrence.reminderLeadMinutes).toBeNull();
    for (const task of disabledRecurrence.batches[0]?.tasks ?? []) {
      expect(task.reminder).toBeNull();
      expect(
        await requirePrisma().notification.count({
          where: {
            receiverId: accounts!.memberA1.id,
            type: TASK_NOTIFICATION.TASK_REMINDER,
            targetId: task.id,
          },
        }),
      ).toBe(0);
    }

    await postBulk(
      superAdmin,
      {
        scope: 'TEAM',
        teamId: teamAPublicId,
        title: `selected foreign member attempt -${tag}`,
        recipientMode: TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
        recipientUserIds: [accounts!.memberB1.publicId],
      },
      400,
    );
  }, 120_000);

  async function signIn(actor: keyof Accounts): Promise<SessionClient> {
    if (!app) throw new Error('Test app not initialized');
    const account = accounts![actor];
    return signInAs(app.getHttpServer(), {
      email: account.email,
      password: account.password,
    });
  }

  async function postBulk(
    client: SessionClient,
    input: BulkPayload,
    expectedStatus: number,
  ): Promise<BulkResponse> {
    const response = await client.post('/api/v1/tasks/bulk').send({
      title: `R1 ${input.title} -${tag}`,
      description: 'R1 bulk recurrence fixture',
      priority: 'MEDIUM',
      dueAt: input.dueAt ?? futureDate(),
      scope: input.scope,
      ...(input.teamId ? { teamId: input.teamId } : {}),
      ...(input.recipientMode ? { recipientMode: input.recipientMode } : {}),
      ...(input.recipientUserIds
        ? { recipientUserIds: input.recipientUserIds }
        : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.recurrence ? { recurrence: input.recurrence } : {}),
    });
    if (response.status !== expectedStatus) {
      throw new Error(
        `Bulk creation returned ${response.status} (expected ${expectedStatus}): ${JSON.stringify(response.body)}`,
      );
    }
    if (expectedStatus >= 400) {
      expect(response.body).toMatchObject({
        code: TASK_ERROR_CODE.BULK_SELECTED_RECIPIENTS_INVALID,
      });
    }
    return response.body as BulkResponse;
  }

  function requirePrisma(): PrismaService {
    if (!prisma) throw new Error('PrismaService was not initialized');
    return prisma;
  }
});
