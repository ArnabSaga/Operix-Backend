import { randomUUID } from 'node:crypto';

import { HttpStatus } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { PrismaClient } from '../../../../generated/prisma/client';
import { UserRole, UserStatus } from '../../../../generated/prisma/enums';
import { MemberService } from '../../../../src/modules/user-management/member/member.service';
import { createSubscriptionStub } from '../../../support/connect/subscription.stub';
import { USER_MANAGEMENT_ERROR_CODE } from '../../../../src/modules/user-management/user-management.constant';
import { APP_ERROR_CODE } from '../../../../src/shared/errors/app-error-code.constant';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;

const MEMBER_UPDATED = 'MEMBER_UPDATED';

interface Fixture {
  superAdminId: string;
  adminAId: string;
  adminBId: string;
  memberMId: string;
  memberNId: string;
  memberMPublicId: string;
  memberNPublicId: string;
  memberMDesignation: string;
  teamAId: string;
  teamBId: string;
  userIds: string[];
}

interface AppErrorLike {
  getStatus: () => number;
  getResponse: () => Record<string, unknown>;
}

describe('Member update authorization', () => {
  jestApi.setTimeout(60_000);

  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;

  beforeAll(() => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
  }, 60_000);

  beforeEach(async () => {
    fixture = await createFixture(requirePrisma(prisma));
  }, 60_000);

  afterEach(async () => {
    if (!prisma || !fixture) return;
    const client = prisma;
    await client.activityLog.deleteMany({
      where: { OR: [{ actorId: { in: fixture.userIds } }] },
    });
    await client.teamMember.deleteMany({
      where: { memberId: { in: fixture.userIds } },
    });
    await client.team.deleteMany({
      where: { id: { in: [fixture.teamAId, fixture.teamBId] } },
    });
    await client.user.deleteMany({ where: { id: { in: fixture.userIds } } });
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
  }, 60_000);

  // ---------------------------------------------------------------- C4 normal

  it('C4: lets the current Team Admin update their own Member', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);

    const updated = await service().updateMember(
      adminViewer(testFixture.adminAId, [testFixture.teamAId]),
      testFixture.memberMPublicId,
      { name: 'Member M renamed', designation: 'Senior Reviewer' },
    );

    expect(updated).toMatchObject({
      id: testFixture.memberMPublicId,
      name: 'Member M renamed',
      designation: 'Senior Reviewer',
    });

    const stored = await client.user.findUniqueOrThrow({
      where: { id: testFixture.memberMId },
      select: { name: true, designation: true },
    });
    expect(stored).toEqual({
      name: 'Member M renamed',
      designation: 'Senior Reviewer',
    });

    const activity = await memberActivity(client, testFixture);
    expect(activity).toHaveLength(1);
    expect(activity[0]).toMatchObject({
      actorId: testFixture.adminAId,
      entityId: testFixture.memberMId,
      entityPublicId: testFixture.memberMPublicId,
    });
  });

  it('C4: rejects a foreign Admin with a privacy-safe 404 and no write', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);

    const error = await capture(
      service().updateMember(
        adminViewer(testFixture.adminAId, [testFixture.teamAId]),
        testFixture.memberNPublicId,
        { name: 'Should not land' },
      ),
    );

    expect(error?.getStatus()).toBe(HttpStatus.NOT_FOUND);
    expect(error?.getResponse()).toMatchObject({
      code: USER_MANAGEMENT_ERROR_CODE.MEMBER_NOT_FOUND,
    });

    const stored = await client.user.findUniqueOrThrow({
      where: { id: testFixture.memberNId },
      select: { name: true },
    });
    expect(stored.name).not.toBe('Should not land');
    expect(
      await memberActivity(client, testFixture, testFixture.memberNId),
    ).toHaveLength(0);
  });

  it('C4: keeps Super Admin organization-wide updates including employeeId', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);

    const updated = await service().updateMember(
      superAdminViewer(testFixture.superAdminId),
      testFixture.memberNPublicId,
      { name: 'Member N renamed', employeeId: 'EMP-SUPER-N' },
    );

    expect(updated).toMatchObject({
      id: testFixture.memberNPublicId,
      name: 'Member N renamed',
      employeeId: 'EMP-SUPER-N',
    });

    const stored = await client.user.findUniqueOrThrow({
      where: { id: testFixture.memberNId },
      select: { employeeId: true },
    });
    expect(stored.employeeId).toBe('EMP-SUPER-N');
  });

  it('C4: keeps the Admin employeeId refusal and writes nothing', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);

    const error = await capture(
      service().updateMember(
        adminViewer(testFixture.adminAId, [testFixture.teamAId]),
        testFixture.memberMPublicId,
        { employeeId: 'EMP-FORBIDDEN' },
      ),
    );

    expect(error?.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(error?.getResponse()).toMatchObject({
      code: APP_ERROR_CODE.FORBIDDEN,
    });

    const stored = await client.user.findUniqueOrThrow({
      where: { id: testFixture.memberMId },
      select: { employeeId: true },
    });
    expect(stored.employeeId).toBe(`${testFixture.memberMId}-EMP`);
    expect(await memberActivity(client, testFixture)).toHaveLength(0);
  });

  it('C4: keeps employee-ID uniqueness mapped to the existing conflict contract', async () => {
    const testFixture = requireFixture(fixture);

    const error = await capture(
      service().updateMember(
        superAdminViewer(testFixture.superAdminId),
        testFixture.memberNPublicId,
        { employeeId: `${testFixture.memberMId}-EMP` },
      ),
    );

    expect(error?.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(error?.getResponse()).toMatchObject({
      code: USER_MANAGEMENT_ERROR_CODE.EMPLOYEE_ID_ALREADY_EXISTS,
    });
  });

  it('C4: keeps no-op updates valid without a write or Activity row', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);

    const before = await client.user.findUniqueOrThrow({
      where: { id: testFixture.memberMId },
      select: { updatedAt: true },
    });

    const result = await service().updateMember(
      adminViewer(testFixture.adminAId, [testFixture.teamAId]),
      testFixture.memberMPublicId,
      {
        name: testFixture.memberMId,
        designation: testFixture.memberMDesignation,
      },
    );

    expect(result).toMatchObject({ id: testFixture.memberMPublicId });

    const after = await client.user.findUniqueOrThrow({
      where: { id: testFixture.memberMId },
      select: { updatedAt: true },
    });
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(await memberActivity(client, testFixture)).toHaveLength(0);
  });

  // ------------------------------------------------------------ C1 revocation

  it('C1: refuses an Admin whose Member was transferred away', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);

    await client.teamMember.update({
      where: { memberId: testFixture.memberMId },
      data: { teamId: testFixture.teamBId },
    });

    // A stale viewer still claiming Team A must not be able to write.
    const error = await capture(
      service().updateMember(
        adminViewer(testFixture.adminAId, [testFixture.teamAId]),
        testFixture.memberMPublicId,
        { designation: 'After member transfer' },
      ),
    );

    expect(error?.getStatus()).toBe(HttpStatus.NOT_FOUND);
    expect(error?.getResponse()).toMatchObject({
      code: USER_MANAGEMENT_ERROR_CODE.MEMBER_NOT_FOUND,
    });

    const stored = await client.user.findUniqueOrThrow({
      where: { id: testFixture.memberMId },
      select: { designation: true },
    });
    expect(stored.designation).toBe(testFixture.memberMDesignation);
    expect(await memberActivity(client, testFixture)).toHaveLength(0);
  });

  // ------------------------------------------------------- C2 revocation (Team)

  it('C2: refuses an Admin whose Team was reassigned to another Admin', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);

    await client.team.update({
      where: { id: testFixture.teamAId },
      data: { adminId: testFixture.adminBId },
    });

    // `viewer.scope.teamIds` still contains Team A, which is exactly the stale
    // request-start snapshot the previous implementation trusted. Only the live
    // relation changed, and that is what must decide.
    const viewer = adminViewer(testFixture.adminAId, [testFixture.teamAId]);
    expect(viewer.scope).toEqual({
      type: 'ADMIN',
      teamIds: [testFixture.teamAId],
    });

    const error = await capture(
      service().updateMember(viewer, testFixture.memberMPublicId, {
        designation: 'After Team reassignment',
      }),
    );

    expect(error?.getStatus()).toBe(HttpStatus.NOT_FOUND);
    expect(error?.getResponse()).toMatchObject({
      code: USER_MANAGEMENT_ERROR_CODE.MEMBER_NOT_FOUND,
    });

    const stored = await client.user.findUniqueOrThrow({
      where: { id: testFixture.memberMId },
      select: { designation: true },
    });
    expect(stored.designation).toBe(testFixture.memberMDesignation);
    expect(await memberActivity(client, testFixture)).toHaveLength(0);
  });

  // --------------------------------------------------------------- C3 overlap

  it('C3: an overlapping update and Team reassignment never leaves a partial result', async () => {
    const client = requirePrisma(prisma);
    const testPool = requirePool(pool);
    const testFixture = requireFixture(fixture);
    const lock = await testPool.connect();

    type Outcome =
      { ok: true } | { ok: false; status: number; code: string | undefined };
    let pending: Promise<Outcome> | undefined;
    let outcome: Outcome | undefined;
    let lockHeld = true;

    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM "user" WHERE id = $1 FOR UPDATE', [
        testFixture.memberMId,
      ]);

      // Fired only after the row lock is held, so the update cannot slip past
      // the gate and complete before the revocation.
      pending = service()
        .updateMember(
          adminViewer(testFixture.adminAId, [testFixture.teamAId]),
          testFixture.memberMPublicId,
          { designation: 'Overlap designation' },
        )
        .then(() => ({ ok: true as const }))
        .catch((error: unknown) => ({
          ok: false as const,
          status: appErrorStatus(error),
          code: appErrorCode(error),
        }));

      // Deterministic gate: prove the update is parked inside its transaction
      // before the revocation commits, without relying on timing luck.
      await waitForBlockedUserWrite(testPool);

      await client.team.update({
        where: { id: testFixture.teamAId },
        data: { adminId: testFixture.adminBId },
      });

      await lock.query('COMMIT');
      lockHeld = false;
      outcome = await pending;
    } finally {
      // A failed assertion must never leave the row lock or an in-flight write
      // behind: roll back, release, and let the blocked update settle before
      // cleanup deletes the fixture.
      if (lockHeld) {
        await lock.query('ROLLBACK').catch(() => undefined);
      }
      lock.release();
      await pending;
    }

    if (!outcome) throw new Error('The overlap update produced no outcome.');

    const [stored, activity] = await Promise.all([
      client.user.findUniqueOrThrow({
        where: { id: testFixture.memberMId },
        select: { designation: true },
      }),
      memberActivity(client, testFixture),
    ]);

    if (outcome.ok) {
      // Serialized before the revocation: the profile write and its Activity
      // row must both be present, never one without the other. With this
      // two-transaction gate the update always serializes first, so this is the
      // branch the suite exercises; the tolerated branch below keeps the
      // assertion honest if isolation behaviour ever changes.
      expect(stored.designation).toBe('Overlap designation');
      expect(activity).toHaveLength(1);
    } else {
      // Serialized after the revocation, or retried into a conflict: nothing
      // may persist, and no Activity may be recorded.
      expect([HttpStatus.NOT_FOUND, HttpStatus.CONFLICT]).toContain(
        outcome.status,
      );
      expect(stored.designation).toBe(testFixture.memberMDesignation);
      expect(activity).toHaveLength(0);
    }

    // Whatever the overlap decided, later authority is gone.
    const followUp = await capture(
      service().updateMember(
        adminViewer(testFixture.adminAId, [testFixture.teamAId]),
        testFixture.memberMPublicId,
        { designation: 'After revocation' },
      ),
    );
    expect(followUp?.getStatus()).toBe(HttpStatus.NOT_FOUND);

    const finalRow = await client.user.findUniqueOrThrow({
      where: { id: testFixture.memberMId },
      select: { designation: true },
    });
    expect(finalRow.designation).toBe(stored.designation);
  });

  function service(): MemberService {
    return new MemberService(
      requirePrisma(prisma) as never,
      {} as never,
      {} as never,
      {} as never,
      createSubscriptionStub(),
    );
  }
});

// -------------------------------------------------------------------- helpers

async function createFixture(client: PrismaClient): Promise<Fixture> {
  const prefix = `member-update-auth-${randomUUID()}`;
  const superAdminId = `${prefix}-super`;
  const adminAId = `${prefix}-admin-a`;
  const adminBId = `${prefix}-admin-b`;
  const memberMId = `${prefix}-member-m`;
  const memberNId = `${prefix}-member-n`;
  const memberMDesignation = 'Batch Reviewer';
  const teamAId = `${prefix}-team-a`;
  const teamBId = `${prefix}-team-b`;

  await client.user.createMany({
    data: [
      user(superAdminId, UserRole.SUPER_ADMIN),
      user(adminAId, UserRole.ADMIN),
      user(adminBId, UserRole.ADMIN),
      {
        ...user(memberMId, UserRole.MEMBER),
        designation: memberMDesignation,
        employeeId: `${memberMId}-EMP`,
      },
      {
        ...user(memberNId, UserRole.MEMBER),
        designation: 'Quality Analyst',
        employeeId: `${memberNId}-EMP`,
      },
    ],
  });

  await client.team.create({
    data: {
      id: teamAId,
      name: `Member update A ${prefix}`,
      adminId: adminAId,
      members: { create: [{ memberId: memberMId }] },
    },
  });
  await client.team.create({
    data: {
      id: teamBId,
      name: `Member update B ${prefix}`,
      adminId: adminBId,
      members: { create: [{ memberId: memberNId }] },
    },
  });

  const members = await client.user.findMany({
    where: { id: { in: [memberMId, memberNId] } },
    select: { id: true, publicId: true },
  });
  const memberMPublicId = publicIdOf(members, memberMId);
  const memberNPublicId = publicIdOf(members, memberNId);

  return {
    superAdminId,
    adminAId,
    adminBId,
    memberMId,
    memberNId,
    memberMPublicId,
    memberNPublicId,
    memberMDesignation,
    teamAId,
    teamBId,
    userIds: [superAdminId, adminAId, adminBId, memberMId, memberNId],
  };
}

function user(id: string, role: UserRole) {
  return {
    id,
    name: id,
    email: `${id}@operix.test`,
    role,
    status: UserStatus.ACTIVE,
  };
}

function publicIdOf(
  members: { id: string; publicId: string }[],
  id: string,
): string {
  const member = members.find((candidate) => candidate.id === id);
  if (!member) throw new Error(`Expected member ${id} to exist.`);
  return member.publicId;
}

/** A viewer as the request would have resolved it at its own start. */
function adminViewer(userId: string, teamIds: string[]): OperixViewer {
  return {
    userId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'ADMIN', teamIds },
  };
}

function superAdminViewer(userId: string): OperixViewer {
  return {
    userId,
    role: UserRole.SUPER_ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'GLOBAL' },
  };
}

function memberActivity(
  client: PrismaClient,
  fixtureValue: Fixture,
  memberId: string = fixtureValue.memberMId,
) {
  return client.activityLog.findMany({
    where: { action: MEMBER_UPDATED, entityId: memberId },
    select: {
      actorId: true,
      entityId: true,
      entityPublicId: true,
      metadata: true,
    },
    orderBy: { createdAt: 'asc' },
  });
}

async function waitForBlockedUserWrite(testPool: Pool): Promise<void> {
  const deadline = Date.now() + 8_000;

  while (Date.now() < deadline) {
    // PostgreSQL reports this wait as a `transactionid` lock (the row is held by
    // an open `SELECT ... FOR UPDATE`), so match the blocked UPDATE backend
    // instead of looking for a tuple lock on the `user` relation.
    const { rows } = await testPool.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting
         FROM pg_locks l
         JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE NOT l.granted
          AND a.pid <> pg_backend_pid()
          AND a.datname = current_database()
          AND a.query ILIKE 'update%'`,
    );

    if ((rows[0]?.waiting ?? 0) > 0) return;

    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error('The Member update never blocked on the held row lock.');
}

async function capture(
  operation: Promise<unknown>,
): Promise<AppErrorLike | null> {
  try {
    await operation;
    return null;
  } catch (error: unknown) {
    return error as AppErrorLike;
  }
}

function appErrorStatus(error: unknown): number {
  const status = (error as Partial<AppErrorLike>)?.getStatus;
  return typeof status === 'function' ? status.call(error) : 0;
}

function appErrorCode(error: unknown): string | undefined {
  const response = (error as Partial<AppErrorLike>)?.getResponse;
  if (typeof response !== 'function') return undefined;
  const body = response.call(error) as { code?: unknown };
  return typeof body?.code === 'string' ? body.code : undefined;
}

function requirePrisma(value: PrismaClient | undefined): PrismaClient {
  if (!value) throw new Error('Prisma test client was not initialized');
  return value;
}

function requirePool(value: Pool | undefined): Pool {
  if (!value) throw new Error('PostgreSQL pool was not initialized');
  return value;
}

function requireFixture(value: Fixture | undefined): Fixture {
  if (!value) throw new Error('Member update fixture was not initialized');
  return value;
}
