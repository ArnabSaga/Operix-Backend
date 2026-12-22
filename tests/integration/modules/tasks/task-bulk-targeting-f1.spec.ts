import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  TaskBatchRecipientMode,
  TaskBatchScope,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { TASK_ERROR_CODE } from '../../../../src/modules/task/task.constant';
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

interface BulkResponse {
  batchId: string;
  recipients: { total: number; admins: number; members: number };
  createdTasks: number;
}

interface PreviewBody {
  scope: string;
  recipientMode: string;
  team: { id: string; name: string } | null;
  eligibility: {
    status: string;
    reason: string | null;
    counts: {
      admins: number;
      members: number;
      teamlessMembers: number;
      eligible: number;
      blocked: number;
    };
  };
  recipients: { id: string; role: UserRole; team: { id: string } | null }[];
  reviewers: { id: string; role: UserRole; recipientCount: number }[];
}

describe('TASK-WORKFLOW-F1 bulk recipient targeting modes', () => {
  const tag = randomUUID().slice(0, 12);
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let accounts: Accounts | undefined;
  let teamAPublicId: string;
  let teamBPublicId: string;
  let clients: {
    superAdmin: SessionClient;
    adminA: SessionClient;
    adminB: SessionClient;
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
        name: `R1 Bulk Team A -${tag}`,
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
    const teamB = await prisma.team.create({
      data: {
        name: `R1 Bulk Team B -${tag}`,
        adminId: accounts.adminB.id,
        members: { create: { memberId: accounts.memberB1.id } },
      },
      select: { publicId: true },
    });
    teamBPublicId = teamB.publicId;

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
    };
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    if (prisma) {
      await cleanupWorkflowFixtures(prisma, tag);
      await prisma.onModuleDestroy();
    }
  }, 120_000);

  it('previews recipient modes with accurate counts, Team isolation, inactive exclusion and authorized options', async () => {
    const everyone = await preview({
      scope: 'TEAM',
      teamId: teamAPublicId,
      recipientMode: 'EVERYONE',
      client: clients.adminA,
    });
    expect(everyone.recipientMode).toBe('EVERYONE');
    expect(everyone.eligibility).toMatchObject({
      status: 'ELIGIBLE',
      counts: {
        admins: 1,
        members: 2,
        teamlessMembers: 0,
        eligible: 3,
        blocked: 0,
      },
    });
    expect(everyone.recipients.map((person) => person.id).sort()).toEqual(
      [
        accounts!.adminA.publicId,
        accounts!.memberA1.publicId,
        accounts!.memberA2.publicId,
      ].sort(),
    );
    expect(everyone.recipients.map((person) => person.id)).not.toContain(
      accounts!.inactiveMemberA.publicId,
    );
    expect(everyone.recipients.map((person) => person.id)).not.toContain(
      accounts!.suspendedMemberA.publicId,
    );

    const membersOnly = await preview({
      scope: 'TEAM',
      teamId: teamAPublicId,
      recipientMode: 'TEAM_MEMBERS_ONLY',
      client: clients.adminA,
    });
    expect(membersOnly.eligibility.counts).toMatchObject({
      admins: 0,
      members: 2,
      eligible: 2,
      blocked: 0,
    });
    expect(membersOnly.recipients.map((person) => person.id).sort()).toEqual(
      [accounts!.memberA1.publicId, accounts!.memberA2.publicId].sort(),
    );

    const adminsOnly = await preview({
      scope: 'TEAM',
      teamId: teamAPublicId,
      recipientMode: 'TEAM_ADMINS_ONLY',
      client: clients.adminA,
    });
    expect(adminsOnly.eligibility.counts).toMatchObject({
      admins: 1,
      members: 0,
      eligible: 1,
      blocked: 0,
    });
    expect(adminsOnly.recipients.map((person) => person.id)).toEqual([
      accounts!.adminA.publicId,
    ]);

    const selected = await preview({
      scope: 'GLOBAL',
      recipientMode: 'SELECTED_INDIVIDUALS',
      recipientIds: [
        accounts!.adminA.publicId,
        accounts!.memberA1.publicId,
        accounts!.memberB1.publicId,
      ],
      client: clients.superAdmin,
    });
    expect(selected.eligibility.counts).toMatchObject({
      admins: 1,
      members: 2,
      eligible: 3,
      blocked: 0,
    });
    expect(selected.recipients.map((person) => person.id).sort()).toEqual(
      [
        accounts!.adminA.publicId,
        accounts!.memberA1.publicId,
        accounts!.memberB1.publicId,
      ].sort(),
    );

    await clients.superAdmin
      .get(
        `/api/v1/tasks/bulk/recipients?scope=GLOBAL&recipientMode=SELECTED_INDIVIDUALS&recipientIds=${accounts!.inactiveMemberA.publicId}`,
      )
      .expect(400)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: TASK_ERROR_CODE.BULK_SELECTED_RECIPIENTS_INVALID,
          details: {
            invalidRecipientIds: [accounts!.inactiveMemberA.publicId],
          },
        });
      });

    const foreign = await clients.adminA
      .get(`/api/v1/tasks/bulk/recipients?scope=TEAM&teamId=${teamBPublicId}`)
      .expect(200);
    const missing = await clients.adminA
      .get(`/api/v1/tasks/bulk/recipients?scope=TEAM&teamId=${randomUUID()}`)
      .expect(200);
    expect(foreign.body).toEqual(missing.body);
    expect((foreign.body as PreviewBody).eligibility.reason).toBe(
      'TEAM_UNAVAILABLE',
    );

    await clients.adminA
      .get(
        `/api/v1/tasks/bulk/recipients?scope=TEAM&teamId=${teamAPublicId}&recipientMode=SELECTED_INDIVIDUALS&recipientIds=${accounts!.memberB1.publicId}`,
      )
      .expect(400)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: TASK_ERROR_CODE.BULK_SELECTED_RECIPIENTS_INVALID,
        });
      });

    const options = await clients.superAdmin
      .get('/api/v1/tasks/bulk/recipient-options?scope=GLOBAL&q=member')
      .expect(200);
    const optionIds = (options.body as { id: string }[]).map((item) => item.id);
    expect(optionIds).toEqual(
      expect.arrayContaining([
        accounts!.memberA1.publicId,
        accounts!.memberA2.publicId,
        accounts!.memberB1.publicId,
      ]),
    );
    expect(optionIds).not.toContain(accounts!.inactiveMemberA.publicId);
    expect(optionIds).not.toContain(accounts!.suspendedMemberA.publicId);

    await clients.adminA
      .get('/api/v1/tasks/bulk/recipient-options?scope=GLOBAL')
      .expect(403);
    await clients.adminB
      .get(
        `/api/v1/tasks/bulk/recipient-options?scope=TEAM&teamId=${teamAPublicId}`,
      )
      .expect(409)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        });
      });
  }, 60_000);

  it('creates each recipient mode with accurate child Task attribution and grouping', async () => {
    const everyone = await createBulkAs('adminA', {
      scope: 'TEAM',
      title: 'mode everyone',
      teamId: teamAPublicId,
      recipientMode: undefined,
    });
    expect(everyone.recipients).toEqual({
      total: 3,
      admins: 1,
      members: 2,
    });
    expect(everyone.createdTasks).toBe(3);
    const everyoneBatch = await batchRow(everyone.batchId);
    expect(everyoneBatch.recipientMode).toBe(TaskBatchRecipientMode.EVERYONE);
    expect(everyoneBatch.idempotencyKey).toBeNull();
    expect(everyoneBatch.tasks).toHaveLength(3);
    expect(new Set(everyoneBatch.tasks.map((task) => task.publicId)).size).toBe(
      3,
    );
    expect(
      everyoneBatch.tasks.map((task) => task.assignments[0]?.responsibleUserId),
    ).toEqual(
      expect.arrayContaining([
        accounts!.adminA.id,
        accounts!.memberA1.id,
        accounts!.memberA2.id,
      ]),
    );

    const membersOnly = await createBulkAs('adminA', {
      scope: 'TEAM',
      title: 'mode members only',
      teamId: teamAPublicId,
      recipientMode: TaskBatchRecipientMode.TEAM_MEMBERS_ONLY,
    });
    expect(membersOnly.recipients).toEqual({
      total: 2,
      admins: 0,
      members: 2,
    });
    expect(membersOnly.createdTasks).toBe(2);
    const membersBatch = await batchRow(membersOnly.batchId);
    expect(membersBatch.recipientMode).toBe(
      TaskBatchRecipientMode.TEAM_MEMBERS_ONLY,
    );
    expect(
      membersBatch.tasks.map((task) => task.assignments[0]?.responsibleUserId),
    ).toEqual(
      expect.arrayContaining([accounts!.memberA1.id, accounts!.memberA2.id]),
    );
    expect(membersBatch.publicId).not.toBe(everyoneBatch.publicId);
    expect(
      membersBatch.tasks.some((task) =>
        everyoneBatch.tasks.some((other) => other.publicId === task.publicId),
      ),
    ).toBe(false);

    const adminsOnly = await createBulkAs('adminA', {
      scope: 'TEAM',
      title: 'mode admins only',
      teamId: teamAPublicId,
      recipientMode: TaskBatchRecipientMode.TEAM_ADMINS_ONLY,
    });
    expect(adminsOnly.recipients).toEqual({
      total: 1,
      admins: 1,
      members: 0,
    });
    expect(adminsOnly.createdTasks).toBe(1);
    const adminsBatch = await batchRow(adminsOnly.batchId);
    expect(adminsBatch.recipientMode).toBe(
      TaskBatchRecipientMode.TEAM_ADMINS_ONLY,
    );
    expect(
      adminsBatch.tasks.map((task) => task.assignments[0]?.responsibleUserId),
    ).toEqual([accounts!.adminA.id]);
    expect(adminsBatch.tasks[0]?.reviewerUserId).toBe(accounts!.superAdmin.id);

    const selected = await createBulkAs('superAdmin', {
      scope: 'GLOBAL',
      title: 'mode selected global',
      recipientMode: TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
      recipientUserIds: [
        accounts!.adminA.publicId,
        accounts!.memberA1.publicId,
        accounts!.memberB1.publicId,
      ],
    });
    expect(selected.recipients).toEqual({
      total: 3,
      admins: 1,
      members: 2,
    });
    expect(selected.createdTasks).toBe(3);
    const selectedBatch = await batchRow(selected.batchId);
    expect(selectedBatch.recipientMode).toBe(
      TaskBatchRecipientMode.SELECTED_INDIVIDUALS,
    );
    expect(selectedBatch.scope).toBe(TaskBatchScope.GLOBAL);
    expect(
      selectedBatch.tasks.map((task) => task.assignments[0]?.responsibleUserId),
    ).toEqual(
      expect.arrayContaining([
        accounts!.adminA.id,
        accounts!.memberA1.id,
        accounts!.memberB1.id,
      ]),
    );
    const memberA1Task = selectedBatch.tasks.find(
      (task) =>
        task.assignments[0]?.responsibleUserId === accounts!.memberA1.id,
    );
    const memberB1Task = selectedBatch.tasks.find(
      (task) =>
        task.assignments[0]?.responsibleUserId === accounts!.memberB1.id,
    );
    const adminTask = selectedBatch.tasks.find(
      (task) => task.assignments[0]?.responsibleUserId === accounts!.adminA.id,
    );
    expect(memberA1Task?.teamId).toBe(await teamInternalId(teamAPublicId));
    expect(memberB1Task?.teamId).toBe(await teamInternalId(teamBPublicId));
    expect(memberA1Task?.reviewerUserId).toBe(accounts!.adminA.id);
    expect(memberB1Task?.reviewerUserId).toBe(accounts!.adminB.id);
    expect(adminTask?.reviewerUserId).toBe(accounts!.superAdmin.id);

    await createBulkAs(
      'adminB',
      {
        scope: 'TEAM',
        title: 'foreign team attempt',
        teamId: teamAPublicId,
        recipientMode: TaskBatchRecipientMode.EVERYONE,
      },
      409,
    );
  }, 120_000);

  async function createBulkAs(
    actor: 'adminA' | 'adminB' | 'superAdmin',
    input: {
      scope: 'TEAM' | 'GLOBAL';
      title: string;
      dueAt?: string;
      teamId?: string;
      recipientMode?: TaskBatchRecipientMode;
      recipientUserIds?: string[];
    },
    expectedStatus = 201,
  ): Promise<BulkResponse> {
    const response = await clients[actor].post('/api/v1/tasks/bulk').send({
      title: `R1 ${input.title} -${tag}`,
      description: 'R1 bulk fixture',
      priority: 'MEDIUM',
      dueAt: input.dueAt ?? futureDate(),
      scope: input.scope,
      ...(input.teamId ? { teamId: input.teamId } : {}),
      ...(input.recipientMode ? { recipientMode: input.recipientMode } : {}),
      ...(input.recipientUserIds
        ? { recipientUserIds: input.recipientUserIds }
        : {}),
    });
    if (response.status !== expectedStatus) {
      throw new Error(
        `Bulk creation returned ${response.status} (expected ${expectedStatus}): ${JSON.stringify(response.body)}`,
      );
    }
    return response.body as BulkResponse;
  }

  async function preview(input: {
    scope: 'TEAM' | 'GLOBAL';
    teamId?: string;
    recipientMode: string;
    recipientIds?: string[];
    client: SessionClient;
  }): Promise<PreviewBody> {
    const params = new URLSearchParams({
      scope: input.scope,
      recipientMode: input.recipientMode,
    });
    if (input.teamId) params.set('teamId', input.teamId);
    if (input.recipientIds) {
      params.set('recipientIds', input.recipientIds.join(','));
    }
    const response = await input.client
      .get(`/api/v1/tasks/bulk/recipients?${params.toString()}`)
      .expect(200);
    return response.body as PreviewBody;
  }

  async function batchRow(publicId: string) {
    return requirePrisma().taskBatch.findUniqueOrThrow({
      where: { publicId },
      select: {
        id: true,
        publicId: true,
        scope: true,
        recipientMode: true,
        idempotencyKey: true,
        recurrenceId: true,
        tasks: {
          select: {
            id: true,
            publicId: true,
            teamId: true,
            reviewerUserId: true,
            status: true,
            assignments: {
              where: { unassignedAt: null },
              select: { responsibleUserId: true },
            },
          },
        },
      },
    });
  }

  async function teamInternalId(publicId: string): Promise<string> {
    const team = await requirePrisma().team.findUniqueOrThrow({
      where: { publicId },
      select: { id: true },
    });
    return team.id;
  }

  function requirePrisma(): PrismaService {
    if (!prisma) throw new Error('PrismaService was not initialized');
    return prisma;
  }
});
