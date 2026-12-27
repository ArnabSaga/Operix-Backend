import type { TaskSubmission } from '../../../generated/prisma/client.js';
import type { UserRole } from '../../../generated/prisma/enums.js';
import type { PaginationMeta } from '../../shared/pagination/pagination.interface.js';
import type { SafeSubmissionAttachmentResponse } from '../file/file.interface.js';

export interface SafeSubmissionUserResponse {
  id: string;
  name: string;
  role?: UserRole;
  employeeId?: string | null;
  designation?: string | null;
}

export type SafeSubmissionBaseResponse = Pick<
  TaskSubmission,
  | 'id'
  | 'taskId'
  | 'submittedById'
  | 'version'
  | 'editRevision'
  | 'submissionText'
  | 'submittedAt'
  | 'createdAt'
  | 'updatedAt'
>;

export interface SafeSubmissionRevisionResponse {
  id: string;
  revision: number;
  submissionText: string | null;
  author: { id: string; name: string };
  createdAt: Date;
}

export type SubmissionReviewStatus =
  'PENDING_REVIEW' | 'APPROVED' | 'REVISION_REQUESTED';

export interface SafeSubmissionResponse extends SafeSubmissionBaseResponse {
  taskTitle: string;
  submittedBy?: SafeSubmissionUserResponse | null;
  attachments?: SafeSubmissionAttachmentResponse[];
  lastEditedBy?: { id: string; name: string } | null;
  reviewStatus: SubmissionReviewStatus;
  reviewedAt: Date | null;
  reviewedBy: { id: string; name: string } | null;
}
export interface PaginatedSubmissionResponse {
  data: SafeSubmissionResponse[];
  meta: PaginationMeta;
}
