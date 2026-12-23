import { HttpStatus } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  TaskCompletionMode,
  TaskStatus,
  UserRole,
} from '../../../generated/prisma/enums.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import { isCurrentTeamAdmin } from '../task/policies/task-mutation-authority.policy.js';
import { REVIEW_ERROR_CODE } from './review.constant.js';
import { SUBMISSION_ERROR_CODE } from './submission.constant.js';

/**
 * Fields required to decide whether a Submission may be reviewed and to give
 * the reviewer enough context to act on it.
 *
 * Only operational data is selected here. Attachment storage details and any
 * other private identifier stay out of this shape on purpose, so callers cannot
 * leak them by accident.
 */
export const reviewableSubmissionSelect = {
  id: true,
  publicId: true,
  taskId: true,
  submittedById: true,
  version: true,
  submissionText: true,
  submittedAt: true,
  task: {
    select: {
      id: true,
      publicId: true,
      referenceCode: true,
      title: true,
      description: true,
      remarks: true,
      priority: true,
      status: true,
      dueAt: true,
      completionMode: true,
      teamId: true,
      reviewerUserId: true,
      team: { select: { adminId: true, publicId: true, name: true } },
    },
  },
} satisfies Prisma.TaskSubmissionSelect;

export type ReviewableSubmission = Prisma.TaskSubmissionGetPayload<{
  select: typeof reviewableSubmissionSelect;
}>;

/**
 * Narrow client surface accepted by the policy. Both the root Prisma client and
 * an interactive transaction satisfy it, so the same rules can run inside the
 * review transaction and outside it for read-only analysis.
 */
export type SubmissionReviewClient = Pick<
  PrismaService,
  'taskSubmission' | 'taskReview'
>;

/**
 * Role gate for review: `ADMIN` or `SUPER_ADMIN`. `MEMBER` is denied.
 *
 * The authoritative check is {@link hasReviewAuthority} inside
 * `resolveReviewableSubmission`: a Team bound Task belongs to the Admin who
 * currently administers that Team, and a Teamless Task to its named reviewer.
 * Neither role bypasses that check.
 */
export function assertReviewAuthority(viewer: OperixViewer): void {
  if (viewer.role !== UserRole.ADMIN && viewer.role !== UserRole.SUPER_ADMIN) {
    throw new AppException(
      HttpStatus.FORBIDDEN,
      APP_ERROR_CODE.FORBIDDEN,
      'You do not have access to this resource.',
    );
  }
}

/**
 * Active review authority.
 *
 * - A Task that belongs to a Team (`teamId != null`) is reviewable by the Admin
 *   who currently administers that Team. A historical `Task.reviewerUserId`
 *   never grants Team review authority, so a former Team Admin loses it the
 *   moment the Team is handed over and a newly appointed Team Admin gains it.
 * - A Teamless Task keeps the named-reviewer rule unchanged.
 * - `SUPER_ADMIN` is not widened: because `Team.adminId` always references an
 *   ADMIN, a Super Admin holds Team review authority only when they are the
 *   named reviewer of a Teamless Task, exactly as before.
 */
export function hasReviewAuthority(
  viewer: OperixViewer,
  task: {
    teamId: string | null;
    reviewerUserId: string | null;
    team: { adminId: string } | null;
  },
): boolean {
  if (task.teamId !== null) {
    return isCurrentTeamAdmin(viewer, task.team);
  }

  return task.reviewerUserId !== null && task.reviewerUserId === viewer.userId;
}

/**
 * Resolves the Submission a reviewer may act on right now, or throws the same
 * stable errors the review workflow already exposes.
 *
 * Order is part of the contract: a missing or foreign Submission is masked as
 * `SUBMISSION_NOT_FOUND`, while a real but non-actionable Submission is
 * `REVIEW_NOT_ALLOWED`. Callers that only read (for example the AI assistant)
 * reuse this function so their authority can never drift from the real one.
 */
export async function resolveReviewableSubmission(
  client: SubmissionReviewClient,
  viewer: OperixViewer,
  submissionId: string,
): Promise<ReviewableSubmission> {
  const submission = await client.taskSubmission.findFirst({
    where: {
      publicId: submissionId,
    },
    select: reviewableSubmissionSelect,
  });

  if (!submission) {
    throw submissionNotFound();
  }

  if (submission.task.completionMode === TaskCompletionMode.DIRECT) {
    throw reviewNotAllowed();
  }

  if (
    submission.task.teamId === null &&
    submission.task.reviewerUserId === null
  ) {
    throw reviewNotAllowed();
  }

  if (!hasReviewAuthority(viewer, submission.task)) {
    throw submissionNotFound();
  }

  const latestSubmission = await client.taskSubmission.findFirst({
    where: {
      taskId: submission.taskId,
    },
    orderBy: {
      version: 'desc',
    },
    select: {
      id: true,
    },
  });

  if (latestSubmission?.id !== submission.id) {
    throw reviewNotAllowed();
  }

  const existingReview = await client.taskReview.findFirst({
    where: {
      submissionId: submission.id,
    },
    select: {
      id: true,
    },
  });

  if (existingReview) {
    throw reviewNotAllowed();
  }

  if (
    submission.task.status !== TaskStatus.SUBMITTED &&
    submission.task.status !== TaskStatus.RESUBMITTED
  ) {
    throw reviewNotAllowed();
  }

  return submission;
}

function submissionNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    SUBMISSION_ERROR_CODE.SUBMISSION_NOT_FOUND,
    'Submission not found.',
  );
}

function reviewNotAllowed(): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    REVIEW_ERROR_CODE.REVIEW_NOT_ALLOWED,
    'Submission is not reviewable.',
  );
}
