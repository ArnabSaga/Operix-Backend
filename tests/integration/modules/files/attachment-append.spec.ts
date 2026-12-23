import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { PrismaPg } from '@prisma/adapter-pg';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';

import { PrismaClient } from '../../../../generated/prisma/client';
import {
  TaskCompletionMode,
  TaskReviewAction,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { ApplicationConfiguration } from '../../../../src/config/configuration';
import type { PrismaService } from '../../../../src/database/prisma.service';
import { ReviewService } from '../../../../src/modules/submission/review.service';
import { SubmissionService } from '../../../../src/modules/submission/submission.service';
import { TaskAttachmentService } from '../../../../src/modules/task/task-attachment.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import type { FileStorageAdapter } from '../../../../src/shared/file-storage/file-storage.interface';
import { FileStorageService } from '../../../../src/shared/file-storage/file-storage.service';
import { assertDisposableTestDatabase } from '../../../support/database/disposable-database-preflight';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import {
  buildPdfFixture,
  buildXlsxFixture,
  buildZipFixture,
} from '../../../support/fixtures/document-file.fixtures';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;

const tag = randomUUID().slice(0, 12);
const email = (label: string) => `upload-f1-${label}-${tag}@operix.test`;

function multerFile(
  name: string,
  buffer: Buffer,
  mimetype = 'application/pdf',
): Express.Multer.File {
  return {
    fieldname: 'files',
    originalname: name,
    encoding: '7bit',
    mimetype,
    size: buffer.length,
    buffer,
    stream: Readable.from(buffer),
    destination: '',
    filename: '',
    path: '',
  };
}

async function buildPptxUploadFixture(slideText: string): Promise<Buffer> {
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
    '</Types>';
  return buildZipFixture({
    '[Content_Types].xml': contentTypes,
    'ppt/presentation.xml':
      '<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
    'ppt/slides/slide1.xml': `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>${slideText}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  });
}

async function readStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(
      Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
    );
  }
  return Buffer.concat(chunks);
}

describe('uploads append without replacing persisted attachments', () => {
  jestApi.setTimeout(180_000);

  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let storage: FileStorageService | undefined;
  let taskAttachments: TaskAttachmentService | undefined;
  let submissions: SubmissionService | undefined;

  const storedFiles = new Map<string, Buffer>();
  const destroyedKeys: string[] = [];
  let uploadAttempts = 0;
  let failOnAttempt: number | null = null;
  let uploadSequence = 0;

  const userIds: string[] = [];
  let adminId = '';
  let adminBId = '';
  let memberId = '';
  let teamId = '';
  let taskId = '';
  let taskPublicId = '';
  let submissionTaskId = '';
  let submissionTaskPublicId = '';
  let multiVersionTaskId = '';
  let multiVersionTaskPublicId = '';
  const submissionIds: string[] = [];

  const adapter: FileStorageAdapter = {
    upload: ({ file, folder }) => {
      uploadAttempts += 1;
      if (failOnAttempt !== null && uploadAttempts >= failOnAttempt) {
        return Promise.reject(new Error('Simulated storage provider failure.'));
      }
      const storageKey = `upload-f1/${tag}/${folder}/${++uploadSequence}`;
      storedFiles.set(storageKey, Buffer.from(file.buffer));
      return Promise.resolve({ storageKey });
    },
    destroy: (storageKey) => {
      destroyedKeys.push(storageKey);
      storedFiles.delete(storageKey);
      return Promise.resolve();
    },
    download: (storageKey) => {
      const buffer = storedFiles.get(storageKey);
      if (!buffer) {
        return Promise.reject(new Error('Missing isolated storage fixture.'));
      }
      return Promise.resolve({ stream: Readable.from(buffer) });
    },
  };

  beforeAll(async () => {
    assertDisposableTestDatabase(process.env);
    const databaseUrl = getTestDatabaseUrl();
    pool = new Pool({ connectionString: databaseUrl });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

    const seedUsers = await Promise.all(
      [
        { label: 'admin', role: UserRole.ADMIN },
        { label: 'admin-b', role: UserRole.ADMIN },
        { label: 'member', role: UserRole.MEMBER },
      ].map(({ label, role }) =>
        prisma!.user.create({
          data: {
            id: randomUUID(),
            name: `Upload F1 ${label}`,
            email: email(label),
            role,
            status: UserStatus.ACTIVE,
          },
          select: { id: true },
        }),
      ),
    );
    adminId = seedUsers[0]!.id;
    adminBId = seedUsers[1]!.id;
    memberId = seedUsers[2]!.id;
    userIds.push(adminId, adminBId, memberId);

    const team = await prisma.team.create({
      data: {
        name: `Upload F1 Team ${tag}`,
        adminId,
        members: { create: [{ memberId }] },
      },
      select: { id: true },
    });
    teamId = team.id;

    const task = await prisma.task.create({
      data: {
        referenceCode: `UPL-F1-TASK-${tag}`,
        title: 'Task upload append fixture',
        scope: TaskScope.TEAM,
        teamId,
        createdById: adminId,
        status: TaskStatus.PENDING,
        completionMode: TaskCompletionMode.REVIEW_REQUIRED,
      },
      select: { id: true, publicId: true },
    });
    taskId = task.id;
    taskPublicId = task.publicId;

    const submissionTask = await prisma.task.create({
      data: {
        referenceCode: `UPL-F1-SUB-${tag}`,
        title: 'Submission upload append fixture',
        scope: TaskScope.TEAM,
        teamId,
        createdById: adminId,
        reviewerUserId: adminId,
        status: TaskStatus.IN_PROGRESS,
        completionMode: TaskCompletionMode.REVIEW_REQUIRED,
        dueAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
        assignments: {
          create: {
            responsibleUserId: memberId,
            assignedById: adminId,
          },
        },
      },
      select: { id: true, publicId: true },
    });
    submissionTaskId = submissionTask.id;
    submissionTaskPublicId = submissionTask.publicId;

    const multiVersionTask = await prisma.task.create({
      data: {
        referenceCode: `UPL-F1-MULTI-${tag}`,
        title: 'Submission multi-version file fixture',
        scope: TaskScope.TEAM,
        teamId,
        createdById: adminId,
        reviewerUserId: adminId,
        status: TaskStatus.IN_PROGRESS,
        completionMode: TaskCompletionMode.REVIEW_REQUIRED,
        dueAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
        assignments: {
          create: {
            responsibleUserId: memberId,
            assignedById: adminId,
          },
        },
      },
      select: { id: true, publicId: true },
    });
    multiVersionTaskId = multiVersionTask.id;
    multiVersionTaskPublicId = multiVersionTask.publicId;

    const config = new ConfigService({
      fileStorage: { enabled: true },
    }) as unknown as ConfigService<ApplicationConfiguration, true>;
    storage = new FileStorageService(config, adapter);
    taskAttachments = new TaskAttachmentService(
      prisma as unknown as PrismaService,
      storage,
    );
    submissions = new SubmissionService(
      prisma as unknown as PrismaService,
      storage,
    );
  }, 120_000);

  afterAll(async () => {
    if (prisma) {
      await prisma.notification.deleteMany({
        where: {
          OR: [{ receiverId: { in: userIds } }, { actorId: { in: userIds } }],
        },
      });
      await prisma.activityLog.deleteMany({
        where: { actorId: { in: userIds } },
      });
      await prisma.taskAttachment.deleteMany({
        where: {
          taskId: { in: [taskId, submissionTaskId, multiVersionTaskId] },
        },
      });
      await prisma.submissionAttachment.deleteMany({
        where: {
          submission: {
            taskId: { in: [taskId, submissionTaskId, multiVersionTaskId] },
          },
        },
      });
      await prisma.taskSubmission.deleteMany({
        where: {
          taskId: { in: [taskId, submissionTaskId, multiVersionTaskId] },
        },
      });
      await prisma.fileAsset.deleteMany({
        where: { uploadedById: { in: userIds } },
      });
      await prisma.task.deleteMany({
        where: {
          id: { in: [taskId, submissionTaskId, multiVersionTaskId] },
        },
      });
      await prisma.teamMember.deleteMany({ where: { teamId } });
      await prisma.team.deleteMany({ where: { id: teamId } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma.$disconnect();
    }
    await pool?.end();
  }, 120_000);

  const adminViewer = (): OperixViewer => ({
    userId: adminId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'ADMIN', teamIds: [teamId] },
  });

  const unrelatedAdminViewer = (): OperixViewer => ({
    userId: adminBId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'ADMIN', teamIds: [teamId] },
  });

  const memberViewer = (): OperixViewer => ({
    userId: memberId,
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
    scope: { type: 'MEMBER', teamId },
  });

  it('appends task files across requests and preserves earlier uploads and same-named distinct files', async () => {
    const first = buildPdfFixture([`Task first file ${tag}`]);
    const second = buildPdfFixture([
      `Task second file with different content ${tag}`,
    ]);
    const third = buildPdfFixture([`Task third file ${tag}`]);

    const batch = await taskAttachments!.uploadTaskAttachments(
      adminViewer(),
      taskPublicId,
      [multerFile('evidence.pdf', first), multerFile('evidence.pdf', second)],
    );
    expect(batch).toHaveLength(2);
    expect(batch.map((item) => item.file.originalName)).toEqual([
      'evidence.pdf',
      'evidence.pdf',
    ]);
    expect(batch[0]!.file.id).not.toBe(batch[1]!.file.id);

    const afterBatch = await taskAttachments!.listTaskAttachments(
      adminViewer(),
      taskPublicId,
    );
    expect(afterBatch).toHaveLength(2);

    const added = await taskAttachments!.uploadTaskAttachments(
      adminViewer(),
      taskPublicId,
      [multerFile('evidence.pdf', third)],
    );
    expect(added).toHaveLength(1);

    const reloaded = await taskAttachments!.listTaskAttachments(
      adminViewer(),
      taskPublicId,
    );
    expect(reloaded).toHaveLength(3);
    expect(reloaded.map((item) => item.file.id)).toEqual(
      expect.arrayContaining([
        ...batch.map((item) => item.file.id),
        added[0]!.file.id,
      ]),
    );

    const assets = await prisma!.fileAsset.findMany({
      where: {
        publicId: { in: reloaded.map((item) => item.file.id) },
        uploadedById: adminId,
      },
      select: { id: true, publicId: true, storageKey: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(assets).toHaveLength(3);
    expect(new Set(assets.map((asset) => asset.storageKey)).size).toBe(3);

    const storedBuffers = await Promise.all(
      assets.map(async (asset) => {
        expect(storedFiles.has(asset.storageKey)).toBe(true);
        const download = await adapter.download(asset.storageKey);
        return readStream(download.stream);
      }),
    );
    expect(storedBuffers.some((buffer) => buffer.equals(first))).toBe(true);
    expect(storedBuffers.some((buffer) => buffer.equals(second))).toBe(true);
    expect(storedBuffers.some((buffer) => buffer.equals(third))).toBe(true);
  });

  it('blocks unauthorized task uploads and deletes without changing existing attachments', async () => {
    const before = await taskAttachments!.listTaskAttachments(
      adminViewer(),
      taskPublicId,
    );
    const beforeAssets = await prisma!.fileAsset.findMany({
      where: { publicId: { in: before.map((item) => item.file.id) } },
      select: { storageKey: true },
    });
    const destroyedBefore = destroyedKeys.length;

    await expect(
      taskAttachments!.uploadTaskAttachments(
        unrelatedAdminViewer(),
        taskPublicId,
        [multerFile('blocked.pdf', buildPdfFixture([`Blocked upload ${tag}`]))],
      ),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      taskAttachments!.deleteTaskAttachment(
        unrelatedAdminViewer(),
        taskPublicId,
        before[0]!.id,
      ),
    ).rejects.toMatchObject({ status: 403 });

    const after = await taskAttachments!.listTaskAttachments(
      adminViewer(),
      taskPublicId,
    );
    expect(after).toHaveLength(before.length);
    expect(destroyedKeys.slice(destroyedBefore)).toEqual([]);
    const afterAssets = await prisma!.fileAsset.findMany({
      where: { publicId: { in: after.map((item) => item.file.id) } },
      select: { storageKey: true },
    });
    expect(afterAssets.map((asset) => asset.storageKey).sort()).toEqual(
      beforeAssets.map((asset) => asset.storageKey).sort(),
    );
  });

  it('keeps existing task attachments intact when the storage provider fails', async () => {
    const before = await taskAttachments!.listTaskAttachments(
      adminViewer(),
      taskPublicId,
    );
    const beforeAssets = await prisma!.fileAsset.findMany({
      where: { publicId: { in: before.map((item) => item.file.id) } },
      select: { storageKey: true },
    });
    const existingKeys = beforeAssets.map((asset) => asset.storageKey);
    const destroyedBefore = destroyedKeys.length;

    failOnAttempt = uploadAttempts + 2;
    try {
      await expect(
        taskAttachments!.uploadTaskAttachments(adminViewer(), taskPublicId, [
          multerFile(
            'partial-one.pdf',
            buildPdfFixture([`Partial one ${tag}`]),
          ),
          multerFile(
            'partial-two.pdf',
            buildPdfFixture([`Partial two ${tag}`]),
          ),
        ]),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: 'FILE_STORAGE_UNAVAILABLE' },
      });
    } finally {
      failOnAttempt = null;
    }

    const after = await taskAttachments!.listTaskAttachments(
      adminViewer(),
      taskPublicId,
    );
    expect(after).toHaveLength(before.length);
    const afterAssets = await prisma!.fileAsset.findMany({
      where: { publicId: { in: after.map((item) => item.file.id) } },
      select: { storageKey: true },
    });
    expect(afterAssets.map((asset) => asset.storageKey).sort()).toEqual(
      existingKeys.sort(),
    );
    expect(
      destroyedKeys
        .slice(destroyedBefore)
        .some((key) => existingKeys.includes(key)),
    ).toBe(false);
    for (const key of existingKeys) {
      expect(storedFiles.has(key)).toBe(true);
    }
  });

  it('appends submission files after persisted creation attachments and preserves earlier files', async () => {
    const first = buildPdfFixture([`Submission first file ${tag}`]);
    const second = buildPdfFixture([`Submission second file distinct ${tag}`]);
    const third = buildPdfFixture([`Submission third file ${tag}`]);

    const created = await submissions!.createSubmission(
      memberViewer(),
      submissionTaskPublicId,
      { submissionText: 'Initial submission with files' },
      [multerFile('report.pdf', first), multerFile('report.pdf', second)],
    );
    submissionIds.push(created.id);

    const initial = await submissions!.listSubmissionAttachments(
      memberViewer(),
      created.id,
    );
    expect(initial).toHaveLength(2);
    const initialAssets = await prisma!.fileAsset.findMany({
      where: { publicId: { in: initial.map((item) => item.file.id) } },
      select: { publicId: true, storageKey: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(initialAssets).toHaveLength(2);
    expect(new Set(initialAssets.map((asset) => asset.storageKey)).size).toBe(
      2,
    );

    const added = await submissions!.uploadSubmissionAttachments(
      memberViewer(),
      created.id,
      [multerFile('report.pdf', third)],
    );
    expect(added).toHaveLength(1);

    const reloaded = await submissions!.listSubmissionAttachments(
      memberViewer(),
      created.id,
    );
    expect(reloaded).toHaveLength(3);
    expect(reloaded.map((item) => item.file.id)).toEqual(
      expect.arrayContaining([
        ...initial.map((item) => item.file.id),
        added[0]!.file.id,
      ]),
    );

    const reloadedAssets = await prisma!.fileAsset.findMany({
      where: { publicId: { in: reloaded.map((item) => item.file.id) } },
      select: { publicId: true, storageKey: true },
    });
    for (const previous of initialAssets) {
      expect(reloadedAssets.map((asset) => asset.storageKey)).toContain(
        previous.storageKey,
      );
      const download = await adapter.download(previous.storageKey);
      const buffer = await readStream(download.stream);
      expect(buffer.equals(first) || buffer.equals(second)).toBe(true);
    }
    const addedAsset = reloadedAssets.find(
      (asset) => asset.publicId === added[0]!.file.id,
    );
    expect(addedAsset).toBeDefined();
    const addedDownload = await adapter.download(addedAsset!.storageKey);
    expect((await readStream(addedDownload.stream)).equals(third)).toBe(true);
    expect(reloadedAssets.map((asset) => asset.storageKey)).toHaveLength(3);
  });

  it('blocks unauthorized submission uploads and deletes without changing existing files', async () => {
    expect(submissionIds).toHaveLength(1);
    const submissionId = submissionIds[0]!;
    const before = await submissions!.listSubmissionAttachments(
      memberViewer(),
      submissionId,
    );
    const destroyedBefore = destroyedKeys.length;

    await expect(
      submissions!.uploadSubmissionAttachments(adminViewer(), submissionId, [
        multerFile(
          'blocked.pdf',
          buildPdfFixture([`Blocked submission ${tag}`]),
        ),
      ]),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      submissions!.deleteSubmissionAttachment(
        adminViewer(),
        submissionId,
        before[0]!.file.id,
      ),
    ).rejects.toMatchObject({ status: 403 });

    const after = await submissions!.listSubmissionAttachments(
      memberViewer(),
      submissionId,
    );
    expect(after).toHaveLength(before.length);
    expect(destroyedKeys.slice(destroyedBefore)).toEqual([]);
  });

  it('keeps PPTX and XLSX files distinct across multiple Submission versions with review status', async () => {
    const pptxMime =
      'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    const xlsxMime =
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const pptxV1 = await buildPptxUploadFixture(
      `Launch plan version one ${tag}`,
    );
    const pptxV2 = await buildPptxUploadFixture(
      `Launch plan version two changed ${tag}`,
    );
    const xlsxV1 = buildXlsxFixture([
      {
        name: 'Allocation',
        rows: [
          ['Product', 'Quantity'],
          ['Aspra-40', 100],
        ],
      },
    ]);
    const xlsxV2 = buildXlsxFixture([
      {
        name: 'Allocation',
        rows: [
          ['Product', 'Quantity'],
          ['Aspra-40', 250],
        ],
      },
    ]);

    const versionOne = await submissions!.createSubmission(
      memberViewer(),
      multiVersionTaskPublicId,
      { submissionText: 'Version one submission' },
      [
        multerFile('Launch Plan.pptx', pptxV1, pptxMime),
        multerFile('Allocation.xlsx', xlsxV1, xlsxMime),
      ],
    );
    expect(versionOne.version).toBe(1);
    expect(versionOne.reviewStatus).toBe('PENDING_REVIEW');
    expect(
      versionOne.attachments?.map((item) => item.file.originalName),
    ).toEqual(['Launch Plan.pptx', 'Allocation.xlsx']);

    const reviewService = new ReviewService(prisma as unknown as PrismaService);
    await reviewService.createReview(adminViewer(), versionOne.id, {
      action: TaskReviewAction.REQUEST_REVISION,
      feedback: 'Update the launch plan and allocation.',
    });

    const versionTwo = await submissions!.createSubmission(
      memberViewer(),
      multiVersionTaskPublicId,
      { submissionText: 'Version two submission' },
      [
        multerFile('Launch Plan.pptx', pptxV2, pptxMime),
        multerFile('Allocation.xlsx', xlsxV2, xlsxMime),
      ],
    );
    expect(versionTwo.version).toBe(2);
    expect(versionTwo.reviewStatus).toBe('PENDING_REVIEW');

    const listed = await submissions!.listTaskSubmissions(
      adminViewer(),
      multiVersionTaskPublicId,
      { page: 1, limit: 20 },
    );
    expect(listed.meta.total).toBe(2);
    expect(
      listed.data.map((item) => ({
        version: item.version,
        reviewStatus: item.reviewStatus,
        files: item.attachments?.map((attachment) => ({
          name: attachment.file.originalName,
          mimeType: attachment.file.mimeType,
        })),
      })),
    ).toEqual([
      {
        version: 2,
        reviewStatus: 'PENDING_REVIEW',
        files: [
          { name: 'Launch Plan.pptx', mimeType: pptxMime },
          { name: 'Allocation.xlsx', mimeType: xlsxMime },
        ],
      },
      {
        version: 1,
        reviewStatus: 'REVISION_REQUESTED',
        files: [
          { name: 'Launch Plan.pptx', mimeType: pptxMime },
          { name: 'Allocation.xlsx', mimeType: xlsxMime },
        ],
      },
    ]);
    for (const item of listed.data) {
      for (const attachment of item.attachments ?? []) {
        expect(typeof attachment.file.id).toBe('string');
      }
    }

    const versionOneFiles = listed.data[1]!.attachments!;
    const versionTwoFiles = listed.data[0]!.attachments!;
    expect(versionOneFiles[0]!.file.id).not.toBe(versionTwoFiles[0]!.file.id);
    expect(versionOneFiles[1]!.file.id).not.toBe(versionTwoFiles[1]!.file.id);

    const assets = await prisma!.fileAsset.findMany({
      where: {
        publicId: {
          in: [...versionOneFiles, ...versionTwoFiles].map(
            (attachment) => attachment.file.id,
          ),
        },
      },
      select: { publicId: true, storageKey: true },
    });
    const assetByPublicId = new Map(
      assets.map((asset) => [asset.publicId, asset]),
    );
    const readAsset = async (fileId: string) => {
      const asset = assetByPublicId.get(fileId);
      expect(asset).toBeDefined();
      const download = await adapter.download(asset!.storageKey);
      return readStream(download.stream);
    };
    expect((await readAsset(versionOneFiles[0]!.file.id)).equals(pptxV1)).toBe(
      true,
    );
    expect((await readAsset(versionTwoFiles[0]!.file.id)).equals(pptxV2)).toBe(
      true,
    );
    expect((await readAsset(versionOneFiles[1]!.file.id)).equals(xlsxV1)).toBe(
      true,
    );
    expect((await readAsset(versionTwoFiles[1]!.file.id)).equals(xlsxV2)).toBe(
      true,
    );
  });

  it('keeps existing submission attachments intact when the storage provider fails', async () => {
    const submissionId = submissionIds[0]!;
    const before = await submissions!.listSubmissionAttachments(
      memberViewer(),
      submissionId,
    );
    const existingAssets = await prisma!.fileAsset.findMany({
      where: { publicId: { in: before.map((item) => item.file.id) } },
      select: { storageKey: true },
    });
    const existingKeys = existingAssets.map((asset) => asset.storageKey);
    const destroyedBefore = destroyedKeys.length;

    failOnAttempt = uploadAttempts + 1;
    try {
      await expect(
        submissions!.uploadSubmissionAttachments(memberViewer(), submissionId, [
          multerFile('failed.pdf', buildPdfFixture([`Failed upload ${tag}`])),
        ]),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: 'FILE_STORAGE_UNAVAILABLE' },
      });
    } finally {
      failOnAttempt = null;
    }

    const after = await submissions!.listSubmissionAttachments(
      memberViewer(),
      submissionId,
    );
    expect(after).toHaveLength(before.length);
    expect(destroyedKeys.slice(destroyedBefore)).not.toEqual(
      expect.arrayContaining(existingKeys),
    );
    for (const key of existingKeys) {
      expect(storedFiles.has(key)).toBe(true);
    }
  });
});
