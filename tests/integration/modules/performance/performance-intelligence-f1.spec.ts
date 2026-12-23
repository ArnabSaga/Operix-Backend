import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DateTime } from 'luxon';
import {
  KpiTargetCadence,
  KpiTargetMetric,
  ManagementReportStatus,
  TaskCompletionMode,
  TaskScope,
  TaskStatus,
  UserRole,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { TeamRiskService } from '../../../../src/modules/notification/team-risk.service';
import { PerformanceRecognitionService } from '../../../../src/modules/notification/performance-recognition.service';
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
jestApi.setTimeout(300_000);

const timezone = 'Asia/Dhaka';
const tag = randomUUID().slice(0, 12);
const password = 'integration-password';

interface Accounts {
  chief: SeededAccount;
  adminA: SeededAccount;
  adminB: SeededAccount;
  memberA1: SeededAccount;
  memberA2: SeededAccount;
  memberB1: SeededAccount;
}

interface TaskRef {
  id: string;
  referenceCode: string;
  title: string;
}

describe('PERFORMANCE-INTELLIGENCE-F1 KPI, reports, team risk, recognition and period goals', () => {
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let accounts: Accounts | undefined;
  let clients: Record<keyof Accounts, SessionClient> | undefined;
  let teamA: { id: string; publicId: string };
  let teamB: { id: string; publicId: string };
  let riskService: TeamRiskService | undefined;
  let recognitionService: PerformanceRecognitionService | undefined;

  const periodNow = DateTime.now().setZone(timezone);
  const currentMonth = periodNow.toFormat('yyyy-MM');
  const currentWeek = periodNow.toFormat("kkkk-'W'WW");
  const previousMonth = periodNow.minus({ months: 1 }).toFormat('yyyy-MM');
  const futureMonth = periodNow.plus({ months: 1 }).toFormat('yyyy-MM');
  const previousWeek = periodNow.minus({ weeks: 1 }).toFormat("kkkk-'W'WW");
  const nextWeek = periodNow.plus({ weeks: 1 }).toFormat("kkkk-'W'WW");

  function requirePrisma(): PrismaService {
    if (!prisma) throw new Error('Prisma not initialized');
    return prisma;
  }
  function requireClients(): Record<keyof Accounts, SessionClient> {
    if (!clients) throw new Error('Clients not initialized');
    return clients;
  }
  function requireAccounts(): Accounts {
    if (!accounts) throw new Error('Accounts not initialized');
    return accounts;
  }

  async function createTaskRow(input: {
    suffix: string;
    teamId: string;
    creatorId: string;
    status: TaskStatus;
    dueAt?: Date | null;
    completedAt?: Date | null;
    assigneeId?: string | null;
    completionMode?: TaskCompletionMode;
  }): Promise<TaskRef> {
    const db = requirePrisma();
    const referenceCode = `PI-${tag}-${input.suffix}`;
    const title = `PI fixture ${input.suffix}`;
    const task = await db.task.create({
      data: {
        referenceCode,
        title,
        scope: TaskScope.TEAM,
        teamId: input.teamId,
        createdById: input.creatorId,
        status: input.status,
        completionMode: input.completionMode ?? TaskCompletionMode.DIRECT,
        dueAt: input.dueAt ?? null,
        completedAt: input.completedAt ?? null,
        ...(input.assigneeId
          ? {
              assignments: {
                create: {
                  responsibleUserId: input.assigneeId,
                  assignedById: input.creatorId,
                },
              },
            }
          : {}),
      },
      select: { id: true, publicId: true },
    });
    return { id: task.publicId, referenceCode, title };
  }

  function notificationsFor(
    receiverId: string,
    type: string,
  ): Promise<
    {
      id: string;
      type: string;
      title: string;
      body: string;
      targetType: string | null;
      targetId: string | null;
      resolvedAt: Date | null;
      resolution: string | null;
      dedupeKey: string | null;
    }[]
  > {
    return requirePrisma().notification.findMany({
      where: { receiverId, type },
      select: {
        id: true,
        type: true,
        title: true,
        body: true,
        targetType: true,
        targetId: true,
        resolvedAt: true,
        resolution: true,
        dedupeKey: true,
      },
    });
  }

  function currentReportCounts(): Promise<
    Record<ManagementReportStatus, number>
  > {
    const now = new Date();
    const start = DateTime.fromJSDate(now, { zone: 'utc' })
      .setZone(timezone)
      .startOf('month')
      .toUTC()
      .toJSDate();
    const end = DateTime.fromJSDate(now, { zone: 'utc' })
      .setZone(timezone)
      .startOf('month')
      .plus({ months: 1 })
      .toUTC()
      .toJSDate();
    return requirePrisma()
      .managementReport.groupBy({
        by: ['status'],
        where: { createdAt: { gte: start, lt: end } },
        _count: { status: true },
      })
      .then((rows) => {
        const counts = Object.fromEntries(
          Object.values(ManagementReportStatus).map((status) => [status, 0]),
        ) as Record<ManagementReportStatus, number>;
        for (const row of rows) counts[row.status] = row._count.status;
        return counts;
      });
  }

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
    accounts = (await seedWorkflowAccounts(
      prisma,
      seedAuth,
      tag,
      {
        chief: { role: UserRole.SUPER_ADMIN },
        adminA: { role: UserRole.ADMIN },
        adminB: { role: UserRole.ADMIN },
        memberA1: { role: UserRole.MEMBER },
        memberA2: { role: UserRole.MEMBER },
        memberB1: { role: UserRole.MEMBER },
      },
      password,
    )) as unknown as Accounts;

    const teamARow = await prisma.team.create({
      data: {
        name: `PI Team A -${tag}`,
        adminId: accounts.adminA.id,
        members: {
          create: [
            { memberId: accounts.memberA1.id },
            { memberId: accounts.memberA2.id },
          ],
        },
      },
      select: { id: true, publicId: true },
    });
    const teamBRow = await prisma.team.create({
      data: {
        name: `PI Team B -${tag}`,
        adminId: accounts.adminB.id,
        members: { create: { memberId: accounts.memberB1.id } },
      },
      select: { id: true, publicId: true },
    });
    teamA = teamARow;
    teamB = teamBRow;

    app = await createTestApplication();
    const httpServer = app.getHttpServer();
    clients = {
      chief: await signInAs(httpServer, {
        email: accounts.chief.email,
        password,
      }),
      adminA: await signInAs(httpServer, {
        email: accounts.adminA.email,
        password,
      }),
      adminB: await signInAs(httpServer, {
        email: accounts.adminB.email,
        password,
      }),
      memberA1: await signInAs(httpServer, {
        email: accounts.memberA1.email,
        password,
      }),
      memberA2: await signInAs(httpServer, {
        email: accounts.memberA2.email,
        password,
      }),
      memberB1: await signInAs(httpServer, {
        email: accounts.memberB1.email,
        password,
      }),
    };
    riskService = app.get(TeamRiskService);
    recognitionService = app.get(PerformanceRecognitionService);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    if (prisma) {
      await cleanupWorkflowFixtures(prisma, tag);
      await prisma.onModuleDestroy();
    }
  }, 180_000);

  it('supports objective description/editing, monthly and weekly targets, and truthful unavailable metrics', async () => {
    const db = requirePrisma();
    const c = requireClients();
    const a = requireAccounts();
    const completedAt = new Date();
    const onTimeDueAt = new Date(completedAt.getTime() + 3_600_000);
    const taskCompleted = await createTaskRow({
      suffix: 'obj-completed',
      teamId: teamA.id,
      creatorId: a.adminA.id,
      status: TaskStatus.COMPLETED,
      completedAt,
      dueAt: onTimeDueAt,
      assigneeId: a.memberA1.id,
    });
    const taskActive = await createTaskRow({
      suffix: 'obj-active',
      teamId: teamA.id,
      creatorId: a.adminA.id,
      status: TaskStatus.IN_PROGRESS,
      dueAt: new Date(futureDate()),
      assigneeId: a.memberA1.id,
    });
    const taskCancelled = await createTaskRow({
      suffix: 'obj-cancelled',
      teamId: teamA.id,
      creatorId: a.adminA.id,
      status: TaskStatus.CANCELLED,
      dueAt: new Date(futureDate()),
    });

    const created = await c.chief
      .post('/api/v1/kpi/objectives')
      .send({
        title: 'Launch readiness objective',
        description: 'Objective description for launch',
        teamId: teamA.publicId,
        taskIds: [taskCompleted.id, taskActive.id, taskCancelled.id],
      })
      .expect(201);
    const objectiveId = (created.body as { id: string }).id;

    const workspace = await c.adminA
      .get(
        `/api/v1/kpi/workspace?teamId=${teamA.publicId}&period=${currentMonth}`,
      )
      .expect(200);
    expect(workspace.body).toMatchObject({
      period: currentMonth,
      currentPeriod: currentMonth,
      currentWeek,
      objectives: [
        expect.objectContaining({
          id: objectiveId,
          title: 'Launch readiness objective',
          description: 'Objective description for launch',
          eligible: 2,
          completed: 1,
          progress: 50,
          linkedTasks: expect.arrayContaining([
            expect.objectContaining({
              id: taskCompleted.id,
              title: taskCompleted.title,
              referenceCode: taskCompleted.referenceCode,
              status: TaskStatus.COMPLETED,
            }),
          ]) as unknown,
        }),
      ],
    });

    await c.adminB
      .get(`/api/v1/kpi/workspace?teamId=${teamA.publicId}`)
      .expect(404);
    await c.memberA1.get('/api/v1/kpi/workspace').expect(403);
    await c.adminA
      .patch(`/api/v1/kpi/objectives/${objectiveId}`)
      .send({ title: 'Admin edit denied' })
      .expect(403);

    await c.chief
      .patch(`/api/v1/kpi/objectives/${objectiveId}`)
      .send({
        title: 'Updated objective title',
        description: '',
        taskIds: [taskActive.id],
      })
      .expect(200);
    const updatedWorkspace = await c.chief
      .get(
        `/api/v1/kpi/workspace?teamId=${teamA.publicId}&period=${currentMonth}`,
      )
      .expect(200);
    expect(updatedWorkspace.body).toMatchObject({
      objectives: [
        expect.objectContaining({
          id: objectiveId,
          title: 'Updated objective title',
          description: null,
          eligible: 1,
          completed: 0,
          progress: 0,
          linkedTasks: [
            expect.objectContaining({
              id: taskActive.id,
              status: TaskStatus.IN_PROGRESS,
            }),
          ],
        }),
      ],
    });
    const updateActivity = await db.activityLog.findFirst({
      where: { action: 'KPI_OBJECTIVE_UPDATED', actorId: a.chief.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(updateActivity).not.toBeNull();

    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamA.publicId,
        period: currentMonth,
        cadence: KpiTargetCadence.MONTHLY,
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 1,
      })
      .expect(200);
    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamA.publicId,
        period: currentMonth,
        cadence: KpiTargetCadence.MONTHLY,
        metric: KpiTargetMetric.ON_TIME_COMPLETION_RATE,
        target: 100,
      })
      .expect(200);
    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamB.publicId,
        period: currentMonth,
        cadence: KpiTargetCadence.MONTHLY,
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 2,
      })
      .expect(200);
    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamB.publicId,
        period: currentMonth,
        cadence: KpiTargetCadence.MONTHLY,
        metric: KpiTargetMetric.ON_TIME_COMPLETION_RATE,
        target: 90,
      })
      .expect(200);
    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamA.publicId,
        period: currentWeek,
        cadence: KpiTargetCadence.WEEKLY,
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 1,
      })
      .expect(200);
    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamA.publicId,
        period: previousMonth,
        cadence: KpiTargetCadence.MONTHLY,
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 1,
      })
      .expect(409);
    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamA.publicId,
        period: previousWeek,
        cadence: KpiTargetCadence.WEEKLY,
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 1,
      })
      .expect(409);
    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamA.publicId,
        period: currentMonth,
        cadence: KpiTargetCadence.WEEKLY,
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 1,
      })
      .expect(400);

    const teamAWorkspace = await c.chief
      .get(
        `/api/v1/kpi/workspace?teamId=${teamA.publicId}&period=${currentMonth}`,
      )
      .expect(200);
    expect(teamAWorkspace.body).toMatchObject({
      targets: expect.arrayContaining([
        expect.objectContaining({
          metric: KpiTargetMetric.COMPLETED_TASKS,
          target: 1,
          actual: 1,
          variance: 0,
          attainment: 100,
          met: true,
          goalAchieved: true,
          unavailableReason: null,
        }) as unknown,
        expect.objectContaining({
          metric: KpiTargetMetric.ON_TIME_COMPLETION_RATE,
          actual: 100,
          met: true,
          goalAchieved: true,
        }) as unknown,
      ]) as unknown,
    });

    const teamBWorkspace = await c.chief
      .get(
        `/api/v1/kpi/workspace?teamId=${teamB.publicId}&period=${currentMonth}`,
      )
      .expect(200);
    expect(teamBWorkspace.body).toMatchObject({
      targets: expect.arrayContaining([
        expect.objectContaining({
          metric: KpiTargetMetric.COMPLETED_TASKS,
          actual: 0,
          variance: -2,
          attainment: 0,
          met: false,
          goalAchieved: false,
        }) as unknown,
        expect.objectContaining({
          metric: KpiTargetMetric.ON_TIME_COMPLETION_RATE,
          actual: null,
          variance: null,
          attainment: null,
          met: null,
          unavailableReason: 'NO_COMPLETED_WITH_DEADLINE',
        }) as unknown,
      ]) as unknown,
    });

    const futureWorkspace = await c.chief
      .get(
        `/api/v1/kpi/workspace?teamId=${teamA.publicId}&period=${futureMonth}`,
      )
      .expect(200);
    expect(futureWorkspace.body).toMatchObject({ targets: [] });
    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamA.publicId,
        period: futureMonth,
        cadence: KpiTargetCadence.MONTHLY,
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 1,
      })
      .expect(200);
    const futureWithTarget = await c.chief
      .get(
        `/api/v1/kpi/workspace?teamId=${teamA.publicId}&period=${futureMonth}`,
      )
      .expect(200);
    expect(futureWithTarget.body).toMatchObject({
      targets: [
        expect.objectContaining({
          actual: null,
          variance: null,
          attainment: null,
          met: null,
          unavailableReason: 'FUTURE_PERIOD',
        }),
      ],
    });

    // Weekly + monthly period tracker history and goal state.
    const weekly = await c.adminA
      .get(
        `/api/v1/kpi/periods?teamId=${teamA.publicId}&cadence=WEEKLY&period=${currentWeek}`,
      )
      .expect(200);
    expect(weekly.body).toMatchObject({
      cadence: 'WEEKLY',
      period: currentWeek,
      timezone,
      targets: [
        expect.objectContaining({
          metric: KpiTargetMetric.COMPLETED_TASKS,
          target: 1,
          actual: 1,
          goalAchieved: true,
          remaining: 0,
        }),
      ],
      history: expect.arrayContaining([
        expect.objectContaining({
          period: currentWeek,
          configured: 1,
          measurable: 1,
          met: 1,
          goalAchieved: true,
        }),
      ]) as unknown,
    });
    expect((weekly.body as { history: unknown[] }).history).toHaveLength(6);

    const nextWeekPeriods = await c.adminA
      .get(
        `/api/v1/kpi/periods?teamId=${teamA.publicId}&cadence=WEEKLY&period=${currentWeek}`,
      )
      .expect(200);
    expect(JSON.stringify(nextWeekPeriods.body)).toContain(currentWeek);

    const monthlyPeriods = await c.adminA
      .get(
        `/api/v1/kpi/periods?teamId=${teamA.publicId}&cadence=MONTHLY&period=${currentMonth}`,
      )
      .expect(200);
    expect(monthlyPeriods.body).toMatchObject({
      cadence: 'MONTHLY',
      period: currentMonth,
      targets: expect.arrayContaining([
        expect.objectContaining({
          metric: KpiTargetMetric.COMPLETED_TASKS,
          goalAchieved: true,
        }) as unknown,
      ]) as unknown,
    });

    // Next week is an empty future period; the historical week remains intact.
    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamA.publicId,
        period: nextWeek,
        cadence: KpiTargetCadence.WEEKLY,
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 2,
      })
      .expect(200);
    const nextWeekData = await c.adminA
      .get(
        `/api/v1/kpi/periods?teamId=${teamA.publicId}&cadence=WEEKLY&period=${nextWeek}`,
      )
      .expect(200);
    expect(nextWeekData.body).toMatchObject({
      period: nextWeek,
      targets: [
        expect.objectContaining({
          actual: null,
          unavailableReason: 'FUTURE_PERIOD',
          goalAchieved: false,
        }),
      ],
      history: expect.arrayContaining([
        expect.objectContaining({
          period: currentWeek,
          goalAchieved: true,
        }),
      ]) as unknown,
    });

    await c.adminB
      .get(`/api/v1/kpi/periods?teamId=${teamA.publicId}&cadence=WEEKLY`)
      .expect(404);
    await c.memberA1.get('/api/v1/kpi/periods?cadence=WEEKLY').expect(403);
  }, 120_000);

  it('reconciles management report breakdown counts with persisted reports, transitions and current-month window', async () => {
    const db = requirePrisma();
    const c = requireClients();
    const a = requireAccounts();

    const before = await currentReportCounts();
    const initialOverview = await c.chief
      .get('/api/v1/dashboard/overview')
      .expect(200);
    const initialBreakdown = (
      initialOverview.body as {
        managementReportBreakdown: {
          period: string;
          timezone: string;
          total: number;
          counts: Record<string, number>;
        };
      }
    ).managementReportBreakdown;
    expect(initialBreakdown.period).toBe(currentMonth);
    expect(initialBreakdown.timezone).toBe(timezone);
    expect(initialBreakdown.counts).toEqual(before);
    expect(initialBreakdown.total).toBe(
      Object.values(before).reduce((sum, value) => sum + value, 0),
    );

    const reportStart = DateTime.now().setZone(timezone).startOf('month');
    const reportEnd = reportStart.endOf('month');
    const created = await c.adminA
      .post('/api/v1/reports')
      .send({
        teamId: teamA.publicId,
        title: `PI report -${tag}`,
        periodStart: reportStart.toUTC().toISO(),
        periodEnd: reportEnd.toUTC().toISO(),
        operationalSummary: 'Operational summary for integration test',
      })
      .expect(201);
    const reportId = (created.body as { id: string }).id;

    const afterDraft = await currentReportCounts();
    expect(afterDraft.DRAFT).toBe(before.DRAFT + 1);
    const draftOverview = await c.chief
      .get('/api/v1/dashboard/overview')
      .expect(200);
    expect(
      (
        draftOverview.body as {
          managementReportBreakdown: {
            total: number;
            counts: Record<string, number>;
          };
        }
      ).managementReportBreakdown,
    ).toMatchObject({
      counts: afterDraft,
      total: Object.values(afterDraft).reduce((sum, value) => sum + value, 0),
    });

    await c.adminA.post(`/api/v1/reports/${reportId}/submit`).expect(201);
    const afterSubmit = await currentReportCounts();
    expect(afterSubmit.SUBMITTED).toBe(before.SUBMITTED + 1);

    await c.chief
      .post(`/api/v1/reports/${reportId}/review`)
      .send({ action: 'REQUEST_REVISION', feedback: 'Add detail' })
      .expect(201);
    const afterRevision = await currentReportCounts();
    expect(afterRevision.REVISION_REQUIRED).toBe(before.REVISION_REQUIRED + 1);

    await c.adminA.post(`/api/v1/reports/${reportId}/submit`).expect(201);
    await c.chief
      .post(`/api/v1/reports/${reportId}/review`)
      .send({ action: 'APPROVE' })
      .expect(201);
    const afterApprove = await currentReportCounts();
    expect(afterApprove.APPROVED).toBe(before.APPROVED + 1);

    const approvedOverview = await c.chief
      .get('/api/v1/dashboard/overview')
      .expect(200);
    expect(
      (
        approvedOverview.body as {
          managementReportBreakdown: {
            counts: Record<string, number>;
            total: number;
          };
        }
      ).managementReportBreakdown,
    ).toMatchObject({
      counts: afterApprove,
      total: Object.values(afterApprove).reduce((sum, value) => sum + value, 0),
    });

    // An older report outside the current business month never inflates the breakdown.
    await db.managementReport.create({
      data: {
        adminId: a.adminA.id,
        teamId: teamA.id,
        title: `PI historical report -${tag}`,
        periodStart: reportStart.minus({ months: 2 }).toUTC().toJSDate(),
        periodEnd: reportStart.minus({ months: 1 }).toUTC().toJSDate(),
        status: ManagementReportStatus.APPROVED,
        createdAt: reportStart
          .minus({ months: 1 })
          .plus({ days: 2 })
          .toUTC()
          .toJSDate(),
        approvedAt: reportStart
          .minus({ months: 1 })
          .plus({ days: 3 })
          .toUTC()
          .toJSDate(),
      },
    });
    const historicalOverview = await c.chief
      .get('/api/v1/dashboard/overview')
      .expect(200);
    expect(
      (
        historicalOverview.body as {
          managementReportBreakdown: { counts: Record<string, number> };
        }
      ).managementReportBreakdown.counts,
    ).toEqual(afterApprove);
  }, 120_000);

  it('creates canonical team risk episodes, deduplicated notifications, admin login alert and resolves them', async () => {
    const db = requirePrisma();
    const c = requireClients();
    const a = requireAccounts();
    if (!riskService) throw new Error('TeamRiskService unavailable');

    const overdueTask = await createTaskRow({
      suffix: 'overdue-risk',
      teamId: teamA.id,
      creatorId: a.adminA.id,
      status: TaskStatus.IN_PROGRESS,
      dueAt: new Date(Date.now() - 3_600_000),
      assigneeId: a.memberA1.id,
    });
    const overdueTaskInternal = await db.task.findUniqueOrThrow({
      where: { publicId: overdueTask.id },
      select: { id: true },
    });
    await createTaskRow({
      suffix: 'active-risk',
      teamId: teamA.id,
      creatorId: a.adminA.id,
      status: TaskStatus.IN_PROGRESS,
      dueAt: new Date(futureDate()),
      assigneeId: a.memberA2.id,
    });

    // One HTTP scheduler invocation validates the automation endpoint contract.
    const cron = await c.chief
      .get('/api/v1/internal/cron/task-automation')
      .set(
        'Authorization',
        `Bearer ${process.env.CRON_SECRET ?? 'test-cron-secret-that-is-long-enough-for-r1'}`,
      )
      .expect(200);
    // The automation cron endpoint is anonymous; chief cookie is harmless.
    const cronBody = cron.body as {
      risk?: { activeTeams?: number };
      goals?: { evaluated?: number };
    };
    expect(typeof cronBody.risk?.activeTeams).toBe('number');
    expect(typeof cronBody.goals?.evaluated).toBe('number');
    // Some test harnesses do not send the anonymous route guard metadata; if
    // the route was reached above, the reconciliation below confirms state.
    await riskService.reconcile();

    const activeEpisodes = await db.teamRiskEpisode.findMany({
      where: { teamId: teamA.id, active: true },
    });
    expect(activeEpisodes).toHaveLength(1);
    const episode = activeEpisodes[0]!;

    const adminRisk = await notificationsFor(a.adminA.id, 'TEAM_AT_RISK');
    expect(
      adminRisk.filter(
        (notification) =>
          notification.targetId === teamA.id &&
          notification.resolvedAt === null,
      ),
    ).toHaveLength(1);
    const activeAdminRisk = adminRisk.find(
      (notification) =>
        notification.targetId === teamA.id && notification.resolvedAt === null,
    )!;
    expect(activeAdminRisk.title).toContain('Team at risk');
    expect(activeAdminRisk.body).toContain(`PI Team A -${tag}`);
    expect(activeAdminRisk.body).toContain('1 overdue');
    expect(activeAdminRisk.targetType).toBe('TEAM_RISK');

    const memberOverdueA1 = (
      await notificationsFor(a.memberA1.id, 'TASK_OVERDUE')
    ).filter(
      (notification) => notification.targetId === overdueTaskInternal.id,
    );
    expect(memberOverdueA1).toHaveLength(1);
    expect(memberOverdueA1[0]!.title).toBe('Task overdue');
    expect(memberOverdueA1[0]!.body).toContain(overdueTask.referenceCode);
    expect(memberOverdueA1[0]!.body).toContain(overdueTask.title);
    expect(memberOverdueA1[0]!.targetType).toBe('TASK');
    expect(
      (await notificationsFor(a.memberA2.id, 'TASK_OVERDUE')).some(
        (notification) => notification.targetId === overdueTaskInternal.id,
      ),
    ).toBe(false);
    expect(
      (await notificationsFor(a.adminB.id, 'TEAM_AT_RISK')).some(
        (notification) => notification.targetId === teamA.id,
      ),
    ).toBe(false);

    // Repeated scheduler processing creates no duplicate notification or episode.
    await riskService.reconcile();
    await riskService.reconcile();
    expect(
      await db.teamRiskEpisode.count({
        where: { teamId: teamA.id, active: true },
      }),
    ).toBe(1);
    expect(
      (await notificationsFor(a.adminA.id, 'TEAM_AT_RISK')).filter(
        (notification) =>
          notification.targetId === teamA.id &&
          notification.resolvedAt === null,
      ),
    ).toHaveLength(1);

    // Concurrent reconciliation is idempotent.
    await Promise.all([riskService.reconcile(), riskService.reconcile()]);
    expect(
      await db.teamRiskEpisode.count({
        where: { teamId: teamA.id, active: true },
      }),
    ).toBe(1);
    expect(
      await db.notification.count({
        where: {
          receiverId: a.adminA.id,
          type: 'TEAM_AT_RISK',
          targetId: teamA.id,
        },
      }),
    ).toBe(1);

    const teamActiveCount = await db.task.count({
      where: {
        teamId: teamA.id,
        status: { notIn: [TaskStatus.COMPLETED, TaskStatus.CANCELLED] },
      },
    });
    const loginAlert = await c.adminA
      .get('/api/v1/dashboard/at-risk-teams')
      .expect(200);
    expect(loginAlert.body).toMatchObject({
      teams: expect.arrayContaining([
        expect.objectContaining({
          id: teamA.publicId,
          name: `PI Team A -${tag}`,
          overdueTasks: 1,
          activeTasks: teamActiveCount,
          overduePercent: Number(((1 / teamActiveCount) * 100).toFixed(2)),
          atRisk: true,
          episodeId: episode.publicId,
        }) as unknown,
      ]) as unknown,
    });
    await c.memberA1.get('/api/v1/dashboard/at-risk-teams').expect(403);
    const otherAdminRisk = await c.adminB
      .get('/api/v1/dashboard/at-risk-teams')
      .expect(200);
    expect(
      (otherAdminRisk.body as { teams: { id: string }[] }).teams.some(
        (team) => team.id === teamA.publicId,
      ),
    ).toBe(false);

    // Deadline extension resolves the episode, notifications and login alert.
    await db.task.update({
      where: { id: overdueTaskInternal.id },
      data: { dueAt: new Date(Date.now() + 86_400_000) },
    });
    await riskService.reconcile();
    const resolvedEpisode = await db.teamRiskEpisode.findUniqueOrThrow({
      where: { id: episode.id },
    });
    expect(resolvedEpisode.active).toBe(false);
    expect(resolvedEpisode.resolvedAt).not.toBeNull();
    expect(
      (await notificationsFor(a.adminA.id, 'TEAM_AT_RISK')).find(
        (notification) => notification.id === activeAdminRisk.id,
      )?.resolvedAt,
    ).not.toBeNull();
    expect(
      (await notificationsFor(a.memberA1.id, 'TASK_OVERDUE')).find(
        (notification) => notification.id === memberOverdueA1[0]!.id,
      )?.resolvedAt,
    ).not.toBeNull();
    const afterResolveAlert = await c.adminA
      .get('/api/v1/dashboard/at-risk-teams')
      .expect(200);
    expect(
      (afterResolveAlert.body as { teams: { id: string }[] }).teams.some(
        (team) => team.id === teamA.publicId,
      ),
    ).toBe(false);

    // Re-entering risk creates a new episode and a new notification.
    await db.task.update({
      where: { id: overdueTaskInternal.id },
      data: {
        status: TaskStatus.IN_PROGRESS,
        dueAt: new Date(Date.now() - 3_600_000),
        completedAt: null,
      },
    });
    await riskService.reconcile();
    const newEpisode = await db.teamRiskEpisode.findFirstOrThrow({
      where: { teamId: teamA.id, active: true },
    });
    expect(newEpisode.publicId).not.toBe(episode.publicId);
    expect(
      await db.notification.count({
        where: {
          receiverId: a.adminA.id,
          type: 'TEAM_AT_RISK',
          targetId: teamA.id,
        },
      }),
    ).toBe(2);

    // Completing the only overdue Task resolves risk again.
    await db.task.update({
      where: { id: overdueTaskInternal.id },
      data: { status: TaskStatus.COMPLETED, completedAt: new Date() },
    });
    await riskService.reconcile();
    expect(
      await db.teamRiskEpisode.count({
        where: { teamId: teamA.id, active: true },
      }),
    ).toBe(0);
    expect(
      await db.notification.count({
        where: {
          receiverId: a.memberA1.id,
          type: 'TASK_OVERDUE',
          targetId: overdueTaskInternal.id,
          resolvedAt: null,
        },
      }),
    ).toBe(0);
  }, 180_000);

  it('records completion recognition, review semantics and goal achievements once per legitimate event', async () => {
    const db = requirePrisma();
    const c = requireClients();
    const a = requireAccounts();
    if (!recognitionService) throw new Error('Recognition service unavailable');

    // Direct completion path with an objective linked to a fresh Task.
    const createDirect = await c.adminA
      .post('/api/v1/tasks')
      .send({
        title: `PI direct completion -${tag}`,
        description: 'Direct completion fixture',
        priority: 'MEDIUM',
        dueAt: new Date(futureDate()),
        scope: TaskScope.TEAM,
        teamId: teamA.publicId,
        responsibleUserId: a.memberA1.publicId,
        completionMode: TaskCompletionMode.DIRECT,
      })
      .expect(201);
    const directTask = createDirect.body as {
      id: string;
      referenceCode: string;
      title: string;
    };
    const objectiveCreate = await c.chief
      .post('/api/v1/kpi/objectives')
      .send({
        title: `PI direct objective -${tag}`,
        teamId: teamA.publicId,
        taskIds: [directTask.id],
      })
      .expect(201);
    await c.memberA1.post(`/api/v1/tasks/${directTask.id}/start`).expect(201);
    await c.memberA1
      .post(`/api/v1/tasks/${directTask.id}/complete`)
      .send({ completionNote: 'Finished direct work' })
      .expect(201);

    const memberCompleted = await notificationsFor(
      a.memberA1.id,
      'TASK_COMPLETED',
    );
    const directTaskRow = await db.task.findUniqueOrThrow({
      where: { publicId: directTask.id },
      select: { id: true, title: true, referenceCode: true },
    });
    const directNotifications = memberCompleted.filter(
      (notification) => notification.targetId === directTaskRow.id,
    );
    expect(directNotifications).toHaveLength(1);
    expect(directNotifications[0]!.body).toContain(directTaskRow.referenceCode);
    expect(directNotifications[0]!.body).toContain(directTaskRow.title);
    expect(directNotifications[0]!.targetType).toBe('TASK');

    const adminCompleted = (
      await notificationsFor(a.adminA.id, 'TEAM_TASK_COMPLETED')
    ).filter((notification) => notification.targetId === directTaskRow.id);
    expect(adminCompleted).toHaveLength(1);
    expect(adminCompleted[0]!.body).toContain(directTaskRow.title);
    expect(
      (await notificationsFor(a.adminB.id, 'TEAM_TASK_COMPLETED')).some(
        (notification) => notification.targetId === directTaskRow.id,
      ),
    ).toBe(false);

    const objectiveWorkspace = await c.chief
      .get(
        `/api/v1/kpi/workspace?teamId=${teamA.publicId}&period=${currentMonth}`,
      )
      .expect(200);
    expect(objectiveWorkspace.body).toMatchObject({
      objectives: expect.arrayContaining([
        expect.objectContaining({
          id: (objectiveCreate.body as { id: string }).id,
          eligible: 1,
          completed: 1,
          progress: 100,
        }) as unknown,
      ]) as unknown,
    });

    // Duplicate completion attempt is rejected and creates no duplicate notification.
    await c.memberA1
      .post(`/api/v1/tasks/${directTask.id}/complete`)
      .send({})
      .expect(409);
    expect(
      (await notificationsFor(a.memberA1.id, 'TASK_COMPLETED')).filter(
        (notification) => notification.targetId === directTaskRow.id,
      ),
    ).toHaveLength(1);

    // Review-required task: submission/revision are not completion; approval is.
    const createReview = await c.adminA
      .post('/api/v1/tasks')
      .send({
        title: `PI review completion -${tag}`,
        description: 'Review completion fixture',
        priority: 'MEDIUM',
        dueAt: new Date(futureDate()),
        scope: TaskScope.TEAM,
        teamId: teamA.publicId,
        responsibleUserId: a.memberA1.publicId,
        completionMode: TaskCompletionMode.REVIEW_REQUIRED,
      })
      .expect(201);
    const reviewTask = createReview.body as {
      id: string;
      title: string;
      referenceCode: string;
    };
    const reviewTaskInternal = await db.task.findUniqueOrThrow({
      where: { publicId: reviewTask.id },
      select: { id: true },
    });
    await c.memberA1.post(`/api/v1/tasks/${reviewTask.id}/start`).expect(201);
    const submission1 = await c.memberA1
      .post(`/api/v1/tasks/${reviewTask.id}/submissions`)
      .send({ submissionText: 'Initial review work' })
      .expect(201);
    const submission1Id = (submission1.body as { id: string }).id;

    // Submission alone never produces approval/completion recognition.
    expect(
      await db.notification.count({
        where: {
          receiverId: a.memberA1.id,
          type: { in: ['TASK_APPROVED', 'TASK_COMPLETED'] },
          targetId: reviewTaskInternal.id,
        },
      }),
    ).toBe(0);

    await c.adminA
      .post(`/api/v1/submissions/${submission1Id}/reviews`)
      .send({ action: 'REQUEST_REVISION', feedback: 'Please refine' })
      .expect(201);
    expect(
      await db.notification.count({
        where: {
          receiverId: a.memberA1.id,
          type: { in: ['TASK_APPROVED', 'TASK_COMPLETED'] },
          targetId: reviewTaskInternal.id,
        },
      }),
    ).toBe(0);

    const submission2 = await c.memberA1
      .post(`/api/v1/tasks/${reviewTask.id}/submissions`)
      .send({ submissionText: 'Refined review work' })
      .expect(201);
    const submission2Id = (submission2.body as { id: string }).id;
    await c.adminA
      .post(`/api/v1/submissions/${submission2Id}/reviews`)
      .send({ action: 'APPROVE' })
      .expect(201);

    const reviewTaskRow = await db.task.findUniqueOrThrow({
      where: { publicId: reviewTask.id },
      select: { id: true, status: true, title: true, referenceCode: true },
    });
    expect(reviewTaskRow.status).toBe(TaskStatus.COMPLETED);
    const approvalNotifications = (
      await notificationsFor(a.memberA1.id, 'TASK_APPROVED')
    ).filter((notification) => notification.targetId === reviewTaskRow.id);
    expect(approvalNotifications).toHaveLength(1);
    expect(approvalNotifications[0]!.targetType).toBe('TASK');
    expect(approvalNotifications[0]!.body).toContain(
      reviewTaskRow.referenceCode,
    );
    expect(approvalNotifications[0]!.body).toContain(reviewTaskRow.title);
    expect(
      (await notificationsFor(a.memberA1.id, 'TASK_COMPLETED')).filter(
        (notification) => notification.targetId === reviewTaskRow.id,
      ),
    ).toHaveLength(0);
    expect(
      (await notificationsFor(a.adminA.id, 'TEAM_TASK_COMPLETED')).filter(
        (notification) => notification.targetId === reviewTaskRow.id,
      ),
    ).toHaveLength(0);

    // Goal achievement for Team B: one notification per recipient/target/period.
    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamB.publicId,
        period: currentWeek,
        cadence: KpiTargetCadence.WEEKLY,
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 1,
      })
      .expect(200);
    await c.chief
      .put('/api/v1/kpi/targets')
      .send({
        teamId: teamB.publicId,
        period: currentMonth,
        cadence: KpiTargetCadence.MONTHLY,
        metric: KpiTargetMetric.COMPLETED_TASKS,
        target: 1,
      })
      .expect(200);
    const createTeamBDirect = await c.adminB
      .post('/api/v1/tasks')
      .send({
        title: `PI team B direct -${tag}`,
        description: 'Team B direct fixture',
        priority: 'MEDIUM',
        dueAt: new Date(futureDate()),
        scope: TaskScope.TEAM,
        teamId: teamB.publicId,
        responsibleUserId: a.memberB1.publicId,
        completionMode: TaskCompletionMode.DIRECT,
      })
      .expect(201);
    const teamBDirectTask = createTeamBDirect.body as { id: string };
    await c.memberB1
      .post(`/api/v1/tasks/${teamBDirectTask.id}/start`)
      .expect(201);
    await c.memberB1
      .post(`/api/v1/tasks/${teamBDirectTask.id}/complete`)
      .send({})
      .expect(201);

    const goalNotificationsForAdminB = await notificationsFor(
      a.adminB.id,
      'GOAL_ACHIEVED',
    );
    const goalNotificationsForMemberB = await notificationsFor(
      a.memberB1.id,
      'GOAL_ACHIEVED',
    );
    expect(
      goalNotificationsForAdminB.filter((notification) =>
        notification.body.includes(`PI Team B -${tag}`),
      ).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      goalNotificationsForMemberB.filter((notification) =>
        notification.body.includes(`PI Team B -${tag}`),
      ).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      (await notificationsFor(a.adminA.id, 'GOAL_ACHIEVED')).some(
        (notification) => notification.body.includes(`PI Team B -${tag}`),
      ),
    ).toBe(false);

    const beforeReconcileAdminB = goalNotificationsForAdminB.length;
    await recognitionService.reconcileGoals();
    await recognitionService.reconcileGoals();
    expect((await notificationsFor(a.adminB.id, 'GOAL_ACHIEVED')).length).toBe(
      beforeReconcileAdminB,
    );

    const teamBHistory = await c.chief
      .get(
        `/api/v1/kpi/periods?teamId=${teamB.publicId}&cadence=MONTHLY&period=${currentMonth}`,
      )
      .expect(200);
    expect(teamBHistory.body).toMatchObject({
      targets: expect.arrayContaining([
        expect.objectContaining({
          metric: KpiTargetMetric.COMPLETED_TASKS,
          goalAchieved: true,
        }) as unknown,
      ]) as unknown,
      history: expect.arrayContaining([
        expect.objectContaining({
          period: currentMonth,
          goalAchieved: true,
        }) as unknown,
      ]) as unknown,
    });
    expect(
      (
        teamBHistory.body as {
          targets: { goalAchieved: boolean }[];
        }
      ).targets.some((target) => target.goalAchieved),
    ).toBe(true);
  }, 180_000);
});
