import { TaskReviewAction } from '../../../generated/prisma/enums.js';
import { mapSubmissionAttachmentResponse } from '../file/file.mapper.js';
import type { SafeSubmissionResponse } from './submission.interface.js';
import type { UserRole } from '../../../generated/prisma/enums.js';

export interface SubmissionResponseSource {
  id: string;
  publicId: string;
  taskId: string;
  submittedById: string;
  task: { publicId: string; title: string };
  submittedBy: {
    publicId: string;
    name?: string;
    role?: UserRole;
    employeeId?: string | null;
    designation?: string | null;
  } | null;
  version: number;
  editRevision: number;
  submissionText: string | null;
  submittedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  lastEditedBy: { publicId: string; name: string } | null;
  attachments?: {
    id: string;
    file: {
      id: string;
      publicId: string;
      originalName: string;
      mimeType: string;
      sizeBytes: number;
      uploadedById: string;
      uploadedBy: { publicId: string; name: string };
      createdAt: Date;
    };
  }[];
  reviews?: {
    action: TaskReviewAction;
    reviewedAt: Date;
    reviewer: { publicId: string; name: string };
  }[];
}

export function mapSubmissionResponse(
  submission: SubmissionResponseSource,
): SafeSubmissionResponse {
  const latestReview = submission.reviews?.[0] ?? null;
  return {
    id: submission.publicId,
    taskId: submission.task?.publicId ?? '',
    taskTitle: submission.task.title,
    submittedById: submission.submittedBy?.publicId ?? submission.submittedById,
    submittedBy: submission.submittedBy
      ? {
          id: submission.submittedBy.publicId,
          name: submission.submittedBy.name ?? 'Unknown member',
          role: submission.submittedBy.role,
          employeeId: submission.submittedBy.employeeId ?? null,
          designation: submission.submittedBy.designation ?? null,
        }
      : null,
    version: submission.version,
    editRevision: submission.editRevision,
    submissionText: submission.submissionText,
    submittedAt: submission.submittedAt,
    createdAt: submission.createdAt,
    updatedAt: submission.updatedAt,
    lastEditedBy: submission.lastEditedBy
      ? {
          id: submission.lastEditedBy.publicId,
          name: submission.lastEditedBy.name,
        }
      : null,
    attachments: submission.attachments
      ? submission.attachments.map(mapSubmissionAttachmentResponse)
      : [],
    reviewStatus: latestReview
      ? latestReview.action === TaskReviewAction.APPROVE
        ? 'APPROVED'
        : 'REVISION_REQUESTED'
      : 'PENDING_REVIEW',
    reviewedAt: latestReview?.reviewedAt ?? null,
    reviewedBy: latestReview
      ? {
          id: latestReview.reviewer.publicId,
          name: latestReview.reviewer.name,
        }
      : null,
  };
}
