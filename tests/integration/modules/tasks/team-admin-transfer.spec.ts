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
import { TASK_ERROR_CODE } from '../../../../src/modules/task/task.constant';
import { TaskAttachmentService } from '../../../../src/modules/task/task-attachment.service';
import { TaskRecurrenceService } from '../../../../src/modules/task/task-recurrence.service';
import { TaskService } from '../../../../src/modules/task/task.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import type { FileStorageService } from '../../../../src/shared/file-storage/file-storage.service';
import type { MailService } from '../../../../src/shared/mail/mail.service';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

interface Fixture {
  prefix: string;
  superAdminId: string;
  adminAId: string;
  adminBId: string;
  adminCId: string;
  memberA1Id: string;
  memberA2Id: string;
  teamAId: string;
  teamBId: string;
  teamCId: string;
  taskPublicId: string;
  taskId: string;
  memberA1PublicId: string;
  memberA2PublicId: string;
  recurrencePublicId: string;
  recurrenceId: string;
  attachmentPublicId: string;
  userIds: string[];
}

interface Services {
  tasks: TaskService;
  attachments: TaskAttachmentService;
  recurrences: TaskRecurrenceService;
}

describe('Team Admin transfer authority', () => {
  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;
  let services: Services | undefined;

  beforeAll(async () => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
    await cleanupFixtures(prisma);
  }, 60_000);

  beforeEach(async () => {
    const client = requirePrisma(prisma);
    fixture = await createFixture(client);
    services = createServices(client);
  }, 60_000);

  afterEach(async () => {
    if (!prisma) return;
    await cleanupFixtures(prisma);
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
  }, 60_000);

  it('lets the current Team Admin run every administrative mutation', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);
    const viewer = await adminViewer(client, testFixture.adminAId);

    await expect(
      testServices.tasks.updateTask(viewer, testFixture.taskPublicId, {
        title: 'Updated by current Team Admin',
      }),
    ).resolves.toMatchObject({ title: 'Updated by current Team Admin' });

    await expect(
      testServices.tasks.assignTask(viewer, testFixture.taskPublicId, {
        responsibleUserId: testFixture.memberA2PublicId,
      }),
    ).resolves.toMatchObject({ status: TaskStatus.ASSIGNED });

    await expect(
      testServices.attachments.uploadTaskAttachments(
        viewer,
        testFixture.taskPublicId,
        [attachmentFile()],
      ),
    ).resolves.toHaveLength(1);

    await expect(
      testServices.attachments.deleteTaskAttachment(
        viewer,
        testFixture.taskPublicId,
        testFixture.attachmentPublicId,
      ),
    ).resolves.toEqual({ id: testFixture.attachmentPublicId });

    await expect(
      testServices.recurrences.updateRecurrence(
        viewer,
        testFixture.recurrencePublicId,
        { isActive: false },
      ),
    ).resolves.toMatchObject({ isActive: false });

    const task = await client.task.findUniqueOrThrow({
      where: { publicId: testFixture.taskPublicId },
      select: {
        title: true,
        allowSelfClaim: true,
        createdById: true,
        status: true,
      },
    });
    expect(task.title).toBe('Updated by current Team Admin');
    expect(task.createdById).toBe(testFixture.adminAId);
  }, 60_000);

  it('revokes every mutation from the former Team Admin immediately after transfer', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);
    // Resolved before the transfer, so this viewer keeps the pre-transfer Team
    // scope. It proves the in-transaction authority check, not the snapshot.
    const staleScopeViewer = await adminViewer(client, testFixture.adminAId);

    await transferTeamAdmin(client, testFixture.teamAId, testFixture.adminBId);
    const previousAdmin = await adminViewer(client, testFixture.adminAId);
    const nextAdmin = await adminViewer(client, testFixture.adminBId);
    const before = await snapshot(client, testFixture);

    await expectNotFound(
      testServices.tasks.updateTask(previousAdmin, testFixture.taskPublicId, {
        title: 'Former admin edit',
      }),
    );
    await expectNotFound(
      testServices.tasks.assignTask(previousAdmin, testFixture.taskPublicId, {
        responsibleUserId: testFixture.memberA2PublicId,
      }),
    );
    await expectNotFound(
      testServices.tasks.updateSelfClaim(
        previousAdmin,
        testFixture.taskPublicId,
        true,
      ),
    );
    await expectNotFound(
      testServices.attachments.uploadTaskAttachments(
        previousAdmin,
        testFixture.taskPublicId,
        [attachmentFile()],
      ),
    );
    await expectNotFound(
      testServices.attachments.deleteTaskAttachment(
        previousAdmin,
        testFixture.taskPublicId,
        testFixture.attachmentPublicId,
      ),
    );
    await expectRecurrenceNotFound(
      testServices.recurrences.updateRecurrence(
        previousAdmin,
        testFixture.recurrencePublicId,
        { isActive: false },
      ),
    );

    expect(await snapshot(client, testFixture)).toEqual(before);

    // The read path is already privacy-safe; the failure must match a missing id.
    await expectNotFound(
      testServices.tasks.getTask(previousAdmin, testFixture.taskPublicId),
    );

    // A stale authorization scope snapshot must not widen authority: the
    // decision is re-evaluated from Team.adminId inside the transaction.
    await expectForbidden(
      testServices.tasks.updateTask(
        staleScopeViewer,
        testFixture.taskPublicId,
        {
          title: 'Stale scope edit',
        },
      ),
    );
    expect(await snapshot(client, testFixture)).toEqual(before);

    // The newly appointed Team Admin owns the Team from now on.
    await expect(
      testServices.tasks.updateTask(nextAdmin, testFixture.taskPublicId, {
        title: 'Updated by new Team Admin',
      }),
    ).resolves.toMatchObject({ title: 'Updated by new Team Admin' });
  }, 60_000);

  it('grants the newly appointed Team Admin full management of existing Team Tasks', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);
    const preTransferAdmin = await adminViewer(client, testFixture.adminBId);
    expect(preTransferAdmin.scope).toEqual({
      type: 'ADMIN',
      teamIds: [testFixture.teamBId],
    });

    await transferTeamAdmin(client, testFixture.teamAId, testFixture.adminBId);
    const appointedAdmin = await adminViewer(client, testFixture.adminBId);

    await expect(
      testServices.tasks.assignTask(appointedAdmin, testFixture.taskPublicId, {
        responsibleUserId: testFixture.memberA1PublicId,
      }),
    ).resolves.toMatchObject({ status: TaskStatus.ASSIGNED });

    await expect(
      testServices.attachments.uploadTaskAttachments(
        appointedAdmin,
        testFixture.taskPublicId,
        [attachmentFile()],
      ),
    ).resolves.toHaveLength(1);

    await expect(
      testServices.recurrences.updateRecurrence(
        appointedAdmin,
        testFixture.recurrencePublicId,
        { isActive: false },
      ),
    ).resolves.toMatchObject({ isActive: false });

    const task = await client.task.findUniqueOrThrow({
      where: { publicId: testFixture.taskPublicId },
      select: { createdById: true, teamId: true, assignments: true },
    });
    // Immutable ownership and the Team attribution are never rewritten.
    expect(task.createdById).toBe(testFixture.adminAId);
    expect(task.teamId).toBe(testFixture.teamAId);
    expect(task.assignments).toHaveLength(1);
    expect(task.assignments[0]).toMatchObject({
      responsibleUserId: testFixture.memberA1Id,
      assignedById: testFixture.adminBId,
    });
  }, 60_000);

  it('refuses a foreign Admin and writes nothing', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);
    const foreignAdmin = await adminViewer(client, testFixture.adminCId);
    const before = await snapshot(client, testFixture);

    await expectNotFound(
      testServices.tasks.updateTask(foreignAdmin, testFixture.taskPublicId, {
        title: 'Foreign edit',
      }),
    );
    await expectNotFound(
      testServices.tasks.assignTask(foreignAdmin, testFixture.taskPublicId, {
        responsibleUserId: testFixture.memberA2PublicId,
      }),
    );
    await expectNotFound(
      testServices.tasks.updateSelfClaim(
        foreignAdmin,
        testFixture.taskPublicId,
        true,
      ),
    );
    await expectNotFound(
      testServices.attachments.uploadTaskAttachments(
        foreignAdmin,
        testFixture.taskPublicId,
        [attachmentFile()],
      ),
    );
    await expectNotFound(
      testServices.attachments.deleteTaskAttachment(
        foreignAdmin,
        testFixture.taskPublicId,
        testFixture.attachmentPublicId,
      ),
    );
    await expectRecurrenceNotFound(
      testServices.recurrences.updateRecurrence(
        foreignAdmin,
        testFixture.recurrencePublicId,
        { isActive: false },
      ),
    );

    expect(await snapshot(client, testFixture)).toEqual(before);
  }, 60_000);

  it('keeps the Super Admin override when the Team has no active Admin', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);
    const superAdmin = superAdminViewer(testFixture);

    await client.user.update({
      where: { id: testFixture.adminAId },
      data: { status: UserStatus.SUSPENDED },
    });
    const before = await snapshot(client, testFixture);

    await expectNotFound(
      testServices.tasks.updateTask(
        await adminViewer(client, testFixture.adminBId),
        testFixture.taskPublicId,
        { title: 'Peer admin edit' },
      ),
    );
    await expectRecurrenceNotFound(
      testServices.recurrences.updateRecurrence(
        await adminViewer(client, testFixture.adminBId),
        testFixture.recurrencePublicId,
        { isActive: false },
      ),
    );
    expect(await snapshot(client, testFixture)).toEqual(before);

    await expect(
      testServices.tasks.updateTask(superAdmin, testFixture.taskPublicId, {
        title: 'Super Admin repair',
      }),
    ).resolves.toMatchObject({ title: 'Super Admin repair' });
    await expect(
      testServices.recurrences.updateRecurrence(
        superAdmin,
        testFixture.recurrencePublicId,
        { isActive: false },
      ),
    ).resolves.toMatchObject({ isActive: false });
  }, 60_000);

  it('preserves responsible Member attachment rights and own-upload deletion', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);
    const responsible = memberViewer(testFixture, testFixture.memberA1Id);

    await testServices.tasks.assignTask(
      await adminViewer(client, testFixture.adminAId),
      testFixture.taskPublicId,
      { responsibleUserId: testFixture.memberA1PublicId },
    );

    await expect(
      testServices.attachments.uploadTaskAttachments(
        responsible,
        testFixture.taskPublicId,
        [attachmentFile()],
      ),
    ).resolves.toHaveLength(1);

    const memberAttachment = await client.taskAttachment.findFirstOrThrow({
      where: {
        taskId: testFixture.taskId,
        file: { uploadedById: testFixture.memberA1Id },
      },
      select: { publicId: true },
    });
    await expect(
      testServices.attachments.deleteTaskAttachment(
        responsible,
        testFixture.taskPublicId,
        memberAttachment.publicId,
      ),
    ).resolves.toEqual({ id: memberAttachment.publicId });

    // The predecessor Admin's upload is not the Member's to remove.
    await expectForbidden(
      testServices.attachments.deleteTaskAttachment(
        responsible,
        testFixture.taskPublicId,
        testFixture.attachmentPublicId,
      ),
    );

    // A responsible Member never gains administrative authority.
    await expectForbidden(
      testServices.tasks.assignTask(responsible, testFixture.taskPublicId, {
        responsibleUserId: testFixture.memberA2PublicId,
      }),
    );
  }, 60_000);

  it('keeps Teamless INDIVIDUAL behaviour unchanged', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);

    const teamless = await client.task.create({
      data: {
        referenceCode: `${testFixture.prefix}-INDIVIDUAL`,
        title: 'Teamless individual task',
        scope: TaskScope.INDIVIDUAL,
        status: TaskStatus.PENDING,
        completionMode: TaskCompletionMode.DIRECT,
        createdById: testFixture.superAdminId,
        teamId: null,
        assignments: {
          create: [
            {
              responsibleUserId: testFixture.adminAId,
              assignedById: testFixture.superAdminId,
            },
          ],
        },
      },
      select: { publicId: true },
    });

    // The responsible Admin keeps the INDIVIDUAL attachment right.
    await expect(
      testServices.attachments.uploadTaskAttachments(
        await adminViewer(client, testFixture.adminAId),
        teamless.publicId,
        [attachmentFile()],
      ),
    ).resolves.toHaveLength(1);

    // An unrelated Admin has no Teamless authority and no read scope.
    await expectNotFound(
      testServices.attachments.uploadTaskAttachments(
        await adminViewer(client, testFixture.adminBId),
        teamless.publicId,
        [attachmentFile()],
      ),
    );
    await expectForbidden(
      testServices.tasks.updateTask(
        await adminViewer(client, testFixture.adminAId),
        teamless.publicId,
        { title: 'Responsible admin edit' },
      ),
    );
  }, 60_000);

  it('serializes concurrent stale-scope writes against the new Team Admin', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);
    // Captured before the transfer so both stale writers pass the read gate and
    // are stopped only by the in-transaction Team authority check.
    const staleAdmin = await adminViewer(client, testFixture.adminAId);

    await transferTeamAdmin(client, testFixture.teamAId, testFixture.adminBId);
    const nextAdmin = await adminViewer(client, testFixture.adminBId);

    const results = await Promise.allSettled([
      testServices.tasks.updateTask(staleAdmin, testFixture.taskPublicId, {
        title: 'Concurrent former edit 1',
      }),
      testServices.tasks.updateTask(staleAdmin, testFixture.taskPublicId, {
        title: 'Concurrent former edit 2',
      }),
      testServices.tasks.updateTask(nextAdmin, testFixture.taskPublicId, {
        title: 'Concurrent new edit',
      }),
    ]);

    expect(results[0]?.status).toBe('rejected');
    expect(results[1]?.status).toBe('rejected');
    expect(results[2]?.status).toBe('fulfilled');

    for (const rejected of results.slice(0, 2)) {
      const error = (rejected as PromiseRejectedResult).reason as {
        getStatus: () => number;
      };
      expect(error.getStatus()).toBe(403);
    }

    const task = await client.task.findUniqueOrThrow({
      where: { publicId: testFixture.taskPublicId },
      select: { title: true, createdById: true },
    });
    expect(task.title).toBe('Concurrent new edit');
    expect(task.createdById).toBe(testFixture.adminAId);
  }, 60_000);

  it('creates no partial mutation when a reassignment is refused', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const testServices = requireServices(services);
    const foreignAdmin = await adminViewer(client, testFixture.adminCId);

    await expectNotFound(
      testServices.tasks.assignTask(foreignAdmin, testFixture.taskPublicId, {
        responsibleUserId: testFixture.memberA2PublicId,
      }),
    );

    const [assignments, history, activity] = await Promise.all([
      client.taskAssignment.count({ where: { taskId: testFixture.taskId } }),
      client.taskStatusHistory.count({
        where: { taskId: testFixture.taskId },
      }),
      client.activityLog.count({ where: { entityId: testFixture.taskId } }),
    ]);
    expect(assignments).toBe(0);
    expect(history).toBe(0);
    expect(activity).toBe(0);
  }, 60_000);
});

function createServices(client: PrismaClient): Services {
  const mail = {
    sendTaskAssignedEmail: () => Promise.resolve(),
  } as unknown as MailService;
  const storage = {
    validateFiles: (files: Express.Multer.File[] | undefined) =>
      Promise.resolve(
        (files ?? []).map((file) => ({
          originalName: file.originalname,
          mimeType: file.mimetype,
          sizeBytes: file.size,
        })),
      ),
    uploadValidatedFiles: (
      files: { originalName: string; mimeType: string; sizeBytes: number }[],
    ) =>
      Promise.resolve(
        files.map((file, index) => ({
          ...file,
          storageKey: `a3-test/${randomUUID()}-${index}`,
        })),
      ),
    assertEnabled: () => undefined,
    destroy: () => Promise.resolve(),
    destroyUploadedBestEffort: () => Promise.resolve(),
  } as unknown as FileStorageService;

  return {
    tasks: new TaskService(client as unknown as PrismaService, mail),
    attachments: new TaskAttachmentService(
      client as unknown as PrismaService,
      storage,
    ),
    recurrences: new TaskRecurrenceService(
      client as unknown as PrismaService,
      mail,
      { get: () => 'Asia/Dhaka' } as never,
    ),
  };
}

async function createFixture(client: PrismaClient): Promise<Fixture> {
  const prefix = `team-admin-transfer-${randomUUID()}`;
  const superAdminId = `${prefix}-super-admin`;
  const adminAId = `${prefix}-admin-a`;
  const adminBId = `${prefix}-admin-b`;
  const adminCId = `${prefix}-admin-c`;
  const memberA1Id = `${prefix}-member-a1`;
  const memberA2Id = `${prefix}-member-a2`;
  const userIds = [
    superAdminId,
    adminAId,
    adminBId,
    adminCId,
    memberA1Id,
    memberA2Id,
  ];

  await client.user.createMany({
    data: [
      user(superAdminId, UserRole.SUPER_ADMIN),
      user(adminAId, UserRole.ADMIN),
      user(adminBId, UserRole.ADMIN),
      user(adminCId, UserRole.ADMIN),
      user(memberA1Id, UserRole.MEMBER),
      user(memberA2Id, UserRole.MEMBER),
    ],
  });
  const users = await client.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, publicId: true },
  });
  const publicIds = new Map(users.map((entry) => [entry.id, entry.publicId]));

  const teamA = await client.team.create({
    data: {
      id: `${prefix}-team-a`,
      name: `Transfer A ${prefix}`,
      adminId: adminAId,
      members: { create: [{ memberId: memberA1Id }, { memberId: memberA2Id }] },
    },
    select: { id: true, publicId: true },
  });
  const teamB = await client.team.create({
    data: {
      id: `${prefix}-team-b`,
      name: `Transfer B ${prefix}`,
      adminId: adminBId,
    },
    select: { id: true },
  });
  const teamC = await client.team.create({
    data: {
      id: `${prefix}-team-c`,
      name: `Transfer C ${prefix}`,
      adminId: adminCId,
    },
    select: { id: true },
  });

  const task = await client.task.create({
    data: {
      referenceCode: `${prefix}-TASK`,
      title: 'Transfer probe task',
      scope: TaskScope.TEAM,
      status: TaskStatus.PENDING,
      priority: TaskPriority.MEDIUM,
      completionMode: TaskCompletionMode.DIRECT,
      teamId: teamA.id,
      createdById: adminAId,
    },
    select: { id: true, publicId: true },
  });

  const file = await client.fileAsset.create({
    data: {
      originalName: 'owner-file.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 128,
      storageKey: `${prefix}/owner-file.pdf`,
      uploadedById: adminAId,
    },
    select: { id: true },
  });
  const attachment = await client.taskAttachment.create({
    data: { taskId: task.id, fileId: file.id },
    select: { publicId: true },
  });

  const recurrence = await client.taskRecurrence.create({
    data: {
      frequency: TaskRecurrenceFrequency.MONTHLY,
      scope: TaskScope.TEAM,
      createdById: adminAId,
      defaultResponsibleUserId: memberA1Id,
      teamId: teamA.id,
      title: 'Transfer probe recurrence',
      anchorDueAt: new Date('2027-01-05T03:00:00.000Z'),
      anchorLocalDay: 5,
      anchorLocalTime: '09:00:00',
      nextOccurrenceAt: new Date('2027-01-05T03:00:00.000Z'),
    },
    select: { id: true, publicId: true },
  });

  return {
    prefix,
    superAdminId,
    adminAId,
    adminBId,
    adminCId,
    memberA1Id,
    memberA2Id,
    teamAId: teamA.id,
    teamBId: teamB.id,
    teamCId: teamC.id,
    taskId: task.id,
    taskPublicId: task.publicId,
    memberA1PublicId: publicIds.get(memberA1Id)!,
    memberA2PublicId: publicIds.get(memberA2Id)!,
    recurrenceId: recurrence.id,
    recurrencePublicId: recurrence.publicId,
    attachmentPublicId: attachment.publicId,
    userIds,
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

async function transferTeamAdmin(
  client: PrismaClient,
  teamId: string,
  adminId: string,
): Promise<void> {
  await client.team.update({ where: { id: teamId }, data: { adminId } });
}

async function snapshot(client: PrismaClient, fixtureValue: Fixture) {
  const [task, assignments, attachmentCount, recurrence, activity] =
    await Promise.all([
      client.task.findUniqueOrThrow({
        where: { id: fixtureValue.taskId },
        select: {
          title: true,
          status: true,
          allowSelfClaim: true,
          dueAt: true,
          createdById: true,
          teamId: true,
        },
      }),
      client.taskAssignment.findMany({
        where: { taskId: fixtureValue.taskId },
        select: { id: true, unassignedAt: true, responsibleUserId: true },
        orderBy: { id: 'asc' },
      }),
      client.taskAttachment.count({ where: { taskId: fixtureValue.taskId } }),
      client.taskRecurrence.findUniqueOrThrow({
        where: { id: fixtureValue.recurrenceId },
        select: { isActive: true, nextOccurrenceAt: true, frequency: true },
      }),
      client.activityLog.count({
        where: {
          OR: [
            {
              entityId: {
                in: [fixtureValue.taskId, fixtureValue.recurrenceId],
              },
            },
            { actorId: { in: fixtureValue.userIds } },
          ],
        },
      }),
    ]);

  return { task, assignments, attachmentCount, recurrence, activity };
}

async function cleanupFixtures(client: PrismaClient): Promise<void> {
  const users = await client.user.findMany({
    where: { id: { startsWith: 'team-admin-transfer-' } },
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
    where: {
      OR: [{ createdById: { in: userIds } }, { teamId: { in: teamIds } }],
    },
    select: { id: true },
  });
  const taskIds = tasks.map(({ id }) => id);
  const recurrences = await client.taskRecurrence.findMany({
    where: {
      OR: [{ createdById: { in: userIds } }, { teamId: { in: teamIds } }],
    },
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
  await client.task.deleteMany({ where: { id: { in: taskIds } } });
  await client.taskRecurrence.deleteMany({
    where: { id: { in: recurrenceIds } },
  });
  await client.fileAsset.deleteMany({
    where: { uploadedById: { in: userIds } },
  });
  await client.teamMember.deleteMany({
    where: {
      OR: [{ memberId: { in: userIds } }, { teamId: { in: teamIds } }],
    },
  });
  await client.team.deleteMany({ where: { id: { in: teamIds } } });
  await client.user.deleteMany({ where: { id: { in: userIds } } });
}

function attachmentFile(): Express.Multer.File {
  return {
    fieldname: 'files',
    originalname: 'member-note.txt',
    encoding: '7bit',
    mimetype: 'text/plain',
    size: 64,
    buffer: Buffer.from('note'),
    stream: null as never,
    destination: '',
    filename: '',
    path: '',
  };
}

function superAdminViewer(fixtureValue: Fixture): OperixViewer {
  return {
    userId: fixtureValue.superAdminId,
    role: UserRole.SUPER_ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'GLOBAL' },
  };
}

async function adminViewer(
  client: PrismaClient,
  userId: string,
): Promise<OperixViewer> {
  // Mirrors `AuthService.getViewer`: the Admin scope is the set of Teams whose
  // `adminId` currently equals this user, resolved at request time.
  const teams = await client.team.findMany({
    where: { adminId: userId },
    select: { id: true },
  });

  return {
    userId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'ADMIN', teamIds: teams.map((team) => team.id) },
  };
}

function memberViewer(fixtureValue: Fixture, userId: string): OperixViewer {
  return {
    userId,
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
    scope: { type: 'MEMBER', teamId: fixtureValue.teamAId },
  };
}

async function expectNotFound(operation: Promise<unknown>): Promise<void> {
  const error = await capture(operation);
  expect(error?.getStatus()).toBe(404);
  expect(error?.getResponse()).toMatchObject({
    code: TASK_ERROR_CODE.TASK_NOT_FOUND,
  });
}

async function expectRecurrenceNotFound(
  operation: Promise<unknown>,
): Promise<void> {
  const error = await capture(operation);
  expect(error?.getStatus()).toBe(404);
  expect(error?.getResponse()).toMatchObject({
    code: TASK_ERROR_CODE.TASK_RECURRENCE_NOT_FOUND,
  });
}

async function expectForbidden(operation: Promise<unknown>): Promise<void> {
  const error = await capture(operation);
  expect(error?.getStatus()).toBe(403);
  expect(error?.getResponse()).toMatchObject({ code: 'FORBIDDEN' });
}

async function capture(operation: Promise<unknown>): Promise<{
  getStatus: () => number;
  getResponse: () => Record<string, unknown>;
} | null> {
  try {
    await operation;
    return null;
  } catch (error: unknown) {
    return error as {
      getStatus: () => number;
      getResponse: () => Record<string, unknown>;
    };
  }
}

function requirePrisma(value: PrismaClient | undefined): PrismaClient {
  if (!value) throw new Error('Prisma test client was not initialized');
  return value;
}

function requireFixture(value: Fixture | undefined): Fixture {
  if (!value) throw new Error('Transfer fixture was not initialized');
  return value;
}

function requireServices(value: Services | undefined): Services {
  if (!value) throw new Error('Task services were not initialized');
  return value;
}
