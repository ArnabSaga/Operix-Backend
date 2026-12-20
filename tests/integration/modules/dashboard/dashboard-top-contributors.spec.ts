import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

import {
  TaskCompletionMode,
  TaskPriority,
  TaskReviewAction,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { OperixAuthService } from '../../../../src/modules/auth/auth.service';
import type { DashboardTopContributorEntry } from '../../../../src/modules/dashboard/dashboard.interface';
import type { DashboardTopContributorsResponse } from '../../../../src/modules/dashboard/dashboard.interface';
import { startOfZonedTrendWindow } from '../../../../src/modules/dashboard/dashboard.calculator';
import { DashboardService } from '../../../../src/modules/dashboard/dashboard.service';
import { APP_ERROR_CODE } from '../../../../src/shared/errors/app-error-code.constant';
import { expectNoPrivateIdentifiers } from '../../../support/assertions/public-identity.assertion';
import {
  signInAs,
  type SessionClient,
} from '../../../support/auth/session-client';
import {
  assertDisposableTestDatabase,
  type DisposableDatabaseIdentity,
} from '../../../support/database/disposable-database-preflight';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { createTestApplication } from '../../../support/server/create-test-application';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
jestApi.setTimeout(300_000);

const password = 'integration-password';
const runId = randomUUID();
const tag = runId.slice(0, 8).toUpperCase();
const businessTimezone = 'Asia/Dhaka';
const TOP_CONTRIBUTORS_PATH = '/api/v1/dashboard/top-contributors';
const DAY_MS = 86_400_000;

/* ==========================================================================
   Environment
   ========================================================================== */

function readDotEnvDatabaseUrl(): string | undefined {
  const path = resolve(process.cwd(), '.env');
  if (!existsSync(path)) return undefined;

  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = /^\s*DATABASE_URL\s*=\s*(.*)$/.exec(line);
    if (match?.[1]) {
      return match[1].trim().replace(/^["']/, '').replace(/["']$/, '');
    }
  }

  return undefined;
}

/* ==========================================================================
   Domain helpers
   ========================================================================== */

type AssignmentPlan =
  | { kind: 'active'; memberId: string }
  | { kind: 'historical'; memberId: string; unassignedAt: Date }
  | {
      kind: 'reassigned';
      fromMemberId: string;
      unassignedAt: Date;
      toMemberId: string;
    }
  | { kind: 'none' };

interface CreateTaskInput {
  suffix: string;
  createdById: string;
  teamId: string | null;
  assignment: AssignmentPlan;
  status?: TaskStatus;
  scope?: TaskScope;
  completedAt?: Date | null;
  dueAt?: Date | null;
  completionMode?: TaskCompletionMode;
}

interface CreatedTask {
  id: string;
  publicId: string;
}

interface Harness {
  prisma: PrismaService;
  app: NestExpressApplication;
  service: DashboardService;
  authService: OperixAuthService;
  clients: {
    chief: SessionClient;
    adminA: SessionClient;
    adminB: SessionClient;
    self: SessionClient;
    statusProbe: SessionClient;
  };
  ids: {
    chief: string;
    adminA: string;
    adminB: string;
    adminC1: string;
    adminC2: string;
    adminD: string;
    adminE: string;
    adminF: string;
    self: string;
    peer: string;
    outside: string;
    globalWorker: string;
    zulu: string;
    windowMember: string;
    onTimeMember: string;
    integTarget: string;
    integFormer: string;
    revisionsOwner: string;
    revisionsRival: string;
    f1: string;
    f2: string;
    f3: string;
    statusProbe: string;
    bulk: string[];
  };
  teamIds: {
    teamA: string;
    teamB: string;
    teamC1: string;
    teamC2: string;
    teamD: string;
    teamE: string;
    teamF: string;
  };
  referenceWindow: { start: Date; endExclusive: Date };
}

let harness: Harness | undefined;
let cleanupPrisma: PrismaService | undefined;

const createdUserIds: string[] = [];
const createdTeamIds: string[] = [];

function requireHarness(): Harness {
  if (!harness) throw new Error('Top contributors harness was not initialized');
  return harness;
}

function entryAt(
  response: DashboardTopContributorsResponse,
  index: number,
): DashboardTopContributorEntry {
  const entry = response.entries[index];
  if (!entry) {
    throw new Error(`Expected a ranked entry at index ${index}`);
  }
  return entry;
}

function createTask(prisma: PrismaService, input: CreateTaskInput) {
  const assignments = (() => {
    const plan = input.assignment;
    if (plan.kind === 'none') return undefined;

    if (plan.kind === 'active') {
      return {
        create: [
          {
            responsibleUserId: plan.memberId,
            assignedById: input.createdById,
          },
        ],
      };
    }

    if (plan.kind === 'historical') {
      return {
        create: [
          {
            responsibleUserId: plan.memberId,
            assignedById: input.createdById,
            unassignedAt: plan.unassignedAt,
          },
        ],
      };
    }

    return {
      create: [
        {
          responsibleUserId: plan.fromMemberId,
          assignedById: input.createdById,
          unassignedAt: plan.unassignedAt,
        },
        {
          responsibleUserId: plan.toMemberId,
          assignedById: input.createdById,
        },
      ],
    };
  })();

  return prisma.task.create({
    data: {
      referenceCode: `B2TC-${tag}-${input.suffix}-${randomUUID().slice(0, 8)}`,
      title: `B2 top contributors ${input.suffix}`,
      priority: TaskPriority.MEDIUM,
      status: input.status ?? TaskStatus.COMPLETED,
      scope: input.scope ?? TaskScope.TEAM,
      teamId: input.teamId,
      createdById: input.createdById,
      completedAt: input.completedAt ?? null,
      dueAt: input.dueAt ?? null,
      completionMode: input.completionMode ?? TaskCompletionMode.DIRECT,
      ...(assignments ? { assignments } : {}),
    },
    select: { id: true, publicId: true },
  });
}

interface CreateReviewInput {
  taskId: string;
  submittedById: string;
  reviewerId: string;
  action: TaskReviewAction;
  reviewedAt: Date;
  version: number;
}

async function createReview(
  prisma: PrismaService,
  input: CreateReviewInput,
): Promise<void> {
  const submission = await prisma.taskSubmission.create({
    data: {
      taskId: input.taskId,
      submittedById: input.submittedById,
      version: input.version,
      submittedAt: input.reviewedAt,
    },
    select: { id: true },
  });

  await prisma.taskReview.create({
    data: {
      submissionId: submission.id,
      reviewerId: input.reviewerId,
      action: input.action,
      reviewedAt: input.reviewedAt,
    },
  });
}

async function completedTask(
  prisma: PrismaService,
  input: Omit<CreateTaskInput, 'status'> & { completedAt: Date },
): Promise<CreatedTask> {
  return createTask(prisma, { ...input, status: TaskStatus.COMPLETED });
}

/* ==========================================================================
   Response helpers
   ========================================================================== */

const bodyOf = (response: {
  body: unknown;
}): DashboardTopContributorsResponse =>
  response.body as DashboardTopContributorsResponse;

function namesOf(response: DashboardTopContributorsResponse): string[] {
  return response.entries.map((entry) => entry.name);
}

/* ==========================================================================
   Suite
   ========================================================================== */

describe('Dashboard top contributors (UI-D05-C3-B2)', () => {
  let databaseIdentity: DisposableDatabaseIdentity | undefined;

  beforeAll(async () => {
    /*
      Disposable-database preflight runs before any environment override, so the
      comparison against the developer DATABASE_URL is meaningful. It fails
      closed when TEST_DATABASE_URL is absent, when it equals DATABASE_URL, or
      when the operator has not acknowledged the target database name.
    */
    databaseIdentity = assertDisposableTestDatabase({
      ...process.env,
      DATABASE_URL: process.env.DATABASE_URL ?? readDotEnvDatabaseUrl(),
    });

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
    process.env.OPERIX_BUSINESS_TIMEZONE = businessTimezone;

    const prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );
    cleanupPrisma = prisma;

    /*
      A clean disposable database is a precondition for absolute ranking
      assertions. If it already contains MEMBER accounts, the expected counts
      below would be meaningless, so refuse rather than report a false negative.
    */
    const preexistingMembers = await prisma.user.count({
      where: { role: UserRole.MEMBER },
    });
    if (preexistingMembers !== 0) {
      throw new Error(
        `Disposable database is not clean: ${preexistingMembers} MEMBER account(s) already exist. Rankings cannot be asserted absolutely.`,
      );
    }

    const seedAuth = createOperixSeedAuth({
      prisma,
      baseUrl: process.env.BETTER_AUTH_URL,
      secret: process.env.BETTER_AUTH_SECRET,
    });

    const createSeededSessionUser = async (input: {
      key: string;
      name: string;
      role: UserRole;
    }): Promise<string> => {
      const email = `b2-top-contributors-${input.key}-${runId}@operix.test`;
      await seedAuth.api.signUpEmail({
        body: { email, password, name: input.name },
      });
      const user = await prisma.user.findUniqueOrThrow({
        where: { email },
        select: { id: true },
      });
      await prisma.user.update({
        where: { id: user.id },
        data: { role: input.role, status: UserStatus.ACTIVE },
      });
      createdUserIds.push(user.id);
      return user.id;
    };

    const createDirectUser = async (input: {
      key: string;
      name: string;
      role?: UserRole;
      status?: UserStatus;
    }): Promise<string> => {
      const id = `b2tc-${input.key}-${runId}`;
      await prisma.user.create({
        data: {
          id,
          name: input.name,
          email: `${id}@operix.test`,
          role: input.role ?? UserRole.MEMBER,
          status: input.status ?? UserStatus.ACTIVE,
        },
      });
      createdUserIds.push(id);
      return id;
    };

    const createTeam = async (input: {
      name: string;
      adminId: string;
      memberIds: string[];
    }): Promise<string> => {
      const team = await prisma.team.create({
        data: {
          name: `${input.name} ${tag}`,
          adminId: input.adminId,
          members: {
            create: input.memberIds.map((memberId) => ({ memberId })),
          },
        },
        select: { id: true },
      });
      createdTeamIds.push(team.id);
      return team.id;
    };

    /* ---- viewers --------------------------------------------------------- */

    const chief = await createSeededSessionUser({
      key: 'chief',
      name: `B2 Chief ${tag}`,
      role: UserRole.SUPER_ADMIN,
    });
    const adminA = await createSeededSessionUser({
      key: 'admin-a',
      name: `B2 Admin A ${tag}`,
      role: UserRole.ADMIN,
    });
    const adminB = await createSeededSessionUser({
      key: 'admin-b',
      name: `B2 Admin B ${tag}`,
      role: UserRole.ADMIN,
    });
    const self = await createSeededSessionUser({
      key: 'self',
      name: `Self Member ${tag}`,
      role: UserRole.MEMBER,
    });
    const statusProbe = await createSeededSessionUser({
      key: 'status-probe',
      name: `Status Probe ${tag}`,
      role: UserRole.MEMBER,
    });

    const adminC1 = await createDirectUser({
      key: 'admin-c1',
      name: `B2 Admin C1 ${tag}`,
      role: UserRole.ADMIN,
    });
    const adminC2 = await createDirectUser({
      key: 'admin-c2',
      name: `B2 Admin C2 ${tag}`,
      role: UserRole.ADMIN,
    });
    const adminD = await createDirectUser({
      key: 'admin-d',
      name: `B2 Admin D ${tag}`,
      role: UserRole.ADMIN,
    });
    const adminE = await createDirectUser({
      key: 'admin-e',
      name: `B2 Admin E ${tag}`,
      role: UserRole.ADMIN,
    });
    const adminF = await createDirectUser({
      key: 'admin-f',
      name: `B2 Admin F ${tag}`,
      role: UserRole.ADMIN,
    });

    /* ---- main population (team A / team B) ------------------------------- */

    const peer = await createDirectUser({
      key: 'peer',
      name: `Peer Member ${tag}`,
      status: UserStatus.INACTIVE,
    });
    const outside = await createDirectUser({
      key: 'outside',
      name: `Outside Star ${tag}`,
    });
    const globalWorker = await createDirectUser({
      key: 'global-worker',
      name: `Global Worker ${tag}`,
    });
    const zulu = await createDirectUser({
      key: 'zulu',
      // Deliberately last alphabetically among the team A population.
      name: `Zulu Top Performer ${tag}`,
    });

    const bulkNames = Array.from({ length: 21 }, (_, index) => {
      const ordinal = String(index + 1).padStart(2, '0');
      return `Bulk ${ordinal} ${tag}`;
    });
    const bulkIds = await Promise.all(
      bulkNames.map((name, index) =>
        createDirectUser({ key: `bulk-${index + 1}`, name }),
      ),
    );

    /* ---- scenario members ------------------------------------------------ */

    const windowMember = await createDirectUser({
      key: 'window-member',
      name: `Window Edge ${tag}`,
    });
    const onTimeMember = await createDirectUser({
      key: 'ontime-member',
      name: `Punctuality ${tag}`,
    });
    const integTarget = await createDirectUser({
      key: 'integ-target',
      name: `Integrity Target ${tag}`,
    });
    const integFormer = await createDirectUser({
      key: 'integ-former',
      name: `Integrity Former ${tag}`,
    });
    const revisionsOwner = await createDirectUser({
      key: 'revisions-owner',
      name: `Revisions Owner ${tag}`,
    });
    const revisionsRival = await createDirectUser({
      key: 'revisions-rival',
      name: `Revisions Rival ${tag}`,
    });
    const f1 = await createDirectUser({
      key: 'edge-alpha',
      name: `Edge Alpha ${tag}`,
    });
    const f2 = await createDirectUser({
      key: 'edge-beta',
      name: `Edge Beta ${tag}`,
    });
    const f3 = await createDirectUser({
      key: 'edge-gamma',
      name: `Edge Gamma ${tag}`,
    });

    /* ---- teams ----------------------------------------------------------- */

    const teamA = await createTeam({
      name: 'B2 Team A',
      adminId: adminA,
      memberIds: [zulu, self, peer, globalWorker, statusProbe, ...bulkIds],
    });
    const teamB = await createTeam({
      name: 'B2 Team B',
      adminId: adminB,
      memberIds: [outside],
    });
    const teamC1 = await createTeam({
      name: 'B2 Team C1',
      adminId: adminC1,
      memberIds: [windowMember],
    });
    const teamC2 = await createTeam({
      name: 'B2 Team C2',
      adminId: adminC2,
      memberIds: [onTimeMember],
    });
    const teamD = await createTeam({
      name: 'B2 Team D',
      adminId: adminD,
      memberIds: [integTarget, integFormer],
    });
    const teamE = await createTeam({
      name: 'B2 Team E',
      adminId: adminE,
      memberIds: [revisionsOwner, revisionsRival],
    });
    const teamF = await createTeam({
      name: 'B2 Team F',
      adminId: adminF,
      memberIds: [f1, f2, f3],
    });

    /* ---- main population completions ------------------------------------- */

    const insideWindow = new Date(Date.now() - 2 * DAY_MS);

    const bulkTask = (memberId: string, index: number) =>
      completedTask(prisma, {
        suffix: `bulk-${index + 1}`,
        createdById: adminA,
        teamId: teamA,
        assignment: { kind: 'active', memberId },
        completedAt: insideWindow,
      });

    await Promise.all(
      bulkIds.map((memberId, index) => bulkTask(memberId, index)),
    );

    const tasksFor = async (
      count: number,
      input: {
        prefix: string;
        createdById: string;
        teamId: string | null;
        memberId: string;
        scope?: TaskScope;
      },
    ) => {
      for (let index = 0; index < count; index += 1) {
        await completedTask(prisma, {
          suffix: `${input.prefix}-${index + 1}`,
          createdById: input.createdById,
          teamId: input.teamId,
          scope: input.scope,
          assignment: { kind: 'active', memberId: input.memberId },
          completedAt: insideWindow,
        });
      }
    };

    await tasksFor(9, {
      prefix: 'zulu',
      createdById: adminA,
      teamId: teamA,
      memberId: zulu,
    });
    await tasksFor(5, {
      prefix: 'self',
      createdById: adminA,
      teamId: teamA,
      memberId: self,
    });
    await tasksFor(4, {
      prefix: 'peer',
      createdById: adminA,
      teamId: teamA,
      memberId: peer,
    });
    await tasksFor(2, {
      prefix: 'global',
      createdById: chief,
      teamId: null,
      memberId: globalWorker,
      scope: TaskScope.GLOBAL,
    });
    await tasksFor(20, {
      prefix: 'outside',
      createdById: adminB,
      teamId: teamB,
      memberId: outside,
    });

    /* ---- app + sessions -------------------------------------------------- */

    const app = await createTestApplication();
    const service = app.get(DashboardService);
    const authService = app.get(OperixAuthService);
    const server = app.getHttpServer();

    const emailFor = async (userId: string): Promise<string> => {
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { email: true },
      });
      return user.email;
    };

    const clients = {
      chief: await signInAs(server, {
        email: await emailFor(chief),
        password,
      }),
      adminA: await signInAs(server, {
        email: await emailFor(adminA),
        password,
      }),
      adminB: await signInAs(server, {
        email: await emailFor(adminB),
        password,
      }),
      self: await signInAs(server, { email: await emailFor(self), password }),
      statusProbe: await signInAs(server, {
        email: await emailFor(statusProbe),
        password,
      }),
    };

    /* ---- reference window (for boundary fixtures) ------------------------ */

    const probeViewer = await authService.getViewer(adminC1);
    const probe = await service.getTopContributors(probeViewer);

    harness = {
      prisma,
      app,
      service,
      authService,
      clients,
      ids: {
        chief,
        adminA,
        adminB,
        adminC1,
        adminC2,
        adminD,
        adminE,
        adminF,
        self,
        peer,
        outside,
        globalWorker,
        zulu,
        windowMember,
        onTimeMember,
        integTarget,
        integFormer,
        revisionsOwner,
        revisionsRival,
        f1,
        f2,
        f3,
        statusProbe,
        bulk: bulkIds,
      },
      teamIds: { teamA, teamB, teamC1, teamC2, teamD, teamE, teamF },
      referenceWindow: {
        start: probe.window.start,
        endExclusive: probe.window.endExclusive,
      },
    };
  });

  afterAll(async () => {
    const current = harness;
    const prisma = current?.prisma ?? cleanupPrisma;

    if (prisma) {
      await cleanupRun(prisma);
    }

    if (current) {
      await current.app.close();
      await current.prisma.onModuleDestroy();
    }

    harness = undefined;
    cleanupPrisma = undefined;
  });

  /* ======================================================================
     Preflight
     ====================================================================== */

  it('resolved an explicitly acknowledged disposable database', () => {
    const identity = databaseIdentity;
    expect(identity).toBeDefined();
    expect(identity?.database.length).toBeGreaterThan(0);
    expect(identity?.fingerprint).toMatch(/^[0-9a-f]{12}$/);
  });

  /* ======================================================================
     SUPER_ADMIN organization ranking
     ====================================================================== */

  it('ranks the complete organization population and limits to three places', async () => {
    const { clients } = requireHarness();
    const response = await clients.chief.get(TOP_CONTRIBUTORS_PATH).expect(200);
    const body = bodyOf(response);

    expect(body.scope).toBe('ORGANIZATION');
    expect(body.role).toBe(UserRole.SUPER_ADMIN);
    expect(body.self).toBeNull();
    expect(body.policy).toEqual({
      key: 'COMPLETED_TASKS',
      version: 1,
      minimumCompletedTasks: 1,
    });
    expect(body.window.key).toBe('LAST_30_DAYS');
    expect(body.window.days).toBe(30);

    // 25 team A members + 1 team B member, all with qualifying work.
    expect(body.eligibleMemberCount).toBe(26);
    expect(body.entries).toHaveLength(3);
    expect(namesOf(body)).toEqual([
      `Outside Star ${tag}`,
      `Zulu Top Performer ${tag}`,
      `Self Member ${tag}`,
    ]);
    expect(body.entries.map((entry) => entry.rank)).toEqual([1, 2, 3]);
    expect(body.entries.map((entry) => entry.completedTasks)).toEqual([
      20, 9, 5,
    ]);

    // The fourth-highest contributor never leaks into the ranked places.
    expect(namesOf(body)).not.toContain(`Peer Member ${tag}`);
  });

  it('counts the full eligible population before applying the three-place limit', async () => {
    const { clients, prisma } = requireHarness();
    const body = bodyOf(
      await clients.chief.get(TOP_CONTRIBUTORS_PATH).expect(200),
    );

    const completedInWindow = await prisma.task.count({
      where: {
        status: TaskStatus.COMPLETED,
        completedAt: {
          gte: body.window.start,
          lt: body.window.endExclusive,
        },
        assignments: { some: { unassignedAt: null } },
      },
    });

    // Sanity check that the fixture really contains more than 20 completions
    // inside the window, so the population is not a first-page slice.
    expect(completedInWindow).toBeGreaterThan(20);
    expect(body.eligibleMemberCount).toBeGreaterThan(20);
  });

  it('returns the same deterministic order on repeated requests', async () => {
    const { clients } = requireHarness();
    const first = bodyOf(
      await clients.chief.get(TOP_CONTRIBUTORS_PATH).expect(200),
    );
    const second = bodyOf(
      await clients.chief.get(TOP_CONTRIBUTORS_PATH).expect(200),
    );

    expect(second.entries).toEqual(first.entries);
    expect(second.eligibleMemberCount).toBe(first.eligibleMemberCount);
  });

  it('uses one captured timestamp for context.asOf and the exclusive window end', async () => {
    const { clients, service, authService, ids, referenceWindow } =
      requireHarness();

    // Date semantics are asserted on the service result, because HTTP
    // serializes Date fields to ISO strings.
    const serviceBody = await service.getTopContributors(
      await authService.getViewer(ids.chief),
    );

    expect(serviceBody.window.endExclusive.getTime()).toBe(
      serviceBody.context.asOf.getTime(),
    );
    expect(serviceBody.window.start.toISOString()).toBe(
      startOfZonedTrendWindow(
        serviceBody.window.days,
        serviceBody.context.asOf,
        businessTimezone,
      ).toISOString(),
    );

    // The HTTP payload carries the same instants as ISO strings.
    const body = bodyOf(
      await clients.chief.get(TOP_CONTRIBUTORS_PATH).expect(200),
    );
    expect(new Date(body.window.endExclusive).getTime()).toBe(
      new Date(body.context.asOf).getTime(),
    );
    expect(new Date(body.window.start).getTime()).toBe(
      serviceBody.window.start.getTime(),
    );
    // The Dhaka 30-day window starts at a local midnight, not UTC midnight.
    expect(serviceBody.window.start.getTime()).toBe(
      referenceWindow.start.getTime(),
    );
  });

  /* ======================================================================
     ADMIN isolation
     ====================================================================== */

  it('restricts an admin to their own teams and excludes the out-of-scope star', async () => {
    const { clients } = requireHarness();
    const body = bodyOf(
      await clients.adminA.get(TOP_CONTRIBUTORS_PATH).expect(200),
    );

    expect(body.scope).toBe('TEAM');
    expect(body.role).toBe(UserRole.ADMIN);
    expect(body.self).toBeNull();

    expect(namesOf(body)).toEqual([
      `Zulu Top Performer ${tag}`,
      `Self Member ${tag}`,
      `Peer Member ${tag}`,
    ]);
    expect(body.entries.map((entry) => entry.completedTasks)).toEqual([
      9, 5, 4,
    ]);

    // The organization-wide number one is invisible to this admin.
    expect(namesOf(body)).not.toContain(`Outside Star ${tag}`);
    // 24 team A contributors with team-scoped completions.
    expect(body.eligibleMemberCount).toBe(24);
  });

  it('exposes a real account status for an inactive contributor', async () => {
    const { clients } = requireHarness();
    const body = bodyOf(
      await clients.adminA.get(TOP_CONTRIBUTORS_PATH).expect(200),
    );

    const peer = entryAt(body, 2);
    expect(peer.name).toBe(`Peer Member ${tag}`);
    expect(peer.status).toBe(UserStatus.INACTIVE);
  });

  it('excludes GLOBAL completions from the admin ranking but includes them for the super admin', async () => {
    const { clients } = requireHarness();
    const adminBody = bodyOf(
      await clients.adminA.get(TOP_CONTRIBUTORS_PATH).expect(200),
    );
    const chiefBody = bodyOf(
      await clients.chief.get(TOP_CONTRIBUTORS_PATH).expect(200),
    );

    // The difference is exactly the GLOBAL contributor (1) plus the other
    // team (1): 26 - 24 = 2.
    expect(chiefBody.eligibleMemberCount - adminBody.eligibleMemberCount).toBe(
      2,
    );
  });

  it('scopes a second admin to their own team only', async () => {
    const { clients } = requireHarness();
    const body = bodyOf(
      await clients.adminB.get(TOP_CONTRIBUTORS_PATH).expect(200),
    );

    expect(body.scope).toBe('TEAM');
    expect(body.eligibleMemberCount).toBe(1);
    expect(namesOf(body)).toEqual([`Outside Star ${tag}`]);
    expect(body.entries).toHaveLength(1);
    expect(entryAt(body, 0).rank).toBe(1);
    expect(entryAt(body, 0).completedTasks).toBe(20);
  });

  it('ignores client-supplied scope parameters on the admin route', async () => {
    const { clients, ids, teamIds } = requireHarness();
    const injected = `${TOP_CONTRIBUTORS_PATH}?scope=ORGANIZATION&role=SUPER_ADMIN&teamId=${teamIds.teamB}&memberId=${ids.outside}`;

    const body = bodyOf(await clients.adminA.get(injected).expect(200));

    expect(body.scope).toBe('TEAM');
    expect(body.role).toBe(UserRole.ADMIN);
    expect(namesOf(body)).toEqual([
      `Zulu Top Performer ${tag}`,
      `Self Member ${tag}`,
      `Peer Member ${tag}`,
    ]);
  });

  /* ======================================================================
     MEMBER privacy
     ====================================================================== */

  it('returns only the authenticated member contribution and never a rank', async () => {
    const { clients, ids } = requireHarness();
    const body = bodyOf(
      await clients.self.get(TOP_CONTRIBUTORS_PATH).expect(200),
    );

    expect(body.scope).toBe('SELF');
    expect(body.role).toBe(UserRole.MEMBER);
    expect(body.entries).toEqual([]);
    expect(body.eligibleMemberCount).toBe(1);
    expect(body.self).toEqual({
      completedTasks: 5,
      onTimeCompletedTasks: 0,
      completedWithDeadline: 0,
      revisionsRequested: 0,
    });

    const serialized = JSON.stringify(body);
    expect(serialized).not.toMatch(/"rank"/);
    // No other member identity, and not even the caller's own public id.
    expect(serialized).not.toContain(`Zulu Top Performer ${tag}`);
    expect(serialized).not.toContain(`Outside Star ${tag}`);
    expect(serialized).not.toContain(`Peer Member ${tag}`);
    expect(serialized).not.toContain(ids.self);
  });

  it('does not let a member widen scope through request data', async () => {
    const { clients } = requireHarness();
    const injected = `${TOP_CONTRIBUTORS_PATH}?scope=ORGANIZATION&role=SUPER_ADMIN`;

    const body = bodyOf(await clients.self.get(injected).expect(200));

    expect(body.scope).toBe('SELF');
    expect(body.entries).toEqual([]);
    expect(body.self?.completedTasks).toBe(5);
  });

  it('ignores an unrelated member with a much larger contribution', async () => {
    const { clients, service, authService, ids } = requireHarness();
    const memberViewer = await authService.getViewer(ids.self);
    const serviceBody = await service.getTopContributors(memberViewer);
    const httpBody = bodyOf(
      await clients.self.get(TOP_CONTRIBUTORS_PATH).expect(200),
    );

    // Outside Star has 20 completions; the self payload is unchanged.
    expect(serviceBody.self).toEqual(httpBody.self);
    expect(serviceBody.self?.completedTasks).toBe(5);
  });

  it('counts the member own GLOBAL completion in the self contribution', async () => {
    const { prisma, service, authService, ids } = requireHarness();

    await completedTask(prisma, {
      suffix: 'self-global',
      createdById: ids.chief,
      teamId: null,
      scope: TaskScope.GLOBAL,
      assignment: { kind: 'active', memberId: ids.self },
      completedAt: new Date(Date.now() - 2 * DAY_MS),
    });

    const viewer = await authService.getViewer(ids.self);
    const body = await service.getTopContributors(viewer);

    expect(body.scope).toBe('SELF');
    expect(body.entries).toEqual([]);
    // A member's own GLOBAL work is still their own contribution.
    expect(body.self?.completedTasks).toBe(6);
  });

  /* ======================================================================
     Authentication and account status
     ====================================================================== */

  it('requires authentication', async () => {
    const { app } = requireHarness();
    await request(app.getHttpServer())
      .get(TOP_CONTRIBUTORS_PATH)
      .expect(401)
      .expect((response) => {
        expect((response.body as { code: string }).code).toBe(
          APP_ERROR_CODE.AUTH_REQUIRED,
        );
      });
  });

  it('rejects an inactive authenticated account', async () => {
    const { clients, prisma, ids } = requireHarness();
    const probeClient = clients.statusProbe;

    await prisma.user.update({
      where: { id: ids.statusProbe },
      data: { status: UserStatus.INACTIVE },
    });

    try {
      const response = await probeClient.get(TOP_CONTRIBUTORS_PATH).expect(403);
      expect((response.body as { code: string }).code).toBe(
        APP_ERROR_CODE.ACCOUNT_INACTIVE,
      );
    } finally {
      await prisma.user.update({
        where: { id: ids.statusProbe },
        data: { status: UserStatus.ACTIVE },
      });
    }
  });

  /* ======================================================================
     Assignment integrity
     ====================================================================== */

  it('credits completions to the active responsible member only', async () => {
    const { prisma, service, authService, ids, teamIds } = requireHarness();
    const insideWindow = new Date(Date.now() - 3 * DAY_MS);

    // 1. Direct active assignment.
    await completedTask(prisma, {
      suffix: 'integ-direct',
      createdById: ids.adminD,
      teamId: teamIds.teamD,
      assignment: { kind: 'active', memberId: ids.integTarget },
      completedAt: insideWindow,
    });

    // 2. Reassigned before work began: historical member must receive nothing.
    await completedTask(prisma, {
      suffix: 'integ-reassigned',
      createdById: ids.adminD,
      teamId: teamIds.teamD,
      assignment: {
        kind: 'reassigned',
        fromMemberId: ids.integFormer,
        unassignedAt: new Date(insideWindow.getTime() - DAY_MS),
        toMemberId: ids.integTarget,
      },
      completedAt: insideWindow,
    });

    // 3. Completed with no active assignment: credited to nobody.
    await completedTask(prisma, {
      suffix: 'integ-unassigned',
      createdById: ids.adminD,
      teamId: teamIds.teamD,
      assignment: {
        kind: 'historical',
        memberId: ids.integFormer,
        unassignedAt: new Date(insideWindow.getTime() - DAY_MS),
      },
      completedAt: insideWindow,
    });

    // 4. Cancelled work never counts, even with a completion timestamp.
    await createTask(prisma, {
      suffix: 'integ-cancelled',
      createdById: ids.adminD,
      teamId: teamIds.teamD,
      assignment: { kind: 'active', memberId: ids.integTarget },
      status: TaskStatus.CANCELLED,
      completedAt: insideWindow,
    });

    const viewer = await authService.getViewer(ids.adminD);
    const body = await service.getTopContributors(viewer);

    expect(body.entries).toHaveLength(1);
    expect(entryAt(body, 0).name).toBe(`Integrity Target ${tag}`);
    expect(entryAt(body, 0).completedTasks).toBe(2);
    expect(body.eligibleMemberCount).toBe(1);
    expect(namesOf(body)).not.toContain(`Integrity Former ${tag}`);
  });

  it('enforces at most one active assignment per task', async () => {
    const { prisma, ids, teamIds } = requireHarness();
    const insideWindow = new Date(Date.now() - 3 * DAY_MS);

    const task = await completedTask(prisma, {
      suffix: 'integ-unique',
      createdById: ids.adminD,
      teamId: teamIds.teamD,
      assignment: { kind: 'active', memberId: ids.integTarget },
      completedAt: insideWindow,
    });

    await expect(
      prisma.taskAssignment.create({
        data: {
          taskId: task.id,
          responsibleUserId: ids.integFormer,
          assignedById: ids.adminD,
        },
      }),
    ).rejects.toThrow();

    const activeAssignments = await prisma.taskAssignment.count({
      where: { taskId: task.id, unassignedAt: null },
    });
    expect(activeAssignments).toBe(1);
  });

  /* ======================================================================
     Window boundaries
     ====================================================================== */

  it('treats the window as local-midnight inclusive and now exclusive', async () => {
    const { prisma, service, authService, ids, teamIds } = requireHarness();
    const viewer = await authService.getViewer(ids.adminC1);
    const probe = await service.getTopContributors(viewer);
    const start = probe.window.start;

    await completedTask(prisma, {
      suffix: 'window-before',
      createdById: ids.adminC1,
      teamId: teamIds.teamC1,
      assignment: { kind: 'active', memberId: ids.windowMember },
      completedAt: new Date(start.getTime() - 1),
    });
    await completedTask(prisma, {
      suffix: 'window-at-start',
      createdById: ids.adminC1,
      teamId: teamIds.teamC1,
      assignment: { kind: 'active', memberId: ids.windowMember },
      completedAt: start,
    });
    await completedTask(prisma, {
      suffix: 'window-inside',
      createdById: ids.adminC1,
      teamId: teamIds.teamC1,
      assignment: { kind: 'active', memberId: ids.windowMember },
      completedAt: new Date(start.getTime() + DAY_MS),
    });
    await completedTask(prisma, {
      suffix: 'window-future',
      createdById: ids.adminC1,
      teamId: teamIds.teamC1,
      assignment: { kind: 'active', memberId: ids.windowMember },
      completedAt: new Date(Date.now() + 3_600_000),
    });

    const body = await service.getTopContributors(viewer);

    // The request timestamp is the exclusive upper bound; exactly at it is
    // excluded by definition, so a future completion is the observable proof.
    expect(body.window.endExclusive.getTime()).toBe(
      body.context.asOf.getTime(),
    );
    expect(body.window.start.toISOString()).toBe(start.toISOString());

    expect(body.entries).toHaveLength(1);
    expect(entryAt(body, 0).completedTasks).toBe(2);
    expect(body.eligibleMemberCount).toBe(1);
  });

  /* ======================================================================
     On-time and deadline semantics
     ====================================================================== */

  it('applies existing on-time semantics and ignores deadline-less work', async () => {
    const { prisma, service, authService, ids, teamIds } = requireHarness();
    const completedAt = new Date(Date.now() - 4 * DAY_MS);

    // Exactly at the deadline counts as on time.
    await completedTask(prisma, {
      suffix: 'ontime-equal',
      createdById: ids.adminC2,
      teamId: teamIds.teamC2,
      assignment: { kind: 'active', memberId: ids.onTimeMember },
      completedAt,
      dueAt: completedAt,
    });

    // Completed after the deadline is late but still a completion.
    await completedTask(prisma, {
      suffix: 'ontime-late',
      createdById: ids.adminC2,
      teamId: teamIds.teamC2,
      assignment: { kind: 'active', memberId: ids.onTimeMember },
      completedAt,
      dueAt: new Date(completedAt.getTime() - 3_600_000),
    });

    // No deadline: neither on time nor deadline-bearing.
    await completedTask(prisma, {
      suffix: 'ontime-nodue',
      createdById: ids.adminC2,
      teamId: teamIds.teamC2,
      assignment: { kind: 'active', memberId: ids.onTimeMember },
      completedAt,
      dueAt: null,
    });

    // Review-approved completion counts once, and the approval is not a
    // revision request.
    const approved = await completedTask(prisma, {
      suffix: 'ontime-approved',
      createdById: ids.adminC2,
      teamId: teamIds.teamC2,
      assignment: { kind: 'active', memberId: ids.onTimeMember },
      completedAt,
      dueAt: null,
      completionMode: TaskCompletionMode.REVIEW_REQUIRED,
    });
    await createReview(prisma, {
      taskId: approved.id,
      submittedById: ids.onTimeMember,
      reviewerId: ids.adminC2,
      action: TaskReviewAction.APPROVE,
      reviewedAt: completedAt,
      version: 1,
    });

    const viewer = await authService.getViewer(ids.adminC2);
    const body = await service.getTopContributors(viewer);

    expect(body.entries).toHaveLength(1);
    expect(entryAt(body, 0)).toMatchObject({
      completedTasks: 4,
      onTimeCompletedTasks: 1,
      completedWithDeadline: 2,
      revisionsRequested: 0,
    });
  });

  /* ======================================================================
     Revision attribution
     ====================================================================== */

  it('attributes revision events to the submitter and only as a tie-break', async () => {
    const { prisma, service, authService, ids, teamIds } = requireHarness();
    const completedAt = new Date(Date.now() - 5 * DAY_MS);

    const ownerTask = await completedTask(prisma, {
      suffix: 'rev-owner-1',
      createdById: ids.adminE,
      teamId: teamIds.teamE,
      assignment: { kind: 'active', memberId: ids.revisionsOwner },
      completedAt,
    });
    const rivalTask = await completedTask(prisma, {
      suffix: 'rev-rival-1',
      createdById: ids.adminE,
      teamId: teamIds.teamE,
      assignment: { kind: 'active', memberId: ids.revisionsRival },
      completedAt,
    });
    for (const [index, memberId] of [
      [2, ids.revisionsOwner],
      [2, ids.revisionsRival],
    ] as const) {
      await completedTask(prisma, {
        suffix: `rev-extra-${memberId}-${index}`,
        createdById: ids.adminE,
        teamId: teamIds.teamE,
        assignment: { kind: 'active', memberId },
        completedAt,
      });
    }

    const windowStart = (
      await service.getTopContributors(await authService.getViewer(ids.adminE))
    ).window.start;

    // In-window revision requested from the owner's submission.
    await createReview(prisma, {
      taskId: ownerTask.id,
      submittedById: ids.revisionsOwner,
      reviewerId: ids.adminE,
      action: TaskReviewAction.REQUEST_REVISION,
      reviewedAt: new Date(windowStart.getTime() + DAY_MS),
      version: 1,
    });

    // Out-of-window revision: must not count.
    await createReview(prisma, {
      taskId: rivalTask.id,
      submittedById: ids.revisionsRival,
      reviewerId: ids.adminE,
      action: TaskReviewAction.REQUEST_REVISION,
      reviewedAt: new Date(windowStart.getTime() - DAY_MS),
      version: 1,
    });

    // In-window approval: not a revision request.
    await createReview(prisma, {
      taskId: rivalTask.id,
      submittedById: ids.revisionsRival,
      reviewerId: ids.adminE,
      action: TaskReviewAction.APPROVE,
      reviewedAt: new Date(windowStart.getTime() + DAY_MS),
      version: 2,
    });

    // In-window revision on a task outside this admin's scope.
    const foreignTask = await createTask(prisma, {
      suffix: 'rev-foreign',
      createdById: ids.adminA,
      teamId: teamIds.teamA,
      assignment: { kind: 'none' },
      status: TaskStatus.SUBMITTED,
    });
    await createReview(prisma, {
      taskId: foreignTask.id,
      submittedById: ids.revisionsOwner,
      reviewerId: ids.adminA,
      action: TaskReviewAction.REQUEST_REVISION,
      reviewedAt: new Date(windowStart.getTime() + DAY_MS),
      version: 1,
    });

    const viewer = await authService.getViewer(ids.adminE);
    const body = await service.getTopContributors(viewer);

    expect(body.entries).toHaveLength(2);
    // Equal volume and equal punctuality: fewer revisions wins.
    expect(entryAt(body, 0).name).toBe(`Revisions Rival ${tag}`);
    expect(entryAt(body, 0).revisionsRequested).toBe(0);
    expect(entryAt(body, 0).completedTasks).toBe(2);
    expect(entryAt(body, 1).name).toBe(`Revisions Owner ${tag}`);
    expect(entryAt(body, 1).revisionsRequested).toBe(1);
    // A revision never becomes an extra completion.
    expect(entryAt(body, 1).completedTasks).toBe(2);
  });

  /* ======================================================================
     Ranking edges
     ====================================================================== */

  it('produces zero, one, two and three places without placeholders', async () => {
    const { prisma, service, authService, ids, teamIds } = requireHarness();
    const viewer = await authService.getViewer(ids.adminF);
    const completedAt = new Date(Date.now() - 6 * DAY_MS);
    const complete = (memberId: string, suffix: string) =>
      completedTask(prisma, {
        suffix,
        createdById: ids.adminF,
        teamId: teamIds.teamF,
        assignment: { kind: 'active', memberId },
        completedAt,
      });

    const empty = await service.getTopContributors(viewer);
    expect(empty.entries).toEqual([]);
    expect(empty.eligibleMemberCount).toBe(0);

    await complete(ids.f1, 'edge-f1');
    const one = await service.getTopContributors(viewer);
    expect(one.entries).toHaveLength(1);
    expect(one.eligibleMemberCount).toBe(1);
    expect(one.entries.map((entry) => entry.rank)).toEqual([1]);

    await complete(ids.f2, 'edge-f2');
    const two = await service.getTopContributors(viewer);
    expect(two.entries).toHaveLength(2);
    expect(two.eligibleMemberCount).toBe(2);
    expect(two.entries.map((entry) => entry.rank)).toEqual([1, 2]);
    expect(namesOf(two)).toEqual([`Edge Alpha ${tag}`, `Edge Beta ${tag}`]);

    await complete(ids.f3, 'edge-f3');
    const three = await service.getTopContributors(viewer);
    expect(three.entries).toHaveLength(3);
    expect(three.eligibleMemberCount).toBe(3);
    expect(three.entries.map((entry) => entry.rank)).toEqual([1, 2, 3]);
    expect(namesOf(three)).toEqual([
      `Edge Alpha ${tag}`,
      `Edge Beta ${tag}`,
      `Edge Gamma ${tag}`,
    ]);
  });

  /* ======================================================================
     Payload hygiene
     ====================================================================== */

  it('returns public identifiers and no sensitive fields', async () => {
    const { clients, prisma, ids } = requireHarness();
    const response = await clients.chief.get(TOP_CONTRIBUTORS_PATH).expect(200);
    const body = bodyOf(response);

    expect(Object.keys(entryAt(body, 0)).sort()).toEqual(
      [
        'completedTasks',
        'completedWithDeadline',
        'memberId',
        'name',
        'onTimeCompletedTasks',
        'rank',
        'revisionsRequested',
        'status',
        'teamName',
      ].sort(),
    );

    const outsideUser = await prisma.user.findUniqueOrThrow({
      where: { id: ids.outside },
      select: { publicId: true },
    });

    expect(entryAt(body, 0).memberId).toBe(outsideUser.publicId);
    expect(entryAt(body, 0).memberId).not.toBe(ids.outside);

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('@operix.test');
    expect(serialized).not.toMatch(/password|passwordHash|email|session/i);
    expectNoPrivateIdentifiers(body, [ids.outside, ids.zulu, ids.self]);
  });

  /* ======================================================================
     Query and performance observations
     ====================================================================== */

  it('reports query characteristics for the organization ranking', async () => {
    const { clients, prisma } = requireHarness();

    const startedAt = Date.now();
    const response = await clients.chief.get(TOP_CONTRIBUTORS_PATH).expect(200);
    const durationMs = Date.now() - startedAt;
    const body = bodyOf(response);

    const [candidateMembers, completedInWindow, revisionsInWindow] =
      await Promise.all([
        prisma.user.count({ where: { role: UserRole.MEMBER } }),
        prisma.task.count({
          where: {
            status: TaskStatus.COMPLETED,
            completedAt: {
              gte: body.window.start,
              lt: body.window.endExclusive,
            },
            assignments: { some: { unassignedAt: null } },
          },
        }),
        prisma.taskReview.count({
          where: {
            action: TaskReviewAction.REQUEST_REVISION,
            reviewedAt: {
              gte: body.window.start,
              lt: body.window.endExclusive,
            },
          },
        }),
      ]);

    // Reported for the release record; not a benchmark and not asserted
    // against a tight threshold. The ceiling only proves the request did not
    // hang on a pathological plan.
    console.info(
      `[B2 top-contributors] candidates=${candidateMembers} completions=${completedInWindow} revisions=${revisionsInWindow} durationMs=${durationMs}`,
    );

    expect(candidateMembers).toBeGreaterThan(20);
    expect(completedInWindow).toBeGreaterThan(20);
    expect(revisionsInWindow).toBeGreaterThanOrEqual(0);
    expect(durationMs).toBeLessThan(15_000);
  });
});

/* ==========================================================================
   Cleanup
   ========================================================================== */

async function cleanupRun(prisma: PrismaService): Promise<void> {
  if (createdUserIds.length === 0 && createdTeamIds.length === 0) return;

  const userIds = createdUserIds;

  const tasks = await prisma.task.findMany({
    where: { createdById: { in: userIds } },
    select: { id: true },
  });
  const taskIds = tasks.map((task) => task.id);

  const submissions = await prisma.taskSubmission.findMany({
    where: {
      OR: [{ taskId: { in: taskIds } }, { submittedById: { in: userIds } }],
    },
    select: { id: true },
  });
  const submissionIds = submissions.map((submission) => submission.id);

  await prisma.notification.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { receiverId: { in: userIds } }],
    },
  });
  await prisma.activityLog.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { entityId: { in: taskIds } }],
    },
  });
  await prisma.taskReview.deleteMany({
    where: {
      OR: [
        { submissionId: { in: submissionIds } },
        { reviewerId: { in: userIds } },
      ],
    },
  });
  await prisma.taskSubmission.deleteMany({
    where: {
      OR: [{ taskId: { in: taskIds } }, { submittedById: { in: userIds } }],
    },
  });
  await prisma.taskStatusHistory.deleteMany({
    where: {
      OR: [{ taskId: { in: taskIds } }, { changedById: { in: userIds } }],
    },
  });
  await prisma.taskAssignment.deleteMany({
    where: {
      OR: [{ taskId: { in: taskIds } }, { responsibleUserId: { in: userIds } }],
    },
  });
  await prisma.taskReminder.deleteMany({ where: { taskId: { in: taskIds } } });
  await prisma.taskDistribution.deleteMany({
    where: { taskId: { in: taskIds } },
  });
  await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
  await prisma.teamMember.deleteMany({
    where: {
      OR: [{ teamId: { in: createdTeamIds } }, { memberId: { in: userIds } }],
    },
  });
  await prisma.team.deleteMany({ where: { adminId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
}
