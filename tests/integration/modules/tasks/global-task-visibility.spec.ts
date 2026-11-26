import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';

import {
  TaskDistributionStatus,
  TaskPriority,
  TaskReminderStatus,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { TASK_ERROR_CODE } from '../../../../src/modules/task/task.constant';
import { TaskService } from '../../../../src/modules/task/task.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import { APP_ERROR_CODE } from '../../../../src/shared/errors/app-error-code.constant';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { createTestApplication } from '../../../support/server/create-test-application';
import {
  signInAs,
  type SessionClient,
} from '../../../support/auth/session-client';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
jestApi.setTimeout(60_000);

const password = 'integration-password';
const runId = randomUUID();
const tag = runId.slice(0, 8).toUpperCase();

const emails = {
  chief: `b1g-chief-${runId}@operix.test`,
  adminA: `b1g-admin-a-${runId}@operix.test`,
  adminB: `b1g-admin-b-${runId}@operix.test`,
  adminC: `b1g-admin-c-${runId}@operix.test`,
  memberA: `b1g-member-a-${runId}@operix.test`,
  memberB: `b1g-member-b-${runId}@operix.test`,
  teamless: `b1g-teamless-${runId}@operix.test`,
};

interface Fixture {
  userIds: Record<keyof typeof emails, string>;
  userPublicIds: Record<keyof typeof emails, string>;
  teamIds: { teamA: string; teamB: string; teamT: string };
  tasks: {
    globalOpen: string;
    globalRich: string;
    globalAssigned: string;
    globalClaimable: string;
    teamA: string;
    teamB: string;
    individualB: string;
    teamT: string;
  };
}

interface TaskBody {
  id: string;
  referenceCode: string;
  title: string;
  description: string | null;
  remarks: string | null;
  status: string;
  scope: string;
  allowSelfClaim: boolean;
  completionNote: string | null;
  scheduledStartAt: string | null;
  reminder: unknown;
  distribution: { status: string } | null;
  team: { name: string } | null;
  owner: {
    id: string;
    name: string;
    employeeId: string | null;
    designation: string | null;
  };
  responsible: {
    id: string;
    employeeId: string | null;
    designation: string | null;
  } | null;
}

interface TaskListBody {
  data: TaskBody[];
  meta: { total: number };
}

interface HistoryBody {
  data: Record<string, unknown>[];
}

interface NotificationListBody {
  data: { targetId: string | null; targetType: string | null }[];
}

interface ErrorBody {
  code: string;
}

const bodyOf = <T>(response: { body: unknown }): T => response.body as T;

describe('Stage B1 Global Task read visibility', () => {
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let fixture: Fixture | undefined;
  const clients: Partial<Record<keyof typeof emails, SessionClient>> = {};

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
      (Object.keys(emails) as (keyof typeof emails)[]).map((key) =>
        seedAuth.api.signUpEmail({
          body: { email: emails[key], password, name: `B1G ${key}` },
        }),
      ),
    );

    const users = await prisma.user.findMany({
      where: { email: { in: Object.values(emails) } },
      select: { id: true, email: true, publicId: true },
    });
    const idFor = (email: string): string => {
      const user = users.find((candidate) => candidate.email === email);
      if (!user) throw new Error(`Missing seeded user ${email}`);
      return user.id;
    };
    const publicIdFor = (email: string): string => {
      const user = users.find((candidate) => candidate.email === email);
      if (!user) throw new Error(`Missing seeded user ${email}`);
      return user.publicId;
    };

    const userIds = {
      chief: idFor(emails.chief),
      adminA: idFor(emails.adminA),
      adminB: idFor(emails.adminB),
      adminC: idFor(emails.adminC),
      memberA: idFor(emails.memberA),
      memberB: idFor(emails.memberB),
      teamless: idFor(emails.teamless),
    };

    await prisma.$transaction([
      prisma.user.update({
        where: { id: userIds.chief },
        data: {
          role: UserRole.SUPER_ADMIN,
          status: UserStatus.ACTIVE,
          employeeId: 'EMP-CHIEF',
          designation: 'Chief Pharmacist',
        },
      }),
      prisma.user.update({
        where: { id: userIds.adminA },
        data: {
          role: UserRole.ADMIN,
          status: UserStatus.ACTIVE,
          employeeId: 'EMP-ADMIN-A',
          designation: 'Admin',
        },
      }),
      prisma.user.update({
        where: { id: userIds.adminB },
        data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.adminC },
        data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.memberA },
        data: {
          role: UserRole.MEMBER,
          status: UserStatus.ACTIVE,
          employeeId: 'EMP-MEMBER-A',
          designation: 'Pharmacist',
        },
      }),
      prisma.user.update({
        where: { id: userIds.memberB },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
      prisma.user.update({
        where: { id: userIds.teamless },
        data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
      }),
    ]);

    const [teamA, teamB, teamT] = await Promise.all([
      prisma.team.create({
        data: { name: `B1G Team A ${tag}`, adminId: userIds.adminA },
      }),
      prisma.team.create({
        data: { name: `B1G Team B ${tag}`, adminId: userIds.adminB },
      }),
      prisma.team.create({
        data: { name: `B1G Team T ${tag}`, adminId: userIds.adminA },
      }),
    ]);

    await prisma.teamMember.createMany({
      data: [
        { teamId: teamA.id, memberId: userIds.memberA },
        { teamId: teamB.id, memberId: userIds.memberB },
      ],
    });

    const future = new Date(Date.now() + 60 * 60 * 1000);

    const createTask = (input: {
      suffix: string;
      scope: TaskScope;
      status: TaskStatus;
      teamId?: string;
      createdById: string;
      title?: string;
      description?: string | null;
      remarks?: string | null;
      allowSelfClaim?: boolean;
      completionNote?: string | null;
      scheduledStartAt?: Date | null;
    }) =>
      prisma!.task.create({
        data: {
          referenceCode: `B1G-${tag}-${input.suffix}`,
          title: input.title ?? `B1G ${input.suffix} ${tag}`,
          description: input.description ?? null,
          remarks: input.remarks ?? null,
          priority: TaskPriority.HIGH,
          status: input.status,
          scope: input.scope,
          teamId: input.teamId ?? null,
          createdById: input.createdById,
          allowSelfClaim: input.allowSelfClaim ?? false,
          completionNote: input.completionNote ?? null,
          scheduledStartAt: input.scheduledStartAt ?? null,
        },
        select: { id: true, publicId: true },
      });

    const globalOpen = await createTask({
      suffix: 'OPEN',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      title: `B1G open Global ${tag}`,
      description: 'Global description for every active viewer.',
      remarks: 'Global remarks for every active viewer.',
      allowSelfClaim: true,
    });
    await prisma.taskDistribution.create({
      data: {
        taskId: globalOpen.id,
        scheduledAt: future,
        status: TaskDistributionStatus.PENDING,
      },
    });

    const globalRich = await createTask({
      suffix: 'RICH',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      title: `B1G rich Global ${tag}`,
      description: 'Rich Global description.',
      remarks: 'Rich Global remarks.',
      allowSelfClaim: false,
      completionNote: 'Secret completion note',
      scheduledStartAt: future,
    });
    await prisma.taskReminder.create({
      data: {
        taskId: globalRich.id,
        scheduledAt: future,
        status: TaskReminderStatus.PENDING,
      },
    });
    await prisma.taskStatusHistory.createMany({
      data: [
        {
          taskId: globalRich.id,
          fromStatus: null,
          toStatus: TaskStatus.PENDING,
          changedById: userIds.chief,
          notes: 'Task created.',
        },
        {
          taskId: globalRich.id,
          fromStatus: TaskStatus.PENDING,
          toStatus: TaskStatus.ASSIGNED,
          changedById: userIds.chief,
          notes: 'Task assigned.',
        },
      ],
    });

    const globalAssigned = await createTask({
      suffix: 'ASSIGNED',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.ASSIGNED,
      createdById: userIds.chief,
      title: `B1G assigned Global ${tag}`,
    });
    const globalClaimable = await createTask({
      suffix: 'CLAIM',
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      createdById: userIds.chief,
      title: `B1G claimable Global ${tag}`,
      allowSelfClaim: true,
    });
    const teamATask = await createTask({
      suffix: 'TEAMA',
      scope: TaskScope.TEAM,
      status: TaskStatus.ASSIGNED,
      teamId: teamA.id,
      createdById: userIds.adminA,
      title: `B1G Team A ${tag}`,
      completionNote: 'Team A completion note',
    });
    const teamBTask = await createTask({
      suffix: 'TEAMB',
      scope: TaskScope.TEAM,
      status: TaskStatus.ASSIGNED,
      teamId: teamB.id,
      createdById: userIds.adminB,
      title: `B1G Team B ${tag}`,
    });
    const individualBTask = await createTask({
      suffix: 'INDIVIDUALB',
      scope: TaskScope.INDIVIDUAL,
      status: TaskStatus.ASSIGNED,
      createdById: userIds.chief,
      title: `B1G Individual B ${tag}`,
    });
    const teamTTask = await createTask({
      suffix: 'TEAMT',
      scope: TaskScope.TEAM,
      status: TaskStatus.ASSIGNED,
      teamId: teamT.id,
      createdById: userIds.adminA,
      title: `B1G Team T ${tag}`,
      completionNote: 'Team T completion note',
    });

    await prisma.taskAssignment.createMany({
      data: [
        {
          taskId: globalAssigned.id,
          responsibleUserId: userIds.memberA,
          assignedById: userIds.chief,
        },
        {
          taskId: teamATask.id,
          responsibleUserId: userIds.memberA,
          assignedById: userIds.adminA,
        },
        {
          taskId: teamBTask.id,
          responsibleUserId: userIds.memberB,
          assignedById: userIds.adminB,
        },
        {
          taskId: individualBTask.id,
          responsibleUserId: userIds.adminB,
          assignedById: userIds.chief,
        },
        {
          taskId: teamTTask.id,
          responsibleUserId: userIds.memberA,
          assignedById: userIds.adminA,
        },
      ],
    });

    fixture = {
      userIds,
      userPublicIds: {
        chief: publicIdFor(emails.chief),
        adminA: publicIdFor(emails.adminA),
        adminB: publicIdFor(emails.adminB),
        adminC: publicIdFor(emails.adminC),
        memberA: publicIdFor(emails.memberA),
        memberB: publicIdFor(emails.memberB),
        teamless: publicIdFor(emails.teamless),
      },
      teamIds: { teamA: teamA.id, teamB: teamB.id, teamT: teamT.id },
      tasks: {
        globalOpen: globalOpen.publicId,
        globalRich: globalRich.publicId,
        globalAssigned: globalAssigned.publicId,
        globalClaimable: globalClaimable.publicId,
        teamA: teamATask.publicId,
        teamB: teamBTask.publicId,
        individualB: individualBTask.publicId,
        teamT: teamTTask.publicId,
      },
    };

    app = await createTestApplication();
    for (const key of Object.keys(emails) as (keyof typeof emails)[]) {
      clients[key] = await signInAs(app.getHttpServer(), {
        email: emails[key],
        password,
      });
    }
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    if (prisma && fixture) {
      const taskIds = Object.values(fixture.tasks);
      const dbTasks = await prisma.task.findMany({
        where: { publicId: { in: taskIds } },
        select: { id: true },
      });
      const internalTaskIds = dbTasks.map((task) => task.id);

      await prisma.notification.deleteMany({
        where: { targetPublicId: { in: taskIds } },
      });
      await prisma.activityLog.deleteMany({
        where: { entityType: 'TASK', entityId: { in: internalTaskIds } },
      });
      await prisma.task.deleteMany({ where: { id: { in: internalTaskIds } } });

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
  }, 120_000);

  describe('Global discovery', () => {
    it('lets a SUPER_ADMIN read an unassigned Global Task', async () => {
      await client('chief')
        .get(`/api/v1/tasks/${task('globalOpen')}`)
        .expect(200);
    });

    it('lets an unrelated ADMIN read an unassigned Global Task', async () => {
      await client('adminB')
        .get(`/api/v1/tasks/${task('globalOpen')}`)
        .expect(200)
        .expect((response) => {
          const body = bodyOf<TaskBody>(response);
          expect(body.scope).toBe('GLOBAL');
          expect(body.title).toContain(tag);
        });
    });

    it('lets a Team Member read an unassigned Global Task', async () => {
      await client('memberA')
        .get(`/api/v1/tasks/${task('globalOpen')}`)
        .expect(200);
    });

    it('lets a Teamless Member read an unassigned Global Task', async () => {
      await client('teamless')
        .get(`/api/v1/tasks/${task('globalOpen')}`)
        .expect(200);
    });

    it('keeps a foreign TEAM Task private', async () => {
      await client('memberA')
        .get(`/api/v1/tasks/${task('teamB')}`)
        .expect(404)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            TASK_ERROR_CODE.TASK_NOT_FOUND,
          );
        });
      await client('adminB')
        .get(`/api/v1/tasks/${task('teamA')}`)
        .expect(404);
    });

    it('keeps a foreign INDIVIDUAL Task private', async () => {
      await client('memberA')
        .get(`/api/v1/tasks/${task('individualB')}`)
        .expect(404);
    });
  });

  describe('organization-only Global redaction', () => {
    it('hides completion notes, reminder state and employee ids', async () => {
      await client('memberA')
        .get(`/api/v1/tasks/${task('globalRich')}`)
        .expect(200)
        .expect((response) => {
          const body = bodyOf<TaskBody>(response);
          expect(body.description).toBe('Rich Global description.');
          expect(body.remarks).toBe('Rich Global remarks.');
          expect(body.completionNote).toBeNull();
          expect(body.reminder).toBeNull();
          expect(body.scheduledStartAt).toEqual(expect.any(String));
          expect(body.owner.employeeId).toBeNull();
          expect(body.owner.designation).toBe('Chief Pharmacist');
          expect(body.owner.name).toEqual(expect.any(String));
          expect(body.id).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          );
          expect(body.owner.id).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          );
        });
    });

    it('keeps full detail for the Global Task owner', async () => {
      await client('chief')
        .get(`/api/v1/tasks/${task('globalRich')}`)
        .expect(200)
        .expect((response) => {
          const body = bodyOf<TaskBody>(response);
          expect(body.completionNote).toBe('Secret completion note');
          expect(body.reminder).not.toBeNull();
          expect(body.owner.employeeId).toBe('EMP-CHIEF');
        });
    });

    it('keeps full detail for the current responsible user', async () => {
      await client('memberA')
        .get(`/api/v1/tasks/${task('globalAssigned')}`)
        .expect(200)
        .expect((response) => {
          const body = bodyOf<TaskBody>(response);
          expect(body.owner.employeeId).toBe('EMP-CHIEF');
          expect(body.responsible?.employeeId).toBe('EMP-MEMBER-A');
          expect(body.responsible?.designation).toBe('Pharmacist');
        });
    });

    it('never redacts a TEAM Task for its ADMIN', async () => {
      await client('adminA')
        .get(`/api/v1/tasks/${task('teamA')}`)
        .expect(200)
        .expect((response) => {
          expect(bodyOf<TaskBody>(response).completionNote).toBe(
            'Team A completion note',
          );
        });
    });
  });

  describe('Global status history', () => {
    it('exposes approved transition fields for an organization-only viewer', async () => {
      await client('memberA')
        .get(`/api/v1/tasks/${task('globalRich')}/history`)
        .expect(200)
        .expect((response) => {
          const entries = bodyOf<HistoryBody>(response).data;
          expect(entries).toHaveLength(2);
          for (const entry of entries) {
            expect(entry.taskId).toBe(task('globalRich'));
            expect(
              entry.fromStatus === null || typeof entry.fromStatus === 'string',
            ).toBe(true);
            expect(typeof entry.toStatus).toBe('string');
            expect(entry.changedBy).toEqual({
              id: expect.any(String) as string,
              name: expect.any(String) as string,
            });
            expect(typeof entry.notes).toBe('string');
            expect(typeof entry.changedAt).toBe('string');
            expect(entry).not.toHaveProperty('employeeId');
            expect(entry).not.toHaveProperty('changedById');
          }
          expect(JSON.stringify(entries)).toContain('Task created.');
        });
    });

    it('keeps foreign Team history private', async () => {
      await client('memberA')
        .get(`/api/v1/tasks/${task('teamB')}/history`)
        .expect(404);
    });
  });

  describe('mutation authorization is unchanged', () => {
    it('returns 404 when an ADMIN who can now read a Global Task tries to edit it', async () => {
      await client('adminB')
        .patch(`/api/v1/tasks/${task('globalRich')}`)
        .send({ title: 'Hijacked' })
        .expect(404)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            TASK_ERROR_CODE.TASK_NOT_FOUND,
          );
        });
    });

    it('returns 404 when an ADMIN tries to assign a Global Task it can read', async () => {
      await client('adminB')
        .post(`/api/v1/tasks/${task('globalRich')}/assignments`)
        .send({ responsibleUserId: fixture!.userPublicIds.memberB })
        .expect(404);
    });

    it('returns 404 when an ADMIN tries to change self-claim on a Global Task', async () => {
      await client('adminB')
        .patch(`/api/v1/tasks/${task('globalRich')}/self-claim`)
        .send({ enabled: true })
        .expect(404);
    });

    it('keeps role isolation for MEMBER mutations', async () => {
      await client('memberA')
        .patch(`/api/v1/tasks/${task('globalRich')}`)
        .send({ title: 'Hijacked' })
        .expect(403);
      await client('memberA')
        .post(`/api/v1/tasks/${task('globalRich')}/claim`)
        .expect(409);
    });

    it('lets an ADMIN reach claim eligibility on a Global Task in B2', async () => {
      await client('adminB')
        .post(`/api/v1/tasks/${task('globalRich')}/claim`)
        .expect(409)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            TASK_ERROR_CODE.TASK_SELF_CLAIM_DISABLED,
          );
        });
    });
  });

  describe('list and Available views', () => {
    it('lists organization-wide Global Tasks for a Member', async () => {
      const response = await client('memberA')
        .get('/api/v1/tasks')
        .query({ scope: 'GLOBAL', q: `B1G-${tag}` })
        .expect(200);

      const body = bodyOf<TaskListBody>(response);
      const codes = body.data.map((row) => row.referenceCode);
      expect(codes).toEqual(
        expect.arrayContaining([
          `B1G-${tag}-OPEN`,
          `B1G-${tag}-RICH`,
          `B1G-${tag}-ASSIGNED`,
          `B1G-${tag}-CLAIM`,
        ]),
      );
      expect(body.meta.total).toBe(body.data.length);
      for (const row of body.data) {
        expect(row.scope).toBe('GLOBAL');
      }
    });

    it('does not apply redaction-suppression to the list payload', async () => {
      const response = await client('memberA')
        .get('/api/v1/tasks')
        .query({ scope: 'GLOBAL', q: `B1G-${tag}-RICH` })
        .expect(200);

      const body = bodyOf<TaskListBody>(response);
      expect(body.data).toHaveLength(1);
      expect(body.data[0]?.completionNote).toBeNull();
      expect(body.data[0]?.owner.employeeId).toBeNull();
      expect(body.data[0]?.description).toBe('Rich Global description.');
    });

    it('returns only claimable Global Tasks for the Available view', async () => {
      const response = await client('memberA')
        .get('/api/v1/tasks')
        .query({ scope: 'GLOBAL', claimable: 'true', q: `B1G-${tag}-CLAIM` })
        .expect(200);

      const body = bodyOf<TaskListBody>(response);
      expect(body.data).toHaveLength(1);
      expect(body.data[0]?.referenceCode).toBe(`B1G-${tag}-CLAIM`);
      expect(body.data[0]?.status).toBe('PENDING');
      expect(body.data[0]?.allowSelfClaim).toBe(true);
      expect(body.data[0]?.responsible).toBeNull();
      expect(body.meta.total).toBe(1);
    });

    it('keeps the default My Tasks list narrow', async () => {
      const response = await client('memberA')
        .get('/api/v1/tasks')
        .query({ q: `B1G-${tag}` })
        .expect(200);

      const codes = bodyOf<TaskListBody>(response).data.map(
        (row) => row.referenceCode,
      );
      expect(codes.sort()).toEqual(
        [`B1G-${tag}-ASSIGNED`, `B1G-${tag}-TEAMA`, `B1G-${tag}-TEAMT`].sort(),
      );
    });

    it('accepts the corrected responsible user filter', async () => {
      await client('adminA')
        .get('/api/v1/tasks')
        .query({
          responsibleUserId: fixture!.userPublicIds.memberA,
          q: `B1G-${tag}`,
        })
        .expect(200)
        .expect((response) => {
          const codes = bodyOf<TaskListBody>(response).data.map(
            (row) => row.referenceCode,
          );
          expect(codes.sort()).toEqual(
            [`B1G-${tag}-TEAMA`, `B1G-${tag}-TEAMT`].sort(),
          );
        });

      await client('adminA')
        .get('/api/v1/tasks')
        .query({
          scope: 'GLOBAL',
          responsibleUserId: fixture!.userPublicIds.memberA,
          q: `B1G-${tag}`,
        })
        .expect(200)
        .expect((response) => {
          const codes = bodyOf<TaskListBody>(response).data.map(
            (row) => row.referenceCode,
          );
          expect(codes).toEqual([`B1G-${tag}-ASSIGNED`]);
        });
    });

    it('rejects the old assignedMemberId field', async () => {
      await client('adminA')
        .get('/api/v1/tasks')
        .query({ assignedMemberId: fixture!.userPublicIds.memberA })
        .expect(400)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            APP_ERROR_CODE.VALIDATION_ERROR,
          );
        });
    });

    it('rejects a Team filter combined with a Global scope', async () => {
      await client('memberA')
        .get('/api/v1/tasks')
        .query({ scope: 'GLOBAL', teamId: fixture!.teamIds.teamA })
        .expect(400)
        .expect((response) => {
          expect(bodyOf<ErrorBody>(response).code).toBe(
            APP_ERROR_CODE.VALIDATION_ERROR,
          );
        });
    });

    it('keeps foreign Team and Individual Tasks out of the Global list', async () => {
      const response = await client('memberA')
        .get('/api/v1/tasks')
        .query({ scope: 'GLOBAL', q: `B1G-${tag}` })
        .expect(200);

      const codes = bodyOf<TaskListBody>(response).data.map(
        (row) => row.referenceCode,
      );
      expect(codes).not.toContain(`B1G-${tag}-TEAMB`);
      expect(codes).not.toContain(`B1G-${tag}-INDIVIDUALB`);
    });
  });

  describe('scheduled distribution does not gate discovery', () => {
    it('keeps a scheduled Global Task visible and claimable before distribution', async () => {
      const detail = await client('teamless')
        .get(`/api/v1/tasks/${task('globalOpen')}`)
        .expect(200);

      const detailBody = bodyOf<TaskBody>(detail);
      expect(detailBody.distribution?.status).toBe('PENDING');
      expect(detailBody.status).toBe('PENDING');
      expect(detailBody.allowSelfClaim).toBe(true);

      const available = await client('teamless')
        .get('/api/v1/tasks')
        .query({ scope: 'GLOBAL', claimable: 'true', q: `B1G-${tag}-OPEN` })
        .expect(200);

      const availableBody = bodyOf<TaskListBody>(available);
      expect(availableBody.data).toHaveLength(1);
      expect(availableBody.meta.total).toBe(1);
    });
  });

  describe('notification deep link', () => {
    it('resolves a Global distribution notification to a readable Task', async () => {
      await prisma!.notification.create({
        data: {
          receiverId: fixture!.userIds.teamless,
          actorId: null,
          type: 'TASK_GLOBAL_DISTRIBUTION',
          title: 'Global Task',
          body: `New Global Task ${tag}`,
          targetType: 'TASK',
          targetId: task('globalOpen'),
          targetPublicId: task('globalOpen'),
        },
      });

      const notifications = await client('teamless')
        .get('/api/v1/notifications')
        .query({ limit: 20 })
        .expect(200);

      const match = bodyOf<NotificationListBody>(notifications).data.find(
        (row) => row.targetId === task('globalOpen'),
      );
      expect(match).toBeDefined();
      expect(match?.targetType).toBe('TASK');

      await client('teamless')
        .get(`/api/v1/tasks/${match!.targetId}`)
        .expect(200);
    });
  });

  describe('newly appointed Team Admin', () => {
    it('keeps the same full-detail Team Task response after transfer', async () => {
      await client('adminC')
        .get(`/api/v1/tasks/${task('teamT')}`)
        .expect(404);

      const before = await client('adminA')
        .get(`/api/v1/tasks/${task('teamT')}`)
        .expect(200);

      await prisma!.team.update({
        where: { id: fixture!.teamIds.teamT },
        data: { adminId: fixture!.userIds.adminC },
      });

      const after = await client('adminC')
        .get(`/api/v1/tasks/${task('teamT')}`)
        .expect(200);

      const afterBody = bodyOf<TaskBody>(after);
      const beforeBody = bodyOf<TaskBody>(before);
      expect(afterBody.completionNote).toBe('Team T completion note');
      expect(afterBody.team?.name).toBe(beforeBody.team?.name);
      expect(Object.keys(afterBody).sort()).toEqual(
        Object.keys(beforeBody).sort(),
      );
    });
  });

  describe('exports stay narrow', () => {
    it('never widens an export GLOBAL query to organization visibility', async () => {
      const taskService = getApp().get(TaskService);
      const viewer: OperixViewer = {
        userId: fixture!.userIds.memberA,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
        scope: { type: 'MEMBER', teamId: fixture!.teamIds.teamA },
      };

      const exported = await taskService.getTasksForExport(
        viewer,
        { scope: TaskScope.GLOBAL, q: `B1G-${tag}` },
        new Date(),
        500,
      );

      const codes = exported.map((task) => task.referenceCode);
      expect(codes).not.toContain(`B1G-${tag}-OPEN`);
      expect(codes).not.toContain(`B1G-${tag}-RICH`);
      expect(codes).toContain(`B1G-${tag}-ASSIGNED`);
    });
  });

  describe('Global claim keeps exactly one winner', () => {
    it('lets one Member win and reports a conflict to the other', async () => {
      const responses = await Promise.all([
        client('memberA').post(
          `/api/v1/tasks/${task('globalClaimable')}/claim`,
        ),
        client('teamless').post(
          `/api/v1/tasks/${task('globalClaimable')}/claim`,
        ),
      ]);

      const statuses = responses.map((response) => response.status).sort();
      expect(statuses).toEqual([201, 409]);

      const dbTask = await prisma!.task.findUniqueOrThrow({
        where: { publicId: task('globalClaimable') },
        select: { id: true, status: true },
      });
      expect(dbTask.status).toBe(TaskStatus.ASSIGNED);

      const activeAssignments = await prisma!.taskAssignment.count({
        where: { taskId: dbTask.id, unassignedAt: null },
      });
      expect(activeAssignments).toBe(1);
    });
  });

  function getApp(): NestExpressApplication {
    if (!app) throw new Error('Test application was not initialized');
    return app;
  }

  function client(key: keyof typeof emails): SessionClient {
    const value = clients[key];
    if (!value) throw new Error(`Missing session client for ${key}`);
    return value;
  }

  function task(key: keyof Fixture['tasks']): string {
    if (!fixture) throw new Error('Fixture was not initialized');
    return fixture.tasks[key];
  }
});
