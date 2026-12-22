import type {
  TaskPriority,
  TaskReviewAction,
  TaskStatus,
} from '../../../generated/prisma/enums.js';

export interface SafeReviewResponse {
  submissionId: string;
  reviewer: { id: string; name: string };
  action: TaskReviewAction;
  feedback: string | null;
  reviewedAt: Date;
  createdAt: Date;
}

/**
 * One actionable pending review discovered by the authorized reviewer queue.
 * Every identifier is a public UUID.
 */
export interface PendingReviewItem {
  submissionId: string;
  taskId: string;
  taskTitle: string;
  taskStatus: TaskStatus;
  priority: TaskPriority;
  dueAt: Date | null;
  team: { id: string; name: string } | null;
  submittedBy: { id: string; name: string } | null;
  version: number;
  editRevision: number;
  submittedAt: Date;
}
