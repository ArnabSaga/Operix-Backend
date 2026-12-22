import type { Task } from '../../../generated/prisma/client.js';
import type {
  TaskBatchRecipientMode,
  TaskBatchScope,
  TaskCompletionMode,
  TaskRecurrenceFrequency,
  TaskReminderStatus,
  TaskDistributionStatus,
  TaskScope,
  UserRole,
} from '../../../generated/prisma/enums.js';
import type { PaginationMeta } from '../../shared/pagination/pagination.interface.js';
import type { BulkRecipientEligibility } from './task-bulk-recipients.js';

interface SafeTaskUserResponse {
  id: string;
  name: string;
  role: UserRole;
  employeeId: string | null;
  designation: string | null;
}

export interface TaskRecurrenceSummary {
  id: string;
  frequency: TaskRecurrenceFrequency;
  nextOccurrenceAt: Date;
  reminderLeadMinutes: number | null;
  distributionLeadMinutes: number | null;
  isActive: boolean;
}

export type SafeTaskResponse = Pick<
  Task,
  | 'referenceCode'
  | 'title'
  | 'description'
  | 'remarks'
  | 'priority'
  | 'status'
  | 'dueAt'
  | 'startedAt'
  | 'completedAt'
  | 'cancelledAt'
  | 'createdAt'
  | 'updatedAt'
> & {
  id: string;
  owner: SafeTaskUserResponse;
  responsible: SafeTaskUserResponse | null;
  reviewer: SafeTaskUserResponse | null;
  batchId: string | null;
  scope: TaskScope;
  team: { id: string; name: string } | null;
  categoryId: string | null;
  scheduledStartAt: Date | null;
  completionMode: TaskCompletionMode;
  completionNote: string | null;
  allowSelfClaim: boolean;
  occurrenceKey: string | null;
  recurrence: TaskRecurrenceSummary | null;
  reminder: {
    status: TaskReminderStatus;
    scheduledAt: Date;
    sentAt: Date | null;
  } | null;
  distribution: {
    status: TaskDistributionStatus;
    scheduledAt: Date;
    sentAt: Date | null;
  } | null;
  isOverdue: boolean;
};

export interface PaginatedTaskResponse {
  data: SafeTaskResponse[];
  meta: PaginationMeta;
}

export interface BulkTaskResponse {
  batchId: string;
  recipients: {
    total: number;
    admins: number;
    members: number;
  };
  createdTasks: number;
}

/**
 * Read-only answer for `GET /tasks/bulk/recipients`. `eligibility` is identical
 * to the evaluation the create command performs inside its transaction.
 *
 * `reviewers` is bounded and contains public User UUIDs only, and only for an
 * audience the caller is authorized to inspect. Creation never trusts it; it
 * rebuilds the same plan inside the transaction.
 */
export interface BulkRecipientPreviewPerson {
  id: string;
  name: string;
  role: UserRole;
  team: { id: string; name: string } | null;
  designation: string | null;
}

export interface BulkRecipientPreviewResponse {
  scope: TaskBatchScope;
  recipientMode: TaskBatchRecipientMode;
  team: { id: string; name: string } | null;
  eligibility: BulkRecipientEligibility;
  recipients: BulkRecipientPreviewPerson[];
  recipientsTruncated: boolean;
  reviewers: {
    id: string;
    role: UserRole;
    recipientCount: number;
  }[];
  reviewersTruncated: boolean;
}

export interface BulkRecipientOption {
  id: string;
  name: string;
  role: UserRole;
  team: { id: string; name: string } | null;
  designation: string | null;
}

export interface SafeTaskCategoryResponse {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
}

export interface SafeTaskStatusHistoryResponse {
  taskId: string;
  fromStatus: Task['status'] | null;
  toStatus: Task['status'];
  changedBy: { id: string; name: string };
  notes: string | null;
  changedAt: Date;
}

export interface PaginatedTaskStatusHistoryResponse {
  data: SafeTaskStatusHistoryResponse[];
  meta: PaginationMeta;
}
