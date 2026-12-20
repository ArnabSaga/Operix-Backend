import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { parse } from 'dotenv';
import { DateTime } from 'luxon';
import request from 'supertest';
import {
  KpiTargetMetric,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import {
  signInAs,
  type SessionClient,
} from '../../../support/auth/session-client';
import { assertDisposableTestDatabase } from '../../../support/database/disposable-database-preflight';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

const kpi = '/api/v1/kpi';
const timezone = 'Asia/Dhaka';
const tag = randomUUID();
const password = 'operix-kpi-fixture-password';
const email = (role: string) => `kpi-${role}-${tag}@operix.test`;
const serverConfig = {
  NODE_ENV: 'test',
  PORT: '3000',
  FRONTEND_URL: 'http://localhost:3001',
  FRONTEND_APP_URL: 'http://localhost:3001',
  SWAGGER_ENABLED: 'false',
  SMTP_ENABLED: 'false',
  BETTER_AUTH_SECRET: 'operix-kpi-integration-test-secret',
  BETTER_AUTH_URL: 'http://localhost:3000',
  OPERIX_BUSINESS_TIMEZONE: timezone,
};

describe('KPI workspace HTTP and persistence', () => {
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let chief: SessionClient;
  let admin: SessionClient;
  let member: SessionClient;
  let teamA: string;
  let teamB: string;
  let taskA: string;
  let taskB: string;
  let cancelled: string;
  let period: string;
  let priorPeriod: string;
  let futurePeriod: string;
  /**
   * RELEASE-S1: everything this suite creates, so `afterAll` can remove it.
   *
   * The suite requires a freshly migrated, empty disposable database (the
   * `user.count() !== 0` guard below) but previously left its four users, two
   * Teams, Tasks and KPI rows behind. A following count-based suite such as
   * `dashboard-top-contributors.spec.ts`, which asserts absolute eligible-member
   * totals, then failed on a reused database.
   */
  const createdUserIds: string[] = [];
  const createdTeamIds: string[] = [];
  const originalEnvironment = { ...process.env };

  beforeAll(async () => {
    const configured = existsSync('.env')
      ? parse(readFileSync('.env')).DATABASE_URL
      : undefined;
    assertDisposableTestDatabase({
      ...process.env,
      DATABASE_URL: process.env.DATABASE_URL ?? configured,
    });
    const url = getTestDatabaseUrl();
    Object.assign(process.env, serverConfig, { DATABASE_URL: url });
    const database = new PrismaService(
      new ConfigService({ database: { url } }),
    );
    prisma = database;
    if ((await database.user.count()) !== 0) {
      throw new Error(
        'KPI HTTP verification requires a freshly migrated disposable database.',
      );
    }

    const seed = createOperixSeedAuth({
      prisma: database,
      baseUrl: serverConfig.BETTER_AUTH_URL,
      secret: serverConfig.BETTER_AUTH_SECRET,
    });
    const createUser = async (key: string, role: UserRole) => {
      await seed.api.signUpEmail({
        body: { email: email(key), password, name: key },
      });
      return database.user.update({
        where: { email: email(key) },
        data: { role, status: UserStatus.ACTIVE },
        select: { id: true },
      });
    };
    const chiefUser = await createUser('chief', UserRole.SUPER_ADMIN);
    const adminUser = await createUser('admin-a', UserRole.ADMIN);
    const outsideAdmin = await createUser('admin-b', UserRole.ADMIN);
    const memberUser = await createUser('member', UserRole.MEMBER);
    createdUserIds.push(
      chiefUser.id,
      adminUser.id,
      outsideAdmin.id,
      memberUser.id,
    );
    const a = await database.team.create({
      data: {
        name: 'KPI permitted fixture',
        adminId: adminUser.id,
        members: { create: [{ memberId: memberUser.id }] },
      },
    });
    const b = await database.team.create({
      data: { name: 'KPI outside fixture', adminId: outsideAdmin.id },
    });
    createdTeamIds.push(a.id, b.id);
    teamA = a.publicId;
    teamB = b.publicId;

    const now = DateTime.now().setZone(timezone);
    period = now.toFormat('yyyy-MM');
    priorPeriod = now.minus({ months: 1 }).toFormat('yyyy-MM');
    futurePeriod = now.plus({ months: 1 }).toFormat('yyyy-MM');
    const currentCompletion = now.startOf('month').toJSDate();
    const previousCompletion = now
      .startOf('month')
      .minus({ milliseconds: 1 })
      .toJSDate();
    const createTask = (
      referenceCode: string,
      teamId: string,
      status: TaskStatus,
      completedAt: Date | null,
      dueAt: Date | null,
    ) =>
      database.task.create({
        data: {
          referenceCode,
          title: referenceCode,
          scope: TaskScope.TEAM,
          teamId,
          createdById: chiefUser.id,
          status,
          completedAt,
          dueAt,
          cancelledAt: status === TaskStatus.CANCELLED ? now.toJSDate() : null,
        },
      });
    taskA = (
      await createTask(
        'KPI-FIX-A',
        a.id,
        TaskStatus.COMPLETED,
        currentCompletion,
        currentCompletion,
      )
    ).publicId;
    taskB = (
      await createTask(
        'KPI-FIX-B',
        b.id,
        TaskStatus.COMPLETED,
        previousCompletion,
        null,
      )
    ).publicId;
    cancelled = (
      await createTask('KPI-FIX-C', a.id, TaskStatus.CANCELLED, null, null)
    ).publicId;

    const { createTestApplication } =
      await import('../../../support/server/create-test-application');
    app = await createTestApplication();
    const server = app.getHttpServer() as Parameters<typeof request>[0];
    chief = await signInAs(server, { email: email('chief'), password });
    admin = await signInAs(server, { email: email('admin-a'), password });
    member = await signInAs(server, { email: email('member'), password });
  }, 60_000);

  afterAll(async () => {
    // RELEASE-S1: restore the empty-database precondition this suite demands.
    // Deleted in dependency order because every Task, KPI and Team relation is
    // `onDelete: Restrict`; only rows created by this suite are touched.
    if (prisma) {
      await prisma.kpiTarget.deleteMany({
        where: { editedById: { in: createdUserIds } },
      });
      await prisma.kpiObjective.deleteMany({
        where: { createdById: { in: createdUserIds } },
      });
      await prisma.task.deleteMany({
        where: { createdById: { in: createdUserIds } },
      });
      await prisma.teamMember.deleteMany({
        where: { teamId: { in: createdTeamIds } },
      });
      await prisma.team.deleteMany({ where: { id: { in: createdTeamIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await app?.close();
    await prisma?.$disconnect();
    for (const key of [...Object.keys(serverConfig), 'DATABASE_URL']) {
      if (originalEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnvironment[key];
    }
  });

  it('rejects unauthorized reads and writes, and a malformed period', async () => {
    const objective = {
      title: 'Protected objective',
      taskIds: [taskA],
      teamId: teamA,
    };
    const target = {
      period,
      teamId: teamA,
      metric: KpiTargetMetric.COMPLETED_TASKS,
      target: 1,
    };
    await admin.post(`${kpi}/objectives`).send(objective).expect(403);
    await admin.put(`${kpi}/targets`).send(target).expect(403);
    await member.get(`${kpi}/workspace`).expect(403);
    await member.post(`${kpi}/objectives`).send(objective).expect(403);
    await member.put(`${kpi}/targets`).send(target).expect(403);
    await chief.get(`${kpi}/workspace?period=2026-13`).expect(400);
    await admin.get(`${kpi}/workspace?teamId=${teamB}`).expect(404);
    await chief
      .post(`${kpi}/objectives`)
      .send({ ...objective, taskIds: [taskB] })
      .expect(404);
  });

  it('persists allowed writes and keeps scopes, measured zero and unavailable measurements distinct', async () => {
    await chief
      .post(`${kpi}/objectives`)
      .send({
        title: 'Allowed progress',
        taskIds: [taskA, cancelled],
        teamId: teamA,
      })
      .expect(201);
    await chief
      .post(`${kpi}/objectives`)
      .send({ title: 'Outside progress', taskIds: [taskB], teamId: teamB })
      .expect(201);
    const put = (
      teamId: string,
      metric: KpiTargetMetric,
      target: number,
      month = period,
    ) =>
      chief
        .put(`${kpi}/targets`)
        .send({ teamId, metric, target, period: month });
    await put(teamA, KpiTargetMetric.COMPLETED_TASKS, 2).expect(200);
    await put(teamA, KpiTargetMetric.ON_TIME_COMPLETION_RATE, 95).expect(200);
    await put(teamB, KpiTargetMetric.COMPLETED_TASKS, 1).expect(200);
    await put(teamB, KpiTargetMetric.ON_TIME_COMPLETION_RATE, 90).expect(200);
    await put(teamB, KpiTargetMetric.COMPLETED_TASKS, 1, futurePeriod).expect(
      200,
    );
    await put(teamA, KpiTargetMetric.COMPLETED_TASKS, 1, priorPeriod).expect(
      409,
    );

    const permitted = await admin
      .get(`${kpi}/workspace?period=${period}`)
      .expect(200);
    expect(permitted.body).toMatchObject({
      objectives: [
        { title: 'Allowed progress', eligible: 1, completed: 1, progress: 100 },
      ],
      targets: [
        {
          team: { id: teamA },
          actual: 1,
          variance: -1,
          attainment: 50,
          met: false,
        },
        { team: { id: teamA }, actual: 100, variance: 5, met: true },
      ],
    });
    expect(JSON.stringify(permitted.body)).not.toContain(teamB);

    const outside = await chief
      .get(`${kpi}/workspace?teamId=${teamB}&period=${period}`)
      .expect(200);
    expect(outside.body).toMatchObject({
      objectives: [{ title: 'Outside progress', progress: 100 }],
      targets: [
        { actual: 0, attainment: 0, met: false },
        { actual: null, attainment: null, met: null },
      ],
    });
    expect((outside.body as { monthly: unknown[] }).monthly).toContainEqual({
      period,
      configured: 2,
      measurable: 1,
      met: 0,
      percent: 0,
    });
    const future = await chief
      .get(`${kpi}/workspace?teamId=${teamB}&period=${futurePeriod}`)
      .expect(200);
    expect(future.body).toMatchObject({
      targets: [{ actual: null, variance: null }],
    });
    const organization = await chief
      .get(`${kpi}/workspace?period=${period}`)
      .expect(200);
    expect(organization.body).toMatchObject({ objectives: [], targets: [] });
  });
});
