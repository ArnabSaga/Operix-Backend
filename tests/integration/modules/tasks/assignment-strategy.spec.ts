import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { PrismaClient } from '../../../../generated/prisma/client';
import {
  TaskCompletionMode,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { PrismaService } from '../../../../src/database/prisma.service';
import { TASK_ERROR_CODE } from '../../../../src/modules/task/task.constant';
import { TaskService } from '../../../../src/modules/task/task.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import type { MailService } from '../../../../src/shared/mail/mail.service';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

interface Fixture {
  prefix: string;
  chiefId: string;
  adminAId: string;
  memberAId: string;
  memberAPublicId: string;
  teamAId: string;
  teamAPublicId: string;
  userIds: string[];
}

describe('Explicit Task assignment strategy', () => {
  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;
  let service: TaskService | undefined;
  const createdPublicIds: string[] = [];

  beforeAll(async () => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
    fixture = await createFixture(prisma);
    const mail = {
      sendTaskAssignedEmail: () => Promise.resolve(),
    } as unknown as MailService;
    service = new TaskService(prisma as unknown as PrismaService, mail);
  }, 120_000);

  afterAll(async () => {
    if (prisma && fixture) {
      const tasks = await prisma.task.findMany({
        where: { publicId: { in: createdPublicIds } },
        select: { id: true },
      });
      const ids = tasks.map((task) => task.id);
      await prisma.notification.deleteMany({
        where: { targetPublicId: { in: createdPublicIds } },
      });
      await prisma.activityLog.deleteMany({
        where: { entityType: 'TASK', entityId: { in: ids } },
      });
      await prisma.task.deleteMany({ where: { id: { in: ids } } });
      await prisma.teamMember.deleteMany({
        where: { memberId: { in: fixture.userIds } },
      });
      await prisma.team.deleteMany({ where: { id: fixture.teamAId } });
      await prisma.user.deleteMany({ where: { id: { in: fixture.userIds } } });
    }
    await prisma?.$disconnect();
    await pool?.end();
  }, 120_000);

  function adminViewer(): OperixViewer {
    return {
      userId: fixture!.adminAId,
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
      scope: { type: 'ADMIN', teamIds: [fixture!.teamAId] },
    };
  }

  function chiefViewer(): OperixViewer {
    return {
      userId: fixture!.chiefId,
      role: UserRole.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      scope: { type: 'GLOBAL' },
    };
  }

  async function create(
    viewer: OperixViewer,
    dto: Record<string, unknown>,
  ): Promise<string> {
    const result = await service!.createTask(viewer, dto as never);
    createdPublicIds.push(result.id);
    return result.id;
  }

  async function persisted(publicId: string) {
    return requirePrisma().task.findUniqueOrThrow({
      where: { publicId },
      select: {
        id: true,
        scope: true,
        status: true,
        allowSelfClaim: true,
        assignments: {
          where: { unassignedAt: null },
          select: { responsibleUserId: true },
        },
      },
    });
  }

  it('persists explicit Open Claim as pending and claimable', async () => {
    const publicId = await create(adminViewer(), {
      title: 'Open Team work',
      teamId: fixture!.teamAPublicId,
      completionMode: TaskCompletionMode.DIRECT,
      assignmentStrategy: 'OPEN_CLAIM',
    });

    const task = await persisted(publicId);
    expect(task.status).toBe(TaskStatus.PENDING);
    expect(task.allowSelfClaim).toBe(true);
    expect(task.assignments).toHaveLength(0);
  }, 60_000);

  it('persists explicit Open Claim for a Global Task', async () => {
    const publicId = await create(chiefViewer(), {
      title: 'Open Global work',
      scope: TaskScope.GLOBAL,
      assignmentStrategy: 'OPEN_CLAIM',
    });

    const task = await persisted(publicId);
    expect(task.scope).toBe(TaskScope.GLOBAL);
    expect(task.status).toBe(TaskStatus.PENDING);
    expect(task.allowSelfClaim).toBe(true);
    expect(task.assignments).toHaveLength(0);
  }, 60_000);

  it('persists explicit Direct Assign as assigned without claimability', async () => {
    const publicId = await create(adminViewer(), {
      title: 'Direct Team work',
      teamId: fixture!.teamAPublicId,
      completionMode: TaskCompletionMode.DIRECT,
      responsibleUserId: fixture!.memberAPublicId,
      assignmentStrategy: 'DIRECT_ASSIGN',
    });

    const task = await persisted(publicId);
    expect(task.status).toBe(TaskStatus.ASSIGNED);
    expect(task.allowSelfClaim).toBe(false);
    expect(task.assignments).toEqual([
      { responsibleUserId: fixture!.memberAId },
    ]);
  }, 60_000);

  it('persists explicit Direct Assign for a Global Task', async () => {
    const publicId = await create(chiefViewer(), {
      title: 'Direct Global work',
      scope: TaskScope.GLOBAL,
      responsibleUserId: fixture!.memberAPublicId,
      assignmentStrategy: 'DIRECT_ASSIGN',
    });

    const task = await persisted(publicId);
    expect(task.scope).toBe(TaskScope.GLOBAL);
    expect(task.status).toBe(TaskStatus.ASSIGNED);
    expect(task.allowSelfClaim).toBe(false);
    expect(task.assignments).toHaveLength(1);
  }, 60_000);

  it('rejects contradictory strategies without creating any Task', async () => {
    const before = createdPublicIds.length;

    const rejected: Record<string, unknown>[] = [
      {
        title: 'No assignee',
        teamId: fixture!.teamAPublicId,
        completionMode: TaskCompletionMode.DIRECT,
        assignmentStrategy: 'DIRECT_ASSIGN',
      },
      {
        title: 'Direct plus self claim',
        teamId: fixture!.teamAPublicId,
        completionMode: TaskCompletionMode.DIRECT,
        responsibleUserId: fixture!.memberAPublicId,
        allowSelfClaim: true,
        assignmentStrategy: 'DIRECT_ASSIGN',
      },
      {
        title: 'Open with assignee',
        teamId: fixture!.teamAPublicId,
        completionMode: TaskCompletionMode.DIRECT,
        responsibleUserId: fixture!.memberAPublicId,
        assignmentStrategy: 'OPEN_CLAIM',
      },
      {
        title: 'Open with claim disabled',
        teamId: fixture!.teamAPublicId,
        completionMode: TaskCompletionMode.DIRECT,
        allowSelfClaim: false,
        assignmentStrategy: 'OPEN_CLAIM',
      },
      {
        title: 'Open recurring',
        teamId: fixture!.teamAPublicId,
        dueAt: new Date('2099-09-25T11:00:00.000Z'),
        recurrence: { frequency: 'MONTHLY' },
        assignmentStrategy: 'OPEN_CLAIM',
      },
    ];

    for (const dto of rejected) {
      await expect(
        service!.createTask(adminViewer(), dto as never),
      ).rejects.toMatchObject({
        status: 400,
        response: {
          code: TASK_ERROR_CODE.INVALID_TASK_ASSIGNMENT_STRATEGY,
        },
      });
    }

    expect(createdPublicIds).toHaveLength(before);
  }, 60_000);

  it('preserves legacy Team inference when the strategy is omitted', async () => {
    const publicId = await create(adminViewer(), {
      title: 'Legacy Team work',
      teamId: fixture!.teamAPublicId,
      completionMode: TaskCompletionMode.DIRECT,
    });

    const task = await persisted(publicId);
    expect(task.status).toBe(TaskStatus.PENDING);
    expect(task.allowSelfClaim).toBe(false);
  }, 60_000);

  it('preserves the documented legacy Global coercion when the strategy is omitted', async () => {
    const publicId = await create(chiefViewer(), {
      title: 'Legacy ambiguous Global',
      scope: TaskScope.GLOBAL,
      allowSelfClaim: false,
    });

    const task = await persisted(publicId);
    expect(task.scope).toBe(TaskScope.GLOBAL);
    expect(task.status).toBe(TaskStatus.PENDING);
    expect(task.allowSelfClaim).toBe(true);
    expect(task.assignments).toHaveLength(0);
  }, 60_000);

  function requirePrisma(): PrismaClient {
    if (!prisma) throw new Error('Prisma was not initialized');
    return prisma;
  }
});

async function createFixture(client: PrismaClient): Promise<Fixture> {
  const prefix = `b2-strategy-${randomUUID()}`;
  const chiefId = `${prefix}-chief`;
  const adminAId = `${prefix}-admin-a`;
  const memberAId = `${prefix}-member-a`;

  await client.user.createMany({
    data: [
      {
        id: chiefId,
        name: 'Strategy Chief',
        email: `${chiefId}@operix.test`,
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        id: adminAId,
        name: 'Strategy Admin',
        email: `${adminAId}@operix.test`,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        id: memberAId,
        name: 'Strategy Member',
        email: `${memberAId}@operix.test`,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
    ],
  });

  const teamA = await client.team.create({
    data: {
      name: `Strategy Team ${prefix}`,
      adminId: adminAId,
      members: { create: [{ memberId: memberAId }] },
    },
    select: { id: true, publicId: true },
  });

  const member = await client.user.findUniqueOrThrow({
    where: { id: memberAId },
    select: { publicId: true },
  });

  return {
    prefix,
    chiefId,
    adminAId,
    memberAId,
    memberAPublicId: member.publicId,
    teamAId: teamA.id,
    teamAPublicId: teamA.publicId,
    userIds: [chiefId, adminAId, memberAId],
  };
}
