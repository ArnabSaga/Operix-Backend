import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';

import {
  TaskCompletionMode,
  TaskDistributionStatus,
  TaskPriority,
  TaskRecurrenceFrequency,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { TASK_ERROR_CODE } from '../../../../src/modules/task/task.constant';
import { APP_ERROR_CODE } from '../../../../src/shared/errors/app-error-code.constant';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { createTestApplication } from '../../../support/server/create-test-application';
import {
  signInAs,
  type SessionClient,
} from '../../../support/auth/session-client';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
jestApi.setTimeout(120_000);

const password = 'integration-password';
const runId = randomUUID();
const tag = runId.slice(0, 8).toUpperCase();

const emails = {
  chief: `b2c-chief-${runId}@operix.test`,
  adminA: `b2c-admin-a-${runId}@operix.test`,
  adminB: `b2c-admin-b-${runId}@operix.test`,
  adminInactive: `b2c-admin-inactive-${runId}@operix.test`,
  memberA: `b2c-member-a-${runId}@operix.test`,
  teamless: `b2c-teamless-${runId}@operix.test`,
};

type EmailKey = keyof typeof emails;

interface Fixture {
  userIds: Record<EmailKey, string>;
  userPublicIds: Record<EmailKey, string>;
  teamIds: { teamA: string; teamB: string };
  tasks: {
    globalClaim: string;
    globalDisabled: string;
    globalRecurring: string;
    globalMemberClaim: string;
    globalRaceAdmins: string;
    globalRaceMixed: string;
    globalLifecycle: string;
    ownTeam: string;
    foreignTeam: string;
    ownIndividual: string;
    foreignIndividual: string;
  };
}

interface TaskBody {
  id: string;
  status: string;
  scope: string;
  responsible: { id: string } | null;
}

interface TaskListBody {
  data: TaskBody[];
  meta: { total: number };
}

interface ErrorBody {
  code: string;
}

const bodyOf = <T>(response: { body: unknown }): T => response.body as T;

describe('Stage B2 Admin Global claiming', () => {
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let fixture: Fixture | undefined;
  let recurrenceId: string | undefined;
  const clients: Partial<Record<EmailKey, SessionClient>> = {};

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();
    process.env.NODE_ENV = 'test';
    process.env.PORT = '3000';
    process.env.DATABASE_URL = databaseUrl;
    process.env.FRONTEND_URL = 'http://localhost:3001';
    process.env.FRONTEND_APP_URL = 'http://localhost:3001';
    process.env.SWAGGER_ENABLED = 'false';
    process.env.SMTP_ENABLED = 'false';
    process.env.BETTER_AUTH_SECRET = 'test-secret-that-is-long-enough-for-auth';
    process.env.BETTER_AUTH_URL = 'http://localhost:3000';
    process.env.OPERIX_BUSINESS_TIMEZONE = 'Asia/Dhaka';

    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );

    const seedAuth = createOperixSeedAuth({
      prisma,
      baseUrl: process.env.BETTER_AUTH_URL,
      secret: process.env.BETTER_AUTH_SECRET,
    });

    await Promise.all(
      (Object.keys(emails) as EmailKey[]).map((key) =>
        seedAuth.api.signUpEmail({
          body: { email: emails[key], password, name: `B2C ${key}` },
        }),
      ),
    );

    const users = await prisma.user.findMany({
      where: { email: { in: Object.values(emails) } },
      select: { id: true, email: true, publicId: true },
    });
    const userFor = (email: string) => {
      const user = users.find((candidate) => candidate.email === email);
      if (!user) throw new Error(`Missing seeded user ${email}`);
      return user;
    };

    const userIds = {
      chief: userFor(emails.chief).id,
      adminA: userFor(emails.adminA).id,
      adminB: userFor(emails.adminB).id,
      adminInactive: userFor(emails.adminInactive).id,
      memberA: userFor(emails.memberA).id,
      teamless: userFor(emails.teamless).id,
    };
    const userPublicIds = {
      chief: userFor(emails.chief).publicId,
      adminA: userFor(emails.adminA).publicId,
      adminB: userFor(emails.adminB).publicId,
      adminInactive: userFor(emails.adminInactive).publicId,
      memberA: userFor(emails.memberA).publicId,
      teamless: userFor(emails.teamless).publicId,
    };

    await prisma.$transaction([
      prisma.user.update({
        where: { id: userIds.chief },
        data: { role: UserRole.SUPER_ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.adminA },
        data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.adminB },
        data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.adminInactive },
        data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.memberA },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.teamless },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
    ]);

    const teamA = await prisma.team.create({
      data: { name: `B2C Team A ${tag}`, adminId: userIds.adminA },
    });
    const teamB = await prisma.team.create({
      data: { name: `B2C Team B ${tag}`, adminId: userIds.adminB },
    });
    await prisma.teamMember.create({
      data: { teamId: teamA.id, memberId: userIds.memberA },
    });

    const occurrenceAnchor = new Date(Date.now() + 86_400_000);
    const recurrence = await prisma.taskRecurrence.create({
      data: {
        frequency: TaskRecurrenceFrequency.WEEKLY,
        scope: TaskScope.GLOBAL,
        createdById: userIds.chief,
        defaultResponsibleUserId: userIds.memberA,
        title: `B2C recurring ${tag}`,
        anchorDueAt: occurrenceAnchor,
        anchorLocalTime: '10:00',
        nextOccurrenceAt: occurrenceAnchor,
      },
      select: { id: true },
    });
    recurrenceId = recurrence.id;

    const createTask = (input: {
      suffix: string;
      scope: TaskScope;
      status: TaskStatus;
      createdById: string;
      teamId?: string;
      allowSelfClaim?: boolean;
      completionMode?: TaskCompletionMode;
      recurrenceId?: string;
    }) =>
      prisma!.task.create({
        data: {
          referenceCode: `B2C-${tag}-${input.suffix}`,
          title: `B2C ${input.suffix} ${tag}`,
          priority: TaskPriority.HIGH,
          status: input.status,
          scope: input.scope,
          teamId: input.teamId ?? null,
          createdById: input.createdById,
          allowSelfClaim: input.allowSelfClaim ?? false,
          completionMode: input.completionMode ?? TaskCompletionMode.DIRECT,
          recurrenceId: input.recurrenceId ?? null,
        },
        select: { id: true, publicId: true },
      });

    const globalClaim = await createTask({
      suffix: 'GLOBAL-CLAIM',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      allowSelfClaim: true,
    });
    await prisma.taskDistribution.create({
      data: {
        taskId: globalClaim.id,
        scheduledAt: new Date(Date.now() + 3_600_000),
        status: TaskDistributionStatus.PENDING,
      },
    });
    const globalDisabled = await createTask({
      suffix: 'GLOBAL-DISABLED',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      allowSelfClaim: false,
    });
    const globalRecurring = await createTask({
      suffix: 'GLOBAL-RECURRING',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      allowSelfClaim: true,
      recurrenceId: recurrence.id,
    });
    const globalMemberClaim = await createTask({
      suffix: 'GLOBAL-MEMBER',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      allowSelfClaim: true,
    });
    const globalRaceAdmins = await createTask({
      suffix: 'GLOBAL-RACE-ADMINS',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      allowSelfClaim: true,
    });
    const globalRaceMixed = await createTask({
      suffix: 'GLOBAL-RACE-MIXED',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      allowSelfClaim: true,
    });
    const globalLifecycle = await createTask({
      suffix: 'GLOBAL-LIFECYCLE',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      allowSelfClaim: true,
    });
    const ownTeam = await createTask({
      suffix: 'OWN-TEAM',
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      createdById: userIds.adminA,
      teamId: teamA.id,
      allowSelfClaim: true,
    });
    const foreignTeam = await createTask({
      suffix: 'FOREIGN-TEAM',
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      createdById: userIds.adminB,
      teamId: teamB.id,
      allowSelfClaim: true,
    });
    const ownIndividual = await createTask({
      suffix: 'OWN-INDIVIDUAL',
      scope: TaskScope.INDIVIDUAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      allowSelfClaim: true,
    });
    const foreignIndividual = await createTask({
      suffix: 'FOREIGN-INDIVIDUAL',
      scope: TaskScope.INDIVIDUAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      allowSelfClaim: true,
    });

    await prisma.taskAssignment.createMany({
      data: [
        {
          taskId: ownIndividual.id,
          responsibleUserId: userIds.adminA,
          assignedById: userIds.chief,
        },
        {
          taskId: foreignIndividual.id,
          responsibleUserId: userIds.adminB,
          assignedById: userIds.chief,
        },
      ],
    });

    fixture = {
      userIds,
      userPublicIds,
      teamIds: { teamA: teamA.id, teamB: teamB.id },
      tasks: {
        globalClaim: globalClaim.publicId,
        globalDisabled: globalDisabled.publicId,
        globalRecurring: globalRecurring.publicId,
        globalMemberClaim: globalMemberClaim.publicId,
        globalRaceAdmins: globalRaceAdmins.publicId,
        globalRaceMixed: globalRaceMixed.publicId,
        globalLifecycle: globalLifecycle.publicId,
        ownTeam: ownTeam.publicId,
        foreignTeam: foreignTeam.publicId,
        ownIndividual: ownIndividual.publicId,
        foreignIndividual: foreignIndividual.publicId,
      },
    };

    app = await createTestApplication();
    for (const key of Object.keys(emails) as EmailKey[]) {
      clients[key] = await signInAs(app.getHttpServer(), {
        email: emails[key],
        password,
      });
    }
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    if (prisma && fixture) {
      const taskPublicIds = Object.values(fixture.tasks);
      const dbTasks = await prisma.task.findMany({
        where: { publicId: { in: taskPublicIds } },
        select: { id: true },
      });
      const internalTaskIds = dbTasks.map((task) => task.id);

      await prisma.notification.deleteMany({
        where: { targetPublicId: { in: taskPublicIds } },
      });
      await prisma.activityLog.deleteMany({
        where: { entityType: 'TASK', entityId: { in: internalTaskIds } },
      });
      await prisma.task.deleteMany({ where: { id: { in: internalTaskIds } } });
      if (recurrenceId) {
        await prisma.taskRecurrence.deleteMany({
          where: { id: recurrenceId },
        });
      }

      const userIds = Object.values(fixture.userIds);
      await prisma.teamMember.deleteMany({
        where: { memberId: { in: userIds } },
      });
      await prisma.team.deleteMany({
        where: { id: { in: Object.values(fixture.teamIds) } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma?.onModuleDestroy();
  }, 180_000);

  async function claimWriteCounts(taskPublicId: string) {
    const task = await prisma!.task.findUniqueOrThrow({
      where: { publicId: taskPublicId },
      select: { id: true, status: true },
    });
    return {
      status: task.status,
      assignments: await prisma!.taskAssignment.count({
        where: { taskId: task.id },
      }),
      history: await prisma!.taskStatusHistory.count({
        where: { taskId: task.id },
      }),
      activity: await prisma!.activityLog.count({
        where: { entityType: 'TASK', entityId: task.id },
      }),
      notifications: await prisma!.notification.count({
        where: { targetPublicId: taskPublicId },
      }),
    };
  }

  describe('Admin claim authorization matrix', () => {
    it('lets an ACTIVE Admin claim an eligible Global Task', async () => {
      const response = await client('adminA')
        .post(`/api/v1/tasks/${task('globalClaim')}/claim`)
        .expect(201);

      const body = bodyOf<TaskBody>(response);
      expect(body.status).toBe(TaskStatus.ASSIGNED);
      expect(body.scope).toBe(TaskScope.GLOBAL);
      expect(body.responsible).not.toBeNull();
      expect(body.responsible?.id).toBe(fixture!.userPublicIds.adminA);
    });

    it('keeps an Admin away from its own readable Team Task with 403', async () => {
      const before = await claimWriteCounts(task('ownTeam'));
      await client('adminA')
        .post(`/api/v1/tasks/${task('ownTeam')}/claim`)
        .expect(403)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            APP_ERROR_CODE.FORBIDDEN,
          );
        });
      expect(await claimWriteCounts(task('ownTeam'))).toEqual(before);
    });

    it('masks an unreadable foreign Team Task as 404', async () => {
      const before = await claimWriteCounts(task('foreignTeam'));
      const response = await client('adminA')
        .post(`/api/v1/tasks/${task('foreignTeam')}/claim`)
        .expect(404);
      expect(bodyOf<ErrorBody>(response).code).toBe(
        TASK_ERROR_CODE.TASK_NOT_FOUND,
      );
      expect(await claimWriteCounts(task('foreignTeam'))).toEqual(before);
    });

    it('keeps an Admin away from its own readable Individual Task with 403', async () => {
      const before = await claimWriteCounts(task('ownIndividual'));
      await client('adminA')
        .post(`/api/v1/tasks/${task('ownIndividual')}/claim`)
        .expect(403)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            APP_ERROR_CODE.FORBIDDEN,
          );
        });
      expect(await claimWriteCounts(task('ownIndividual'))).toEqual(before);
    });

    it('masks an unreadable foreign Individual Task as 404', async () => {
      const before = await claimWriteCounts(task('foreignIndividual'));
      await client('adminA')
        .post(`/api/v1/tasks/${task('foreignIndividual')}/claim`)
        .expect(404)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            TASK_ERROR_CODE.TASK_NOT_FOUND,
          );
        });
      expect(await claimWriteCounts(task('foreignIndividual'))).toEqual(before);
    });

    it('returns the same 404 for a nonexistent Task', async () => {
      const response = await client('adminA')
        .post(`/api/v1/tasks/${randomUUID()}/claim`)
        .expect(404);
      expect(bodyOf<ErrorBody>(response).code).toBe(
        TASK_ERROR_CODE.TASK_NOT_FOUND,
      );
    });

    it('keeps SUPER_ADMIN self claim forbidden', async () => {
      await client('chief')
        .post(`/api/v1/tasks/${task('globalDisabled')}/claim`)
        .expect(403)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            APP_ERROR_CODE.FORBIDDEN,
          );
        });
    });

    it('refuses an inactive Admin claim', async () => {
      await prisma!.user.update({
        where: { id: fixture!.userIds.adminInactive },
        data: { status: UserStatus.INACTIVE },
      });

      await client('adminInactive')
        .post(`/api/v1/tasks/${task('globalDisabled')}/claim`)
        .expect(403)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            APP_ERROR_CODE.ACCOUNT_INACTIVE,
          );
        });
    });

    it('keeps the disabled Global Task conflict for an Admin', async () => {
      await client('adminA')
        .post(`/api/v1/tasks/${task('globalDisabled')}/claim`)
        .expect(409)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            TASK_ERROR_CODE.TASK_SELF_CLAIM_DISABLED,
          );
        });
    });

    it('keeps the recurring Global Task conflict for an Admin', async () => {
      await client('adminA')
        .post(`/api/v1/tasks/${task('globalRecurring')}/claim`)
        .expect(409)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            TASK_ERROR_CODE.TASK_SELF_CLAIM_NOT_ALLOWED_FOR_RECURRING_TASK,
          );
        });
    });

    it('keeps MEMBER claiming unchanged for a foreign Team Task', async () => {
      await client('memberA')
        .post(`/api/v1/tasks/${task('foreignTeam')}/claim`)
        .expect(403)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            APP_ERROR_CODE.FORBIDDEN,
          );
        });
    });

    it('keeps MEMBER Global claiming unchanged', async () => {
      await client('memberA')
        .post(`/api/v1/tasks/${task('globalMemberClaim')}/claim`)
        .expect(201)
        .expect((response) => {
          expect(bodyOf<TaskBody>(response).status).toBe(TaskStatus.ASSIGNED);
        });
    });
  });

  describe('claim side effects and lifecycle', () => {
    it('notifies the creator with role-neutral wording', async () => {
      const notification = await prisma!.notification.findFirstOrThrow({
        where: {
          receiverId: fixture!.userIds.chief,
          type: 'TASK_CLAIMED',
          targetPublicId: task('globalClaim'),
        },
        select: { body: true },
      });
      expect(notification.body).toBe(`"B2C GLOBAL-CLAIM ${tag}" was claimed.`);
      expect(notification.body).not.toMatch(/Member|Admin/i);
    });

    it('shows the claimed Global Task in the Admin My Tasks list', async () => {
      const response = await client('adminA')
        .get('/api/v1/tasks')
        .query({ q: `B2C-${tag}-GLOBAL-CLAIM` })
        .expect(200);

      const codes = bodyOf<TaskListBody>(response).data.map((row) => row.id);
      expect(codes).toContain(task('globalClaim'));
    });

    it('grants no definition, assignment, self-claim or distribution authority', async () => {
      const before = await claimWriteCounts(task('globalClaim'));
      await client('adminA')
        .patch(`/api/v1/tasks/${task('globalClaim')}`)
        .send({ title: 'Hijacked' })
        .expect(403);
      await client('adminA')
        .post(`/api/v1/tasks/${task('globalClaim')}/assignments`)
        .send({ responsibleUserId: fixture!.userPublicIds.memberA })
        .expect(403);
      await client('adminA')
        .patch(`/api/v1/tasks/${task('globalClaim')}/self-claim`)
        .send({ enabled: false })
        .expect(403);
      await client('adminA')
        .patch(`/api/v1/tasks/${task('globalClaim')}/distribution`)
        .send({ scheduledAt: new Date(Date.now() + 7_200_000).toISOString() })
        .expect(403)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            APP_ERROR_CODE.FORBIDDEN,
          );
        });
      expect(await claimWriteCounts(task('globalClaim'))).toEqual(before);

      const dbTask = await prisma!.task.findUniqueOrThrow({
        where: { publicId: task('globalClaim') },
        select: { title: true, allowSelfClaim: true },
      });
      expect(dbTask.title).toBe(`B2C GLOBAL-CLAIM ${tag}`);
      expect(dbTask.allowSelfClaim).toBe(true);
    });

    it('lets a claiming Admin start and directly complete Global work', async () => {
      await client('adminA')
        .post(`/api/v1/tasks/${task('globalLifecycle')}/claim`)
        .expect(201);
      await client('adminA')
        .post(`/api/v1/tasks/${task('globalLifecycle')}/start`)
        .expect(201);
      const completed = await client('adminA')
        .post(`/api/v1/tasks/${task('globalLifecycle')}/complete`)
        .send({ completionNote: 'Admin completed the Global work.' })
        .expect(201);

      const body = bodyOf<TaskBody>(completed);
      expect(body.status).toBe(TaskStatus.COMPLETED);

      const dbTask = await prisma!.task.findUniqueOrThrow({
        where: { publicId: task('globalLifecycle') },
        select: { id: true, completionNote: true },
      });
      expect(dbTask.completionNote).toBe('Admin completed the Global work.');
      const history = await prisma!.taskStatusHistory.findMany({
        where: { taskId: dbTask.id },
        select: { fromStatus: true, toStatus: true, notes: true },
      });
      expect(history.map((entry) => entry.toStatus).sort()).toEqual(
        [
          TaskStatus.ASSIGNED,
          TaskStatus.IN_PROGRESS,
          TaskStatus.COMPLETED,
        ].sort(),
      );
      expect(history.map((entry) => entry.notes)).toContain(
        'Task completed directly.',
      );
    });
  });

  describe('one winner under concurrency', () => {
    it('lets exactly one of two racing Admins win', async () => {
      const responses = await Promise.all([
        client('adminA').post(
          `/api/v1/tasks/${task('globalRaceAdmins')}/claim`,
        ),
        client('adminB').post(
          `/api/v1/tasks/${task('globalRaceAdmins')}/claim`,
        ),
      ]);

      expect(responses.map((response) => response.status).sort()).toEqual([
        201, 409,
      ]);

      const dbTask = await prisma!.task.findUniqueOrThrow({
        where: { publicId: task('globalRaceAdmins') },
        select: { id: true, status: true },
      });
      expect(dbTask.status).toBe(TaskStatus.ASSIGNED);
      expect(
        await prisma!.taskAssignment.count({
          where: { taskId: dbTask.id, unassignedAt: null },
        }),
      ).toBe(1);
      expect(
        await prisma!.taskStatusHistory.count({ where: { taskId: dbTask.id } }),
      ).toBe(1);
    });

    it('lets exactly one of a racing Admin and Member win', async () => {
      const responses = await Promise.all([
        client('adminA').post(`/api/v1/tasks/${task('globalRaceMixed')}/claim`),
        client('teamless').post(
          `/api/v1/tasks/${task('globalRaceMixed')}/claim`,
        ),
      ]);

      expect(responses.map((response) => response.status).sort()).toEqual([
        201, 409,
      ]);

      const dbTask = await prisma!.task.findUniqueOrThrow({
        where: { publicId: task('globalRaceMixed') },
        select: { id: true, status: true },
      });
      expect(dbTask.status).toBe(TaskStatus.ASSIGNED);
      expect(
        await prisma!.taskAssignment.count({
          where: { taskId: dbTask.id, unassignedAt: null },
        }),
      ).toBe(1);
    });
  });

  function client(key: EmailKey): SessionClient {
    const value = clients[key];
    if (!value) throw new Error(`Missing session client for ${key}`);
    return value;
  }

  function task(key: keyof Fixture['tasks']): string {
    if (!fixture) throw new Error('Fixture was not initialized');
    return fixture.tasks[key];
  }
});
