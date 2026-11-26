import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { PrismaClient } from '../../../../generated/prisma/client';
import {
  TaskCompletionMode,
  TaskDistributionStatus,
  TaskPriority,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { PrismaService } from '../../../../src/database/prisma.service';
import { TaskAttachmentService } from '../../../../src/modules/task/task-attachment.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import type { FileStorageService } from '../../../../src/shared/file-storage/file-storage.service';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';

interface Fixture {
  prefix: string;
  chiefId: string;
  adminAId: string;
  adminBId: string;
  memberAId: string;
  userIds: string[];
  taskIds: string[];
  globals: {
    beforeSent: string;
    sent: string;
    locked: string;
    completed: string;
    foreignResponsible: string;
  };
  teamTask: string;
  individualTask: string;
  foreignAttachmentId: string;
  completedAttachmentId: string;
}

describe('Responsible Admin Global attachment parity', () => {
  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;
  let destroyCalls: string[] = [];

  beforeAll(async () => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
    fixture = await createFixture(prisma);
  }, 120_000);

  afterAll(async () => {
    if (prisma && fixture) {
      await prisma.taskAttachment.deleteMany({
        where: { taskId: { in: fixture.taskIds } },
      });
      await prisma.activityLog.deleteMany({
        where: { entityType: 'TASK', entityId: { in: fixture.taskIds } },
      });
      await prisma.task.deleteMany({ where: { id: { in: fixture.taskIds } } });
      await prisma.fileAsset.deleteMany({
        where: { uploadedById: { in: fixture.userIds } },
      });
      await prisma.team.deleteMany({
        where: { adminId: { in: fixture.userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: fixture.userIds } } });
    }
    await prisma?.$disconnect();
    await pool?.end();
  }, 120_000);

  function buildServices(): TaskAttachmentService {
    destroyCalls = [];
    const fileStorage = {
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
            storageKey: `b2-attachment/${randomUUID()}-${index}`,
          })),
        ),
      assertEnabled: () => undefined,
      destroy: (key: string) => {
        destroyCalls.push(key);
        return Promise.resolve();
      },
      destroyUploadedBestEffort: () => Promise.resolve(),
    } as unknown as FileStorageService;

    return new TaskAttachmentService(
      requirePrisma() as unknown as PrismaService,
      fileStorage,
    );
  }

  function viewer(role: UserRole, userId: string): OperixViewer {
    return {
      userId,
      role,
      status: UserStatus.ACTIVE,
      scope:
        role === UserRole.SUPER_ADMIN
          ? { type: 'GLOBAL' }
          : role === UserRole.ADMIN
            ? { type: 'ADMIN', teamIds: [] }
            : { type: 'MEMBER', teamId: null },
    };
  }

  function attachmentFile(): Express.Multer.File {
    return {
      originalname: 'evidence.pdf',
      mimetype: 'application/pdf',
      size: 42,
    } as Express.Multer.File;
  }

  it('lets the responsible Admin upload and delete their own Global attachment', async () => {
    const service = buildServices();
    const adminViewer = viewer(UserRole.ADMIN, fixture!.adminAId);

    const uploaded = await service.uploadTaskAttachments(
      adminViewer,
      fixture!.globals.beforeSent,
      [attachmentFile()],
    );
    expect(uploaded).toHaveLength(1);

    await expect(
      service.deleteTaskAttachment(
        adminViewer,
        fixture!.globals.beforeSent,
        uploaded[0]!.id,
      ),
    ).resolves.toEqual({ id: uploaded[0]!.id });
    expect(destroyCalls).toHaveLength(1);
  }, 60_000);

  it('refuses deleting another uploader Global attachment without touching rows or storage', async () => {
    const service = buildServices();
    const adminViewer = viewer(UserRole.ADMIN, fixture!.adminAId);
    const client = requirePrisma();

    const attachment = await client.taskAttachment.findFirstOrThrow({
      where: { publicId: fixture!.foreignAttachmentId },
      select: { id: true, fileId: true },
    });

    await expect(
      service.deleteTaskAttachment(
        adminViewer,
        fixture!.globals.sent,
        fixture!.foreignAttachmentId,
      ),
    ).rejects.toMatchObject({ status: 403 });

    expect(
      await client.taskAttachment.count({ where: { id: attachment.id } }),
    ).toBe(1);
    expect(
      await client.fileAsset.count({ where: { id: attachment.fileId } }),
    ).toBe(1);
    expect(destroyCalls).toHaveLength(0);
  }, 60_000);

  it('keeps the post-SENT exception for the responsible Admin', async () => {
    const service = buildServices();
    const adminViewer = viewer(UserRole.ADMIN, fixture!.adminAId);

    const uploaded = await service.uploadTaskAttachments(
      adminViewer,
      fixture!.globals.sent,
      [attachmentFile()],
    );
    expect(uploaded).toHaveLength(1);
    await expect(
      service.deleteTaskAttachment(
        adminViewer,
        fixture!.globals.sent,
        uploaded[0]!.id,
      ),
    ).resolves.toEqual({ id: uploaded[0]!.id });
  }, 60_000);

  it('locks the responsible Admin once the lifecycle window closes', async () => {
    const service = buildServices();
    const adminViewer = viewer(UserRole.ADMIN, fixture!.adminAId);

    await expect(
      service.uploadTaskAttachments(adminViewer, fixture!.globals.locked, [
        attachmentFile(),
      ]),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'TASK_ATTACHMENTS_NOT_EDITABLE' },
    });
    expect(
      await requirePrisma().taskAttachment.count({
        where: {
          taskId: {
            in: await taskIdsFor([fixture!.globals.locked]),
          },
        },
      }),
    ).toBe(0);
  }, 60_000);

  it('denies every mutation for the responsible Admin after COMPLETED', async () => {
    const service = buildServices();
    const adminViewer = viewer(UserRole.ADMIN, fixture!.adminAId);
    const client = requirePrisma();

    const attachment = await client.taskAttachment.findFirstOrThrow({
      where: { publicId: fixture!.completedAttachmentId },
      select: { id: true, fileId: true },
    });

    await expect(
      service.uploadTaskAttachments(adminViewer, fixture!.globals.completed, [
        attachmentFile(),
      ]),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'TASK_ATTACHMENTS_NOT_EDITABLE' },
    });

    await expect(
      service.deleteTaskAttachment(
        adminViewer,
        fixture!.globals.completed,
        fixture!.completedAttachmentId,
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'TASK_ATTACHMENTS_NOT_EDITABLE' },
    });

    expect(
      await client.taskAttachment.count({ where: { id: attachment.id } }),
    ).toBe(1);
    expect(
      await client.fileAsset.count({ where: { id: attachment.fileId } }),
    ).toBe(1);
    expect(destroyCalls).toHaveLength(0);

    const task = await client.task.findUniqueOrThrow({
      where: { publicId: fixture!.globals.completed },
      select: { status: true },
    });
    expect(task.status).toBe(TaskStatus.COMPLETED);
  }, 60_000);

  it('denies a non-responsible Admin on a Global Task', async () => {
    const service = buildServices();

    await expect(
      service.uploadTaskAttachments(
        viewer(UserRole.ADMIN, fixture!.adminBId),
        fixture!.globals.foreignResponsible,
        [attachmentFile()],
      ),
    ).rejects.toMatchObject({ status: 403 });
  }, 60_000);

  it('keeps TEAM responsibility authority unchanged for an Admin', async () => {
    const service = buildServices();

    await expect(
      service.uploadTaskAttachments(
        viewer(UserRole.ADMIN, fixture!.adminAId),
        fixture!.teamTask,
        [attachmentFile()],
      ),
    ).rejects.toMatchObject({ status: 403 });
  }, 60_000);

  it('keeps INDIVIDUAL responsibility authority unchanged for an Admin', async () => {
    const service = buildServices();
    const adminViewer = viewer(UserRole.ADMIN, fixture!.adminAId);

    const uploaded = await service.uploadTaskAttachments(
      adminViewer,
      fixture!.individualTask,
      [attachmentFile()],
    );
    expect(uploaded).toHaveLength(1);
    await expect(
      service.deleteTaskAttachment(
        adminViewer,
        fixture!.individualTask,
        uploaded[0]!.id,
      ),
    ).resolves.toEqual({ id: uploaded[0]!.id });
  }, 60_000);

  async function taskIdsFor(publicIds: string[]): Promise<string[]> {
    const rows = await requirePrisma().task.findMany({
      where: { publicId: { in: publicIds } },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  function requirePrisma(): PrismaClient {
    if (!prisma) throw new Error('Prisma was not initialized');
    return prisma;
  }
});

async function createFixture(client: PrismaClient): Promise<Fixture> {
  const prefix = `b2-attachment-${randomUUID()}`;
  const chiefId = `${prefix}-chief`;
  const adminAId = `${prefix}-admin-a`;
  const adminBId = `${prefix}-admin-b`;
  const memberAId = `${prefix}-member-a`;
  const userIds = [chiefId, adminAId, adminBId, memberAId];

  await client.user.createMany({
    data: [
      {
        id: chiefId,
        name: 'B2 Attachment Chief',
        email: `${chiefId}@operix.test`,
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        id: adminAId,
        name: 'B2 Attachment Admin A',
        email: `${adminAId}@operix.test`,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        id: adminBId,
        name: 'B2 Attachment Admin B',
        email: `${adminBId}@operix.test`,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
      {
        id: memberAId,
        name: 'B2 Attachment Member A',
        email: `${memberAId}@operix.test`,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
    ],
  });

  const createTask = async (input: {
    suffix: string;
    scope: TaskScope;
    status: TaskStatus;
    responsibleUserId: string;
    teamId?: string;
    distributionStatus?: TaskDistributionStatus;
  }) => {
    const task = await client.task.create({
      data: {
        referenceCode: `${prefix}-${input.suffix}`,
        title: `B2 attachment ${input.suffix}`,
        priority: TaskPriority.HIGH,
        status: input.status,
        scope: input.scope,
        teamId: input.teamId ?? null,
        createdById: chiefId,
        completionMode: TaskCompletionMode.DIRECT,
        allowSelfClaim: false,
      },
      select: { id: true, publicId: true },
    });
    await client.taskAssignment.create({
      data: {
        taskId: task.id,
        responsibleUserId: input.responsibleUserId,
        assignedById: chiefId,
      },
    });
    if (input.distributionStatus) {
      await client.taskDistribution.create({
        data: {
          taskId: task.id,
          scheduledAt: new Date(Date.now() + 3_600_000),
          status: input.distributionStatus,
        },
      });
    }
    return task;
  };

  const beforeSent = await createTask({
    suffix: 'GLOBAL-BEFORE',
    scope: TaskScope.GLOBAL,
    status: TaskStatus.PENDING,
    responsibleUserId: adminAId,
    distributionStatus: TaskDistributionStatus.PENDING,
  });
  const sent = await createTask({
    suffix: 'GLOBAL-SENT',
    scope: TaskScope.GLOBAL,
    status: TaskStatus.ASSIGNED,
    responsibleUserId: adminAId,
    distributionStatus: TaskDistributionStatus.SENT,
  });
  const locked = await createTask({
    suffix: 'GLOBAL-LOCKED',
    scope: TaskScope.GLOBAL,
    status: TaskStatus.SUBMITTED,
    responsibleUserId: adminAId,
  });
  const completed = await createTask({
    suffix: 'GLOBAL-COMPLETED',
    scope: TaskScope.GLOBAL,
    status: TaskStatus.COMPLETED,
    responsibleUserId: adminAId,
  });
  await client.task.update({
    where: { id: completed.id },
    data: { completedAt: new Date() },
    select: { id: true },
  });
  const foreignResponsible = await createTask({
    suffix: 'GLOBAL-MEMBER',
    scope: TaskScope.GLOBAL,
    status: TaskStatus.PENDING,
    responsibleUserId: memberAId,
  });
  const team = await client.team.create({
    data: { name: `B2 Attachment Team ${prefix}`, adminId: adminBId },
    select: { id: true },
  });
  const teamTask = await createTask({
    suffix: 'TEAM',
    scope: TaskScope.TEAM,
    status: TaskStatus.PENDING,
    responsibleUserId: adminAId,
    teamId: team.id,
  });
  const individualTask = await createTask({
    suffix: 'INDIVIDUAL',
    scope: TaskScope.INDIVIDUAL,
    status: TaskStatus.PENDING,
    responsibleUserId: adminAId,
  });

  const foreignFile = await client.fileAsset.create({
    data: {
      originalName: 'member-evidence.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 64,
      storageKey: `${prefix}/member-evidence.pdf`,
      uploadedById: memberAId,
    },
    select: { id: true },
  });
  const foreignAttachment = await client.taskAttachment.create({
    data: { taskId: sent.id, fileId: foreignFile.id },
    select: { publicId: true },
  });

  const completedFile = await client.fileAsset.create({
    data: {
      originalName: 'completed-evidence.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 32,
      storageKey: `${prefix}/completed-evidence.pdf`,
      uploadedById: adminAId,
    },
    select: { id: true },
  });
  const completedAttachment = await client.taskAttachment.create({
    data: { taskId: completed.id, fileId: completedFile.id },
    select: { publicId: true },
  });

  const tasks = [
    beforeSent,
    sent,
    locked,
    completed,
    foreignResponsible,
    teamTask,
    individualTask,
  ];

  return {
    prefix,
    chiefId,
    adminAId,
    adminBId,
    memberAId,
    userIds,
    taskIds: tasks.map((task) => task.id),
    globals: {
      beforeSent: beforeSent.publicId,
      sent: sent.publicId,
      locked: locked.publicId,
      completed: completed.publicId,
      foreignResponsible: foreignResponsible.publicId,
    },
    teamTask: teamTask.publicId,
    individualTask: individualTask.publicId,
    foreignAttachmentId: foreignAttachment.publicId,
    completedAttachmentId: completedAttachment.publicId,
  };
}
