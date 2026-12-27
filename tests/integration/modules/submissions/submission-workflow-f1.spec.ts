import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  TaskCompletionMode,
  TaskScope,
  UserRole,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { APP_ERROR_CODE } from '../../../../src/shared/errors/app-error-code.constant';
import {
  ALLOWED_FILE_MIME_TYPES,
  MAX_ATTACHMENT_FILES,
  MAX_FILE_SIZE_BYTES,
} from '../../../../src/shared/file-storage/file-storage.constant';
import {
  REVIEW_ACTIVITY,
  REVIEW_ERROR_CODE,
} from '../../../../src/modules/submission/review.constant';
import { SUBMISSION_ERROR_CODE } from '../../../../src/modules/submission/submission.constant';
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
jestApi.setTimeout(180_000);

interface SubmissionBody {
  id: string;
  taskTitle: string;
  version: number;
  editRevision: number;
  submissionText: string;
  submittedBy: { id: string; name: string } | null;
  reviewStatus: 'PENDING_REVIEW' | 'APPROVED' | 'REVISION_REQUESTED';
  reviewedAt: string | null;
  reviewedBy: { id: string; name: string } | null;
}

interface RevisionBody {
  id: string;
  revision: number;
  submissionText: string | null;
  author: { id: string; name: string };
  createdAt: string;
}

interface PendingReviewBody {
  submissionId: string;
  taskId: string;
  version: number;
  editRevision: number;
  submittedBy: { id: string; name: string } | null;
}

interface Accounts {
  superAdmin: SeededAccount;
  adminA: SeededAccount;
  adminB: SeededAccount;
  memberAuthor: SeededAccount;
  memberOther: SeededAccount;
}

describe('TASK-WORKFLOW-F1 submission editing, revisions and review security', () => {
  const tag = randomUUID().slice(0, 12);
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let accounts: Accounts | undefined;
  let teamAPublicId: string;
  let clients: Record<keyof Accounts, SessionClient> | undefined;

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
    accounts = (await seedWorkflowAccounts(prisma, seedAuth, tag, {
      superAdmin: { role: UserRole.SUPER_ADMIN },
      adminA: { role: UserRole.ADMIN },
      adminB: { role: UserRole.ADMIN },
      memberAuthor: { role: UserRole.MEMBER },
      memberOther: { role: UserRole.MEMBER },
    })) as unknown as Accounts;

    const teamA = await prisma.team.create({
      data: {
        name: `R1 Submission Team A -${tag}`,
        adminId: accounts.adminA.id,
        members: {
          create: [
            { memberId: accounts.memberAuthor.id },
            { memberId: accounts.memberOther.id },
          ],
        },
      },
      select: { publicId: true },
    });
    teamAPublicId = teamA.publicId;

    await prisma.team.create({
      data: {
        name: `R1 Submission Team B -${tag}`,
        adminId: accounts.adminB.id,
      },
    });

    app = await createTestApplication();
    const server = app.getHttpServer();
    clients = {
      superAdmin: await signInAs(server, {
        email: accounts.superAdmin.email,
        password: accounts.superAdmin.password,
      }),
      adminA: await signInAs(server, {
        email: accounts.adminA.email,
        password: accounts.adminA.password,
      }),
      adminB: await signInAs(server, {
        email: accounts.adminB.email,
        password: accounts.adminB.password,
      }),
      memberAuthor: await signInAs(server, {
        email: accounts.memberAuthor.email,
        password: accounts.memberAuthor.password,
      }),
      memberOther: await signInAs(server, {
        email: accounts.memberOther.email,
        password: accounts.memberOther.password,
      }),
    };
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    if (prisma) {
      await cleanupWorkflowFixtures(prisma, tag);
      await prisma.onModuleDestroy();
    }
  }, 120_000);

  it('creates Submission version 1 with Edit Revision 0 and revision snapshot', async () => {
    const task = await createReviewTask('submission lifecycle');
    const submission = await startAndSubmit(task.id, 'initial submission');
    expect(submission.version).toBe(1);
    expect(submission.editRevision).toBe(0);
    expect(submission.taskTitle).toBe(task.title);
    expect(submission.submittedBy).toMatchObject({
      id: requireAccounts().memberAuthor.publicId,
    });

    const revisions = await requireClients()
      .memberAuthor.get(`/api/v1/submissions/${submission.id}/revisions`)
      .expect(200);
    expect(revisions.body as RevisionBody[]).toEqual([
      expect.objectContaining({
        revision: 0,
        submissionText: 'initial submission',
        author: expect.objectContaining({
          id: requireAccounts().memberAuthor.publicId,
        }) as unknown,
      }),
    ]);
  }, 60_000);

  it('lets only the responsible author edit and keeps attempt version separate from edit revisions', async () => {
    const task = await createReviewTask('author edit revisions');
    const submission = await startAndSubmit(task.id, 'first text');

    const firstEdit = await requireClients()
      .memberAuthor.patch(`/api/v1/submissions/${submission.id}`)
      .send({ submissionText: 'first edit', expectedRevision: 0 })
      .expect(200);
    expect(firstEdit.body).toMatchObject({
      version: 1,
      editRevision: 1,
      submissionText: 'first edit',
    });

    const secondEdit = await requireClients()
      .memberAuthor.patch(`/api/v1/submissions/${submission.id}`)
      .send({ submissionText: 'second edit', expectedRevision: 1 })
      .expect(200);
    expect(secondEdit.body).toMatchObject({
      version: 1,
      editRevision: 2,
      submissionText: 'second edit',
    });

    const unchanged = await requireClients()
      .memberAuthor.patch(`/api/v1/submissions/${submission.id}`)
      .send({ submissionText: 'second edit', expectedRevision: 2 })
      .expect(200);
    expect(unchanged.body).toMatchObject({
      version: 1,
      editRevision: 2,
      submissionText: 'second edit',
    });

    await requireClients()
      .memberAuthor.patch(`/api/v1/submissions/${submission.id}`)
      .send({ submissionText: 'stale write', expectedRevision: 1 })
      .expect(409)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: APP_ERROR_CODE.CONCURRENT_MODIFICATION,
        });
      });

    const revisions = await requireClients()
      .memberAuthor.get(`/api/v1/submissions/${submission.id}/revisions`)
      .expect(200);
    expect(
      (revisions.body as RevisionBody[]).map((revision) => ({
        revision: revision.revision,
        submissionText: revision.submissionText,
        authorId: revision.author.id,
      })),
    ).toEqual([
      {
        revision: 0,
        submissionText: 'first text',
        authorId: requireAccounts().memberAuthor.publicId,
      },
      {
        revision: 1,
        submissionText: 'first edit',
        authorId: requireAccounts().memberAuthor.publicId,
      },
      {
        revision: 2,
        submissionText: 'second edit',
        authorId: requireAccounts().memberAuthor.publicId,
      },
    ]);

    // Reload from HTTP to confirm both counters persisted independently.
    const reloaded = await requireClients()
      .adminA.get(`/api/v1/submissions/${submission.id}`)
      .expect(200);
    expect(reloaded.body).toMatchObject({
      taskTitle: task.title,
      version: 1,
      editRevision: 2,
      submissionText: 'second edit',
    });
  }, 60_000);

  it('denies non-author Members, unrelated Admins, reviewers and Super Admin overrides', async () => {
    const task = await createReviewTask('submission authorship denial');
    const submission = await startAndSubmit(task.id, 'author owns this');

    for (const client of [
      requireClients().memberOther,
      requireClients().adminA,
      requireClients().adminB,
      requireClients().superAdmin,
    ]) {
      await client
        .patch(`/api/v1/submissions/${submission.id}`)
        .send({ submissionText: 'rewritten by someone else' })
        .expect(403)
        .expect((response) => {
          expect(response.body).toMatchObject({
            code: APP_ERROR_CODE.FORBIDDEN,
          });
        });
    }

    const after = await requireClients()
      .memberAuthor.get(`/api/v1/submissions/${submission.id}`)
      .expect(200);
    expect(after.body).toMatchObject({
      editRevision: 0,
      submissionText: 'author owns this',
    });
  }, 60_000);

  it('rejects concurrent edits sharing one expected revision', async () => {
    const task = await createReviewTask('submission concurrent edits');
    const submission = await startAndSubmit(task.id, 'base');

    const [left, right] = await Promise.all([
      requireClients()
        .memberAuthor.patch(`/api/v1/submissions/${submission.id}`)
        .send({ submissionText: 'left concurrent', expectedRevision: 0 }),
      requireClients()
        .memberAuthor.patch(`/api/v1/submissions/${submission.id}`)
        .send({ submissionText: 'right concurrent', expectedRevision: 0 }),
    ]);

    expect([left.status, right.status].sort()).toEqual([200, 409]);
    const failed = left.status === 409 ? left : right;
    expect(failed.body).toMatchObject({
      code: APP_ERROR_CODE.CONCURRENT_MODIFICATION,
    });

    const reloaded = await requireClients()
      .memberAuthor.get(`/api/v1/submissions/${submission.id}`)
      .expect(200);
    expect(reloaded.body).toMatchObject({ version: 1, editRevision: 1 });
    const revisions = await requireClients()
      .memberAuthor.get(`/api/v1/submissions/${submission.id}/revisions`)
      .expect(200);
    expect((revisions.body as RevisionBody[]).length).toBe(2);
  }, 60_000);

  it('locks edits after deadline and after lifecycle transitions', async () => {
    const deadlineTask = await createReviewTask('submission deadline lock');
    const deadlineSubmission = await startAndSubmit(
      deadlineTask.id,
      'before deadline',
    );
    await requirePrisma().task.update({
      where: { id: await internalTaskId(deadlineTask.id) },
      data: { dueAt: new Date(Date.now() - 60_000) },
    });
    await requireClients()
      .memberAuthor.patch(`/api/v1/submissions/${deadlineSubmission.id}`)
      .send({ submissionText: 'too late' })
      .expect(409)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: SUBMISSION_ERROR_CODE.SUBMISSION_EDIT_DEADLINE_PASSED,
        });
      });

    // Lifecycle lock is covered by the review flow below using a fresh Task.
  }, 60_000);

  it('exposes only authorized pending reviews and enforces review authority', async () => {
    const task = await createReviewTask('review queue and authority');
    const submission = await startAndSubmit(task.id, 'ready for review');

    for (const client of [
      requireClients().adminB,
      requireClients().memberOther,
    ]) {
      await client
        .get(`/api/v1/submissions/${submission.id}`)
        .expect(404)
        .expect((response) => {
          expect(response.body).toMatchObject({
            code: SUBMISSION_ERROR_CODE.SUBMISSION_NOT_FOUND,
          });
        });
    }

    const adminQueue = await requireClients()
      .adminA.get('/api/v1/reviews/pending')
      .expect(200);
    expect(adminQueue.body as PendingReviewBody[]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          submissionId: submission.id,
          taskId: task.id,
          version: 1,
          editRevision: 0,
        }),
      ]),
    );

    for (const client of [
      requireClients().adminB,
      requireClients().superAdmin,
    ]) {
      const queue = await client.get('/api/v1/reviews/pending').expect(200);
      expect(
        (queue.body as PendingReviewBody[]).some(
          (item) => item.submissionId === submission.id,
        ),
      ).toBe(false);
    }
    await requireClients()
      .memberAuthor.get('/api/v1/reviews/pending')
      .expect(403);

    // Unauthorized review attempts: Member role, unrelated Admin, and Super
    // Admin who is not the named reviewer of this Team Task.
    await requireClients()
      .memberAuthor.post(`/api/v1/submissions/${submission.id}/reviews`)
      .send({ action: 'APPROVE' })
      .expect(403);
    for (const client of [
      requireClients().adminB,
      requireClients().superAdmin,
    ]) {
      await client
        .post(`/api/v1/submissions/${submission.id}/reviews`)
        .send({ action: 'APPROVE' })
        .expect(404)
        .expect((response) => {
          expect(response.body).toMatchObject({
            code: SUBMISSION_ERROR_CODE.SUBMISSION_NOT_FOUND,
          });
        });
    }

    const requested = await requireClients()
      .adminA.post(`/api/v1/submissions/${submission.id}/reviews`)
      .send({ action: 'REQUEST_REVISION', feedback: 'Please add detail' })
      .expect(201);
    expect(requested.body).toMatchObject({
      submissionId: submission.id,
      action: 'REQUEST_REVISION',
    });

    const reviewedTask = await requireClients()
      .adminA.get(`/api/v1/tasks/${task.id}`)
      .expect(200);
    expect(reviewedTask.body).toMatchObject({ status: 'REVISION_REQUIRED' });

    const reviewedSubmission = await requireClients()
      .memberAuthor.get(`/api/v1/submissions/${submission.id}`)
      .expect(200);
    const reviewedBody = reviewedSubmission.body as SubmissionBody;
    expect(reviewedBody.taskTitle).toBe(task.title);
    expect(reviewedBody.reviewStatus).toBe('REVISION_REQUESTED');
    expect(reviewedBody.reviewedBy?.id).toBe(requireAccounts().adminA.publicId);
    expect(typeof reviewedBody.reviewedBy?.name).toBe('string');
    expect(typeof reviewedBody.reviewedAt).toBe('string');

    const queueAfter = await requireClients()
      .adminA.get('/api/v1/reviews/pending')
      .expect(200);
    expect(
      (queueAfter.body as PendingReviewBody[]).some(
        (item) => item.submissionId === submission.id,
      ),
    ).toBe(false);

    // Lifecycle lock: a reviewed/REVISION_REQUIRED Submission cannot be edited.
    await requireClients()
      .memberAuthor.patch(`/api/v1/submissions/${submission.id}`)
      .send({ submissionText: 'blocked after review' })
      .expect(409)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: SUBMISSION_ERROR_CODE.SUBMISSION_NOT_EDITABLE,
        });
      });

    // No REJECT action exists on the review DTO.
    await requireClients()
      .adminA.post(`/api/v1/submissions/${submission.id}/reviews`)
      .send({ action: 'REJECT', feedback: 'not supported' })
      .expect(400);

    const activity = await requirePrisma().activityLog.findFirst({
      where: {
        action: REVIEW_ACTIVITY.TASK_REVISION_REQUESTED,
        actorId: requireAccounts().adminA.id,
      },
      select: { id: true },
    });
    expect(activity).not.toBeNull();
  }, 60_000);

  it('preserves versions on resubmission and approvals while history stays readable', async () => {
    const task = await createReviewTask('resubmission lifecycle');
    const first = await startAndSubmit(task.id, 'attempt one');
    await requireClients()
      .adminA.post(`/api/v1/submissions/${first.id}/reviews`)
      .send({ action: 'REQUEST_REVISION', feedback: 'revise' })
      .expect(201);

    const resubmitted = await requireClients()
      .memberAuthor.post(`/api/v1/tasks/${task.id}/submissions`)
      .send({ submissionText: 'attempt two' })
      .expect(201);
    const second = resubmitted.body as SubmissionBody;
    expect(second.version).toBe(2);
    expect(second.taskTitle).toBe(task.title);
    expect(second.editRevision).toBe(0);
    expect(second.reviewStatus).toBe('PENDING_REVIEW');
    expect(second.reviewedAt).toBeNull();
    expect(second.reviewedBy).toBeNull();
    expect(second.id).not.toBe(first.id);

    // Reviewer cannot rewrite the new version.
    await requireClients()
      .adminA.patch(`/api/v1/submissions/${second.id}`)
      .send({ submissionText: 'reviewer rewrite' })
      .expect(403);

    const edited = await requireClients()
      .memberAuthor.patch(`/api/v1/submissions/${second.id}`)
      .send({ submissionText: 'attempt two edited', expectedRevision: 0 })
      .expect(200);
    expect(edited.body).toMatchObject({
      version: 2,
      editRevision: 1,
      submissionText: 'attempt two edited',
    });

    const pending = await requireClients()
      .adminA.get('/api/v1/reviews/pending')
      .expect(200);
    expect(pending.body as PendingReviewBody[]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          submissionId: second.id,
          version: 2,
          editRevision: 1,
        }),
      ]),
    );

    await requireClients()
      .adminA.post(`/api/v1/submissions/${second.id}/reviews`)
      .send({ action: 'APPROVE' })
      .expect(201);

    const completed = await requireClients()
      .adminA.get(`/api/v1/tasks/${task.id}`)
      .expect(200);
    expect(completed.body).toMatchObject({ status: 'COMPLETED' });

    // Locked after approval and review action cannot repeat.
    await requireClients()
      .memberAuthor.patch(`/api/v1/submissions/${second.id}`)
      .send({ submissionText: 'after approval' })
      .expect(409)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: SUBMISSION_ERROR_CODE.SUBMISSION_NOT_EDITABLE,
        });
      });
    await requireClients()
      .adminA.post(`/api/v1/submissions/${second.id}/reviews`)
      .send({ action: 'APPROVE' })
      .expect(409)
      .expect((response) => {
        expect(response.body).toMatchObject({
          code: REVIEW_ERROR_CODE.REVIEW_NOT_ALLOWED,
        });
      });

    const list = await requireClients()
      .adminA.get(`/api/v1/tasks/${task.id}/submissions`)
      .expect(200);
    const data = (list.body as { data: SubmissionBody[] }).data;
    expect(data.map((item) => item.version).sort()).toEqual([1, 2]);
    expect(
      data.map((item) => ({
        version: item.version,
        taskTitle: item.taskTitle,
        reviewStatus: item.reviewStatus,
      })),
    ).toEqual([
      { version: 2, taskTitle: task.title, reviewStatus: 'APPROVED' },
      {
        version: 1,
        taskTitle: task.title,
        reviewStatus: 'REVISION_REQUESTED',
      },
    ]);

    const firstRevisions = await requireClients()
      .adminA.get(`/api/v1/submissions/${first.id}/revisions`)
      .expect(200);
    expect(firstRevisions.body as RevisionBody[]).toEqual([
      expect.objectContaining({
        revision: 0,
        submissionText: 'attempt one',
      }),
    ]);
  }, 60_000);

  it('reports disabled storage capability without secrets and rejects uploads with a safe error', async () => {
    const capabilities = await requireClients()
      .memberAuthor.get('/api/v1/files/capabilities')
      .expect(200);
    expect(capabilities.body).toEqual({
      enabled: false,
      maxFiles: MAX_ATTACHMENT_FILES,
      maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
      allowedMimeTypes: [...ALLOWED_FILE_MIME_TYPES].sort(),
    });
    expect(JSON.stringify(capabilities.body)).not.toMatch(
      /cloudinary|api_secret|api_key|cloud_name/i,
    );

    const task = await createReviewTask('storage disabled upload');
    const upload = await requireClients()
      .adminA.post(`/api/v1/tasks/${task.id}/attachments`)
      .attach(
        'files',
        Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n'),
        { filename: 'evidence.pdf', contentType: 'application/pdf' },
      )
      .expect(503);
    expect(upload.body).toMatchObject({
      code: APP_ERROR_CODE.FILE_STORAGE_UNAVAILABLE,
    });
  }, 60_000);

  async function createReviewTask(
    label: string,
    dueAt = futureDate(),
  ): Promise<{ id: string; title: string }> {
    const title = `R1 ${label} -${tag}`;
    const response = await requireClients()
      .adminA.post('/api/v1/tasks')
      .send({
        title,
        description: 'R1 submission workflow fixture',
        priority: 'MEDIUM',
        dueAt,
        scope: TaskScope.TEAM,
        teamId: teamAPublicId,
        responsibleUserId: requireAccounts().memberAuthor.publicId,
        completionMode: TaskCompletionMode.REVIEW_REQUIRED,
      })
      .expect(201);
    return { id: (response.body as { id: string }).id, title };
  }

  async function startAndSubmit(
    taskId: string,
    submissionText: string,
  ): Promise<SubmissionBody> {
    await requireClients()
      .memberAuthor.post(`/api/v1/tasks/${taskId}/start`)
      .expect(201);
    const response = await requireClients()
      .memberAuthor.post(`/api/v1/tasks/${taskId}/submissions`)
      .send({ submissionText })
      .expect(201);
    return response.body as SubmissionBody;
  }

  async function internalTaskId(publicId: string): Promise<string> {
    const task = await requirePrisma().task.findUniqueOrThrow({
      where: { publicId },
      select: { id: true },
    });
    return task.id;
  }

  function requireClients(): Record<keyof Accounts, SessionClient> {
    if (!clients) throw new Error('HTTP clients were not initialized');
    return clients;
  }

  function requireAccounts(): Accounts {
    if (!accounts) throw new Error('Fixture accounts were not initialized');
    return accounts;
  }

  function requirePrisma(): PrismaService {
    if (!prisma) throw new Error('PrismaService was not initialized');
    return prisma;
  }
});
