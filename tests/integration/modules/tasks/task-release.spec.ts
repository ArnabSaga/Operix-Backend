import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { PrismaClient } from '../../../../generated/prisma/client';
import {
  TaskCompletionMode,
  TaskPriority,
  TaskRecurrenceFrequency,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { PrismaService } from '../../../../src/database/prisma.service';
import {
  TASK_ACTIVITY,
  TASK_ERROR_CODE,
} from '../../../../src/modules/task/task.constant';
import { TaskService } from '../../../../src/modules/task/task.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import type { MailService } from '../../../../src/shared/mail/mail.service';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

interface Fixture {
  prefix: string;
  chiefId: string;
  adminAId: string;
  adminBId: string;
  memberAId: string;
  memberBId: string;
  memberCId: string;
  teamAId: string;
  teamBId: string;
  userIds: string[];
}

interface Rejection {
  status: number;
  code: string | undefined;
  reason: string | undefined;
}

describe('Voluntary Task release', () => {
  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;
  let service: TaskService | undefined;

  beforeAll(async () => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
    await cleanup(requirePrisma());
  }, 60_000);

  beforeEach(async () => {
    const client = requirePrisma();
    fixture = await createFixture(client);
    service = new TaskService(
      client as unknown as PrismaService,
      {
        sendTaskAssignedEmail: () => Promise.resolve(),
      } as unknown as MailService,
      { get: () => 'Asia/Dhaka' } as never,
    );
  }, 60_000);

  afterEach(async () => {
    if (!prisma) return;
    await cleanup(prisma);
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
  }, 60_000);

  it('releases a self-claimed GLOBAL Task and returns it to the claim pool', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.chiefId,
      suffix: 'GLOBAL-CLAIM',
    });

    await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberAId),
      task.publicId,
    );

    const released = await requireService().releaseTask(
      memberViewer(testFixture, testFixture.memberAId),
      task.publicId,
    );

    expect(released).toMatchObject({
      id: task.publicId,
      status: TaskStatus.PENDING,
      scope: TaskScope.GLOBAL,
      responsible: null,
      allowSelfClaim: true,
    });

    const stored = await requirePrisma().task.findUniqueOrThrow({
      where: { id: task.id },
      select: {
        status: true,
        startedAt: true,
        allowSelfClaim: true,
        assignments: {
          select: {
            responsibleUserId: true,
            assignedById: true,
            unassignedAt: true,
          },
        },
        statusHistory: {
          orderBy: { changedAt: 'asc' },
          select: {
            fromStatus: true,
            toStatus: true,
            notes: true,
            changedById: true,
          },
        },
      },
    });

    expect(stored.status).toBe(TaskStatus.PENDING);
    expect(stored.startedAt).toBeNull();
    expect(stored.allowSelfClaim).toBe(true);
    expect(stored.assignments).toHaveLength(1);
    expect(stored.assignments[0]).toMatchObject({
      responsibleUserId: testFixture.memberAId,
      assignedById: testFixture.memberAId,
    });
    expect(stored.assignments[0]?.unassignedAt).not.toBeNull();

    expect(stored.statusHistory.map((entry) => entry.toStatus)).toEqual([
      TaskStatus.ASSIGNED,
      TaskStatus.PENDING,
    ]);
    expect(stored.statusHistory[1]).toMatchObject({
      fromStatus: TaskStatus.ASSIGNED,
      toStatus: TaskStatus.PENDING,
      notes: 'Task released.',
      changedById: testFixture.memberAId,
    });

    const activity = await requirePrisma().activityLog.findMany({
      where: { action: TASK_ACTIVITY.TASK_RELEASED, entityId: task.id },
      select: { actorId: true, metadata: true },
    });
    expect(activity).toEqual([
      { actorId: testFixture.memberAId, metadata: null },
    ]);

    const notifications = await requirePrisma().notification.findMany({
      where: { type: 'TASK_RELEASED', targetId: task.id },
      select: { receiverId: true, actorId: true },
    });
    expect(notifications).toEqual([
      { receiverId: testFixture.chiefId, actorId: testFixture.memberAId },
    ]);

    // The released Task is immediately discoverable by another claimant.
    const claimable = await requirePrisma().task.findMany({
      where: {
        publicId: task.publicId,
        status: TaskStatus.PENDING,
        allowSelfClaim: true,
        recurrenceId: null,
        assignments: { none: { unassignedAt: null } },
      },
      select: { publicId: true },
    });
    expect(claimable).toHaveLength(1);

    const reclaimed = await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberBId),
      task.publicId,
    );
    expect(reclaimed).toMatchObject({
      status: TaskStatus.ASSIGNED,
      responsible: { id: expect.any(String) as string },
    });
  }, 60_000);

  it('releases a GLOBAL Task claimed by an ADMIN', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.chiefId,
      suffix: 'GLOBAL-ADMIN-CLAIM',
    });

    await requireService().claimTask(
      adminViewer(testFixture, testFixture.adminAId),
      task.publicId,
    );

    await expect(
      requireService().releaseTask(
        adminViewer(testFixture, testFixture.adminAId),
        task.publicId,
      ),
    ).resolves.toMatchObject({
      status: TaskStatus.PENDING,
      responsible: null,
    });

    expect(await activeAssignmentCount(task.id)).toBe(0);
  }, 60_000);

  it('releases self-claimed TEAM work', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.adminAId,
      teamId: testFixture.teamAId,
      suffix: 'TEAM-CLAIM',
      completionMode: TaskCompletionMode.REVIEW_REQUIRED,
    });

    await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberAId),
      task.publicId,
    );

    await expect(
      requireService().releaseTask(
        memberViewer(testFixture, testFixture.memberAId),
        task.publicId,
      ),
    ).resolves.toMatchObject({
      status: TaskStatus.PENDING,
      responsible: null,
      scope: TaskScope.TEAM,
    });

    expect(await activeAssignmentCount(task.id)).toBe(0);
  }, 60_000);

  it('releases TEAM work after the Member was transferred to another Team', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.adminAId,
      teamId: testFixture.teamAId,
      suffix: 'TEAM-TRANSFER',
    });

    await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberAId),
      task.publicId,
    );

    await requirePrisma().teamMember.deleteMany({
      where: { memberId: testFixture.memberAId },
    });
    await requirePrisma().teamMember.create({
      data: { teamId: testFixture.teamBId, memberId: testFixture.memberAId },
    });

    await expect(
      requireService().releaseTask(
        memberViewer(testFixture, testFixture.memberAId),
        task.publicId,
      ),
    ).resolves.toMatchObject({ status: TaskStatus.PENDING });

    expect(await activeAssignmentCount(task.id)).toBe(0);
  }, 60_000);

  it('refuses administratively assigned work and writes nothing', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      allowSelfClaim: false,
      createdById: testFixture.adminAId,
      teamId: testFixture.teamAId,
      suffix: 'TEAM-ASSIGNED',
      completionMode: TaskCompletionMode.REVIEW_REQUIRED,
    });

    await requireService().assignTask(
      adminViewer(testFixture, testFixture.adminAId),
      task.publicId,
      { responsibleUserId: await publicIdOf(testFixture.memberAId) },
    );

    const before = await sideEffectCounts(task.id);
    const rejection = await rejectRelease(
      requireService().releaseTask(
        memberViewer(testFixture, testFixture.memberAId),
        task.publicId,
      ),
    );

    expect(rejection).toMatchObject({
      status: 409,
      code: TASK_ERROR_CODE.TASK_RELEASE_NOT_ALLOWED,
      reason: 'SELF_CLAIM_NOT_ENABLED',
    });
    expect(await sideEffectCounts(task.id)).toEqual(before);
    expect(await activeAssignmentCount(task.id)).toBe(1);
  }, 60_000);

  it('refuses a recurring occurrence', async () => {
    const testFixture = requireFixture();
    const recurrence = await requirePrisma().taskRecurrence.create({
      data: {
        frequency: TaskRecurrenceFrequency.WEEKLY,
        scope: TaskScope.GLOBAL,
        createdById: testFixture.chiefId,
        defaultResponsibleUserId: testFixture.memberAId,
        title: `Recurring ${testFixture.prefix}`,
        anchorDueAt: new Date(Date.now() + 86_400_000),
        anchorLocalTime: '10:00:00',
        nextOccurrenceAt: new Date(Date.now() + 86_400_000),
      },
      select: { id: true },
    });
    const task = await createTask({
      scope: TaskScope.GLOBAL,
      status: TaskStatus.ASSIGNED,
      allowSelfClaim: false,
      createdById: testFixture.chiefId,
      recurrenceId: recurrence.id,
      suffix: 'RECURRING',
    });
    await assignDirectly(task.id, testFixture.memberAId, testFixture.chiefId);

    const rejection = await rejectRelease(
      requireService().releaseTask(
        memberViewer(testFixture, testFixture.memberAId),
        task.publicId,
      ),
    );

    // Recurrence is checked before the claim-provenance rule on purpose.
    expect(rejection).toMatchObject({
      status: 409,
      reason: 'RECURRING_TASK',
    });
  }, 60_000);

  it('refuses an INDIVIDUAL Assign Everyone child', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.INDIVIDUAL,
      status: TaskStatus.ASSIGNED,
      allowSelfClaim: false,
      createdById: testFixture.adminAId,
      teamId: testFixture.teamAId,
      suffix: 'EVERYONE-CHILD',
      completionMode: TaskCompletionMode.REVIEW_REQUIRED,
    });
    await assignDirectly(task.id, testFixture.memberAId, testFixture.adminAId);

    const rejection = await rejectRelease(
      requireService().releaseTask(
        memberViewer(testFixture, testFixture.memberAId),
        task.publicId,
      ),
    );

    expect(rejection).toMatchObject({
      status: 409,
      reason: 'SCOPE_NOT_RELEASABLE',
    });
    expect(await activeAssignmentCount(task.id)).toBe(1);
  }, 60_000);

  it('refuses started and completed work', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.chiefId,
      suffix: 'GLOBAL-STARTED',
    });

    await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberAId),
      task.publicId,
    );
    await requireService().startTask(
      memberViewer(testFixture, testFixture.memberAId),
      task.publicId,
    );

    const startedRejection = await rejectRelease(
      requireService().releaseTask(
        memberViewer(testFixture, testFixture.memberAId),
        task.publicId,
      ),
    );
    expect(startedRejection).toMatchObject({
      status: 409,
      reason: 'TASK_NOT_ASSIGNED',
    });

    await requireService().completeTask(
      memberViewer(testFixture, testFixture.memberAId),
      task.publicId,
      {},
    );

    const completedRejection = await rejectRelease(
      requireService().releaseTask(
        memberViewer(testFixture, testFixture.memberAId),
        task.publicId,
      ),
    );
    expect(completedRejection).toMatchObject({
      status: 409,
      reason: 'TASK_NOT_ASSIGNED',
    });

    expect(await activeAssignmentCount(task.id)).toBe(1);
  }, 60_000);

  it('never releases work held by another responsible user', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.adminAId,
      teamId: testFixture.teamAId,
      suffix: 'TEAM-FOREIGN-RESPONSIBLE',
    });

    await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberAId),
      task.publicId,
    );

    // The Team Admin can read the Task but is not its responsible user.
    const rejection = await rejectRelease(
      requireService().releaseTask(
        adminViewer(testFixture, testFixture.adminAId),
        task.publicId,
      ),
    );
    expect(rejection).toMatchObject({
      status: 403,
      code: TASK_ERROR_CODE.TASK_NOT_RESPONSIBLE,
    });

    // A Member outside the assignment cannot read it at all.
    const masked = await rejectRelease(
      requireService().releaseTask(
        memberViewer(testFixture, testFixture.memberBId),
        task.publicId,
      ),
    );
    expect(masked).toMatchObject({
      status: 404,
      code: TASK_ERROR_CODE.TASK_NOT_FOUND,
    });

    expect(await activeAssignmentCount(task.id)).toBe(1);
  }, 60_000);

  it('does not allow a second release to duplicate any side effect', async () => {
    const testFixture = requireFixture();
    const globalTask = await createTask({
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.chiefId,
      suffix: 'GLOBAL-REPEAT',
    });
    await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberAId),
      globalTask.publicId,
    );
    await requireService().releaseTask(
      memberViewer(testFixture, testFixture.memberAId),
      globalTask.publicId,
    );

    const globalBefore = await sideEffectCounts(globalTask.id);
    const globalRepeat = await rejectRelease(
      requireService().releaseTask(
        memberViewer(testFixture, testFixture.memberAId),
        globalTask.publicId,
      ),
    );
    // A GLOBAL Task stays organization-readable, so the caller is told they are
    // no longer responsible rather than receiving a misleading not-found.
    expect(globalRepeat).toMatchObject({
      status: 403,
      code: TASK_ERROR_CODE.TASK_NOT_RESPONSIBLE,
    });
    expect(await sideEffectCounts(globalTask.id)).toEqual(globalBefore);

    const teamTask = await createTask({
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.adminAId,
      teamId: testFixture.teamAId,
      suffix: 'TEAM-REPEAT',
    });
    await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberAId),
      teamTask.publicId,
    );
    await requireService().releaseTask(
      memberViewer(testFixture, testFixture.memberAId),
      teamTask.publicId,
    );

    const teamBefore = await sideEffectCounts(teamTask.id);
    const teamRepeat = await rejectRelease(
      requireService().releaseTask(
        memberViewer(testFixture, testFixture.memberAId),
        teamTask.publicId,
      ),
    );
    // The former Member lost narrow read access to the TEAM Task.
    expect(teamRepeat).toMatchObject({
      status: 404,
      code: TASK_ERROR_CODE.TASK_NOT_FOUND,
    });
    expect(await sideEffectCounts(teamTask.id)).toEqual(teamBefore);
  }, 60_000);

  it('applies exactly one release under two simultaneous requests', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.chiefId,
      suffix: 'GLOBAL-DOUBLE',
    });
    const viewer = memberViewer(testFixture, testFixture.memberAId);
    await requireService().claimTask(viewer, task.publicId);

    const results = await Promise.allSettled([
      requireService().releaseTask(viewer, task.publicId),
      requireService().releaseTask(viewer, task.publicId),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    if (rejected?.status !== 'rejected') {
      throw new Error('Expected one release to be rejected.');
    }
    const reason = rejected.reason as {
      getStatus: () => number;
      getResponse: () => { code?: string };
    };
    expect([403, 409]).toContain(reason.getStatus());
    expect([
      TASK_ERROR_CODE.TASK_NOT_RESPONSIBLE,
      TASK_ERROR_CODE.TASK_RELEASE_CONFLICT,
      'CONCURRENT_MODIFICATION',
    ]).toContain(reason.getResponse().code);

    const counts = await sideEffectCounts(task.id);
    expect(counts.releaseHistory).toBe(1);
    expect(counts.releaseActivity).toBe(1);
    expect(counts.releaseNotifications).toBe(1);
    expect(await activeAssignmentCount(task.id)).toBe(0);

    const stored = await requirePrisma().task.findUniqueOrThrow({
      where: { id: task.id },
      select: { status: true },
    });
    expect(stored.status).toBe(TaskStatus.PENDING);
  }, 120_000);

  it('cannot corrupt state when release races a start', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.chiefId,
      suffix: 'GLOBAL-RELEASE-VS-START',
    });
    const viewer = memberViewer(testFixture, testFixture.memberAId);
    await requireService().claimTask(viewer, task.publicId);

    const results = await Promise.allSettled([
      requireService().releaseTask(viewer, task.publicId),
      requireService().startTask(viewer, task.publicId),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);

    const stored = await requirePrisma().task.findUniqueOrThrow({
      where: { id: task.id },
      select: {
        status: true,
        startedAt: true,
        assignments: { where: { unassignedAt: null }, select: { id: true } },
      },
    });

    if (stored.status === TaskStatus.PENDING) {
      expect(stored.startedAt).toBeNull();
      expect(stored.assignments).toHaveLength(0);
    } else {
      expect(stored.status).toBe(TaskStatus.IN_PROGRESS);
      expect(stored.startedAt).not.toBeNull();
      expect(stored.assignments).toHaveLength(1);
    }
  }, 120_000);

  it('cannot corrupt state when release races a reassignment', async () => {
    const testFixture = requireFixture();
    const task = await createTask({
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.chiefId,
      suffix: 'GLOBAL-RELEASE-VS-ASSIGN',
    });
    const viewer = memberViewer(testFixture, testFixture.memberAId);
    await requireService().claimTask(viewer, task.publicId);

    const results = await Promise.allSettled([
      requireService().releaseTask(viewer, task.publicId),
      requireService().assignTask(chiefViewer(testFixture), task.publicId, {
        responsibleUserId: await publicIdOf(testFixture.memberBId),
      }),
    ]);

    const active = await requirePrisma().taskAssignment.findMany({
      where: { taskId: task.id, unassignedAt: null },
      select: { responsibleUserId: true },
    });
    expect(active.length).toBeLessThanOrEqual(1);

    const stored = await requirePrisma().task.findUniqueOrThrow({
      where: { id: task.id },
      select: { status: true, allowSelfClaim: true },
    });

    const released = results[0]?.status === 'fulfilled';
    const assigned = results[1]?.status === 'fulfilled';
    expect(released || assigned).toBe(true);

    if (active.length === 0) {
      expect(stored.status).toBe(TaskStatus.PENDING);
    } else {
      expect(stored.status).toBe(TaskStatus.ASSIGNED);
    }
  }, 120_000);

  it('removes narrow TEAM access and re-opens the Team Open Claim pool', async () => {
    const testFixture = requireFixture();

    const teamTask = await createTask({
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.adminAId,
      teamId: testFixture.teamAId,
      suffix: 'TEAM-ACCESS',
      completionNote: 'internal team note',
    });
    await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberAId),
      teamTask.publicId,
    );
    await requireService().releaseTask(
      memberViewer(testFixture, testFixture.memberAId),
      teamTask.publicId,
    );

    // Narrow access is gone: the releaser is no longer responsible, so a
    // fail-closed read cannot reach it.
    const narrowAccess = await rejectRead(
      requireService().getTask(
        memberViewer(testFixture, testFixture.memberAId),
        teamTask.publicId,
        'NARROW',
      ),
    );
    expect(narrowAccess).toMatchObject({
      status: 404,
      code: TASK_ERROR_CODE.TASK_NOT_FOUND,
    });

    // Stage B-R1: the released Task returns to the Team's Open Claim pool, so a
    // current Team Member can discover it again through the reduced projection.
    const discoverable = await requireService().getTask(
      memberViewer(testFixture, testFixture.memberAId),
      teamTask.publicId,
      'ORGANIZATION',
    );
    expect(discoverable).toMatchObject({
      id: teamTask.publicId,
      status: TaskStatus.PENDING,
      scope: TaskScope.TEAM,
      responsible: null,
      allowSelfClaim: true,
    });
    expect(discoverable.completionNote).toBeNull();
    expect(discoverable.owner.employeeId).toBeNull();

    const globalTask = await createTask({
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.chiefId,
      suffix: 'GLOBAL-REDACTION',
      completionNote: 'internal completion note',
    });
    await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberAId),
      globalTask.publicId,
    );
    await requireService().releaseTask(
      memberViewer(testFixture, testFixture.memberAId),
      globalTask.publicId,
    );

    const visible = await requireService().getTask(
      memberViewer(testFixture, testFixture.memberCId),
      globalTask.publicId,
      'ORGANIZATION',
    );
    expect(visible).toMatchObject({
      status: TaskStatus.PENDING,
      responsible: null,
    });
    // Organization-only Global redaction still applies after release.
    expect(visible.completionNote).toBeNull();
    expect(visible.owner.employeeId).toBeNull();
  }, 60_000);

  it('keeps claim provenance reliable across every approved assignment writer', async () => {
    const testFixture = requireFixture();

    const claimedGlobal = await createTask({
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.chiefId,
      suffix: 'PROVENANCE-CLAIM',
    });
    await requireService().claimTask(
      memberViewer(testFixture, testFixture.memberAId),
      claimedGlobal.publicId,
    );
    expect(await allowSelfClaimOf(claimedGlobal.id)).toBe(true);

    const assignedGlobal = await createTask({
      scope: TaskScope.GLOBAL,
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      createdById: testFixture.chiefId,
      suffix: 'PROVENANCE-ASSIGN',
    });
    await requireService().assignTask(
      chiefViewer(testFixture),
      assignedGlobal.publicId,
      { responsibleUserId: await publicIdOf(testFixture.memberAId) },
    );
    expect(await allowSelfClaimOf(assignedGlobal.id)).toBe(false);

    const assignedTeam = await createTask({
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      allowSelfClaim: false,
      createdById: testFixture.adminAId,
      teamId: testFixture.teamAId,
      suffix: 'PROVENANCE-TEAM',
    });
    await requireService().assignTask(
      adminViewer(testFixture, testFixture.adminAId),
      assignedTeam.publicId,
      { responsibleUserId: await publicIdOf(testFixture.memberBId) },
    );
    expect(await allowSelfClaimOf(assignedTeam.id)).toBe(false);
  }, 60_000);

  function requireFixture(): Fixture {
    if (!fixture) throw new Error('Fixture was not initialized');
    return fixture;
  }

  function requireService(): TaskService {
    if (!service) throw new Error('Service was not initialized');
    return service;
  }

  function requirePrisma(): PrismaClient {
    if (!prisma) throw new Error('Prisma was not initialized');
    return prisma;
  }

  async function createTask(input: {
    suffix: string;
    scope: TaskScope;
    status: TaskStatus;
    createdById: string;
    teamId?: string;
    allowSelfClaim?: boolean;
    completionMode?: TaskCompletionMode;
    recurrenceId?: string;
    completionNote?: string;
  }) {
    const testFixture = requireFixture();
    return requirePrisma().task.create({
      data: {
        referenceCode: `B4-${testFixture.prefix}-${input.suffix}`,
        title: `B4 ${input.suffix}`,
        status: input.status,
        scope: input.scope,
        teamId: input.teamId ?? null,
        createdById: input.createdById,
        allowSelfClaim: input.allowSelfClaim ?? false,
        completionMode: input.completionMode ?? TaskCompletionMode.DIRECT,
        recurrenceId: input.recurrenceId ?? null,
        completionNote: input.completionNote ?? null,
        priority: TaskPriority.MEDIUM,
      },
      select: { id: true, publicId: true },
    });
  }

  async function assignDirectly(
    taskId: string,
    responsibleUserId: string,
    assignedById: string,
  ) {
    await requirePrisma().taskAssignment.create({
      data: { taskId, responsibleUserId, assignedById },
    });
  }

  async function publicIdOf(userId: string): Promise<string> {
    const user = await requirePrisma().user.findUniqueOrThrow({
      where: { id: userId },
      select: { publicId: true },
    });
    return user.publicId;
  }

  async function activeAssignmentCount(taskId: string): Promise<number> {
    return requirePrisma().taskAssignment.count({
      where: { taskId, unassignedAt: null },
    });
  }

  async function allowSelfClaimOf(taskId: string): Promise<boolean> {
    const task = await requirePrisma().task.findUniqueOrThrow({
      where: { id: taskId },
      select: { allowSelfClaim: true },
    });
    return task.allowSelfClaim;
  }

  async function sideEffectCounts(taskId: string) {
    const client = requirePrisma();
    const [releaseHistory, releaseActivity, releaseNotifications] =
      await Promise.all([
        client.taskStatusHistory.count({
          where: { taskId, notes: 'Task released.' },
        }),
        client.activityLog.count({
          where: { action: TASK_ACTIVITY.TASK_RELEASED, entityId: taskId },
        }),
        client.notification.count({
          where: { type: 'TASK_RELEASED', targetId: taskId },
        }),
      ]);
    return { releaseHistory, releaseActivity, releaseNotifications };
  }
});

function memberViewer(testFixture: Fixture, userId: string): OperixViewer {
  return {
    userId,
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
    scope: { type: 'MEMBER', teamId: testFixture.teamAId },
  };
}

function adminViewer(testFixture: Fixture, userId: string): OperixViewer {
  return {
    userId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'ADMIN', teamIds: [testFixture.teamAId] },
  };
}

function chiefViewer(testFixture: Fixture): OperixViewer {
  return {
    userId: testFixture.chiefId,
    role: UserRole.SUPER_ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'GLOBAL' },
  };
}

async function rejectRelease(promise: Promise<unknown>): Promise<Rejection> {
  try {
    await promise;
  } catch (error) {
    const exception = error as {
      getStatus: () => number;
      getResponse: () => { code?: string; details?: { reason?: string } };
    };
    const response = exception.getResponse();
    return {
      status: exception.getStatus(),
      code: response.code,
      reason: response.details?.reason,
    };
  }
  throw new Error('Expected the release to be rejected.');
}

async function rejectRead(promise: Promise<unknown>): Promise<Rejection> {
  return rejectRelease(promise);
}

async function createFixture(client: PrismaClient): Promise<Fixture> {
  const prefix = `task-release-${randomUUID()}`;
  const chiefId = `${prefix}-chief`;
  const adminAId = `${prefix}-admin-a`;
  const adminBId = `${prefix}-admin-b`;
  const memberAId = `${prefix}-member-a`;
  const memberBId = `${prefix}-member-b`;
  const memberCId = `${prefix}-member-c`;
  const userIds = [
    chiefId,
    adminAId,
    adminBId,
    memberAId,
    memberBId,
    memberCId,
  ];

  await client.user.createMany({
    data: [
      {
        id: chiefId,
        name: chiefId,
        email: `${chiefId}@operix.test`,
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
        createdAt: new Date('2020-01-01T00:00:00.000Z'),
      },
      {
        id: adminAId,
        name: adminAId,
        email: `${adminAId}@operix.test`,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        id: adminBId,
        name: adminBId,
        email: `${adminBId}@operix.test`,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        id: memberAId,
        name: memberAId,
        email: `${memberAId}@operix.test`,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
      {
        id: memberBId,
        name: memberBId,
        email: `${memberBId}@operix.test`,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
      {
        id: memberCId,
        name: memberCId,
        email: `${memberCId}@operix.test`,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
    ],
  });

  const teamA = await client.team.create({
    data: {
      name: `Release Team A ${prefix}`,
      adminId: adminAId,
      members: {
        create: [
          { memberId: memberAId },
          { memberId: memberBId },
          { memberId: memberCId },
        ],
      },
    },
    select: { id: true },
  });
  const teamB = await client.team.create({
    data: { name: `Release Team B ${prefix}`, adminId: adminBId },
    select: { id: true },
  });

  return {
    prefix,
    chiefId,
    adminAId,
    adminBId,
    memberAId,
    memberBId,
    memberCId,
    teamAId: teamA.id,
    teamBId: teamB.id,
    userIds,
  };
}

async function cleanup(client: PrismaClient): Promise<void> {
  const users = await client.user.findMany({
    where: { id: { startsWith: 'task-release-' } },
    select: { id: true },
  });
  const userIds = users.map(({ id }) => id);
  if (userIds.length === 0) return;

  const teams = await client.team.findMany({
    where: { adminId: { in: userIds } },
    select: { id: true },
  });
  const teamIds = teams.map(({ id }) => id);
  const tasks = await client.task.findMany({
    where: { createdById: { in: userIds } },
    select: { id: true },
  });
  const taskIds = tasks.map(({ id }) => id);
  const recurrences = await client.taskRecurrence.findMany({
    where: { createdById: { in: userIds } },
    select: { id: true },
  });
  const recurrenceIds = recurrences.map(({ id }) => id);

  await client.notification.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { receiverId: { in: userIds } }],
    },
  });
  await client.activityLog.deleteMany({
    where: {
      OR: [
        { actorId: { in: userIds } },
        { entityId: { in: [...taskIds, ...recurrenceIds] } },
      ],
    },
  });
  await client.taskStatusHistory.deleteMany({
    where: {
      OR: [{ taskId: { in: taskIds } }, { changedById: { in: userIds } }],
    },
  });
  await client.taskAssignment.deleteMany({
    where: {
      OR: [{ taskId: { in: taskIds } }, { responsibleUserId: { in: userIds } }],
    },
  });
  await client.task.deleteMany({ where: { id: { in: taskIds } } });
  await client.taskBatch.deleteMany({
    where: { createdById: { in: userIds } },
  });
  await client.taskBatchRecurrence.deleteMany({
    where: { createdById: { in: userIds } },
  });
  await client.taskRecurrence.deleteMany({
    where: { id: { in: recurrenceIds } },
  });
  await client.teamMember.deleteMany({ where: { teamId: { in: teamIds } } });
  await client.team.deleteMany({ where: { id: { in: teamIds } } });
  await client.user.deleteMany({ where: { id: { in: userIds } } });
}
