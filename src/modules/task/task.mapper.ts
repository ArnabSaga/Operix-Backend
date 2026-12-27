import type { Prisma, Task } from '../../../generated/prisma/client.js';
import {
  TaskScope,
  TaskStatus,
  UserRole,
} from '../../../generated/prisma/enums.js';
import type { TaskReadVisibility } from './policies/task-scope.policy.js';
import type {
  SafeTaskResponse,
  TaskRecurrenceSummary,
} from './task.interface.js';

import { taskSelect } from './task.select.js';
export type TaskResponseSource = Prisma.TaskGetPayload<{
  select: typeof taskSelect;
}>;

export interface TaskRecurrenceSummarySource {
  publicId: string;
  frequency: TaskRecurrenceSummary['frequency'];
  nextOccurrenceAt: Date;
  reminderLeadMinutes: number | null;
  distributionLeadMinutes: number | null;
  isActive: boolean;
}

export function mapTaskRecurrenceSummary(
  recurrence: TaskRecurrenceSummarySource,
): TaskRecurrenceSummary {
  return {
    id: recurrence.publicId,
    frequency: recurrence.frequency,
    nextOccurrenceAt: recurrence.nextOccurrenceAt,
    reminderLeadMinutes: recurrence.reminderLeadMinutes ?? null,
    distributionLeadMinutes: recurrence.distributionLeadMinutes ?? null,
    isActive: recurrence.isActive,
  };
}

export function isTaskOverdue(
  task: Pick<Task, 'dueAt' | 'status'>,
  now: Date,
): boolean {
  return (
    task.dueAt !== null &&
    task.dueAt < now &&
    task.status !== TaskStatus.DRAFT &&
    task.status !== TaskStatus.COMPLETED &&
    task.status !== TaskStatus.CANCELLED
  );
}

/**
 * Viewer identity used by the Stage B1 organization-wide Global redaction rule
 * and by the Stage B-R1 Open Claim discovery rule.
 */
export interface TaskRedactionContext {
  visibility: TaskReadVisibility;
  viewerUserId: string;
  viewerRole: UserRole;
  /**
   * `true` when the viewer may read this Task **only** because it is a claimable
   * Open Claim in their current Team. Such a viewer is not the owner, not the
   * responsible user and holds no Team authority, so the response is reduced to
   * what is needed to decide whether to claim it.
   */
  discoveryOnly?: boolean;
}

/**
 * Organization-only Global redaction.
 *
 * Redaction exists **only** for a GLOBAL Task read through the new
 * organization-wide read permission (`ORGANIZATION`). Everything else keeps the
 * full response it already had today:
 *
 *  - `NARROW` reads are never redacted (an internal caller can only see what
 *    the narrow predicate already permits).
 *  - TEAM and INDIVIDUAL Tasks are never redacted merely because the read
 *    controller selected `ORGANIZATION`.
 *  - SUPER_ADMIN keeps full authority.
 *  - The Task owner and the current responsible user keep full detail.
 *  - A current Team Admin keeps full detail (defence in depth: GLOBAL Tasks are
 *    Teamless, so this branch is not reachable today).
 */
/**
 * Discovery-only redaction.
 *
 * A viewer who can read a Task only through the Open Claim pool keeps the
 * decision facts (title, description, remarks, priority, due date, scope, Team,
 * owner, reviewer, attachment-free metadata) but loses the private operational
 * fields: internal completion notes, reminder state and every `employeeId`
 * exposed on the response.
 *
 * Organization-only Global redaction keeps its Stage B1 shape and does not start
 * hiding reviewer employee ids.
 */
export function shouldRedactTask(
  task: TaskResponseSource,
  context: TaskRedactionContext,
): boolean {
  if (context.discoveryOnly === true) return true;
  if (context.visibility !== 'ORGANIZATION') return false;
  if (task.scope !== TaskScope.GLOBAL) return false;
  if (context.viewerRole === UserRole.SUPER_ADMIN) return false;
  if (task.createdById === context.viewerUserId) return false;

  const activeAssignment = task.assignments?.[0];
  if (activeAssignment?.responsibleUserId === context.viewerUserId) {
    return false;
  }

  if (task.team?.adminId && task.team.adminId === context.viewerUserId) {
    return false;
  }

  return true;
}

export function mapTaskResponse(
  task: TaskResponseSource,
  now: Date,
  redaction?: TaskRedactionContext,
): SafeTaskResponse {
  const redact = redaction ? shouldRedactTask(task, redaction) : false;
  const discoveryOnly = redaction?.discoveryOnly === true;

  return {
    id: task.publicId,
    referenceCode: task.referenceCode,
    title: task.title,
    description: task.description,
    remarks: task.remarks,
    priority: task.priority,
    status: task.status,
    dueAt: task.dueAt,
    startedAt: task.startedAt,
    completedAt: task.completedAt,
    cancelledAt: task.cancelledAt,
    scheduledStartAt: task.scheduledStartAt,
    completionMode: task.completionMode,
    completionNote: redact ? null : task.completionNote,
    allowSelfClaim: task.allowSelfClaim,
    occurrenceKey: task.occurrenceKey,
    scope: task.scope,
    team: task.team ? { id: task.team.publicId, name: task.team.name } : null,
    categoryId: task.category?.publicId ?? null,
    owner: task.createdBy
      ? {
          id: task.createdBy.publicId,
          name: task.createdBy.name,
          role: task.createdBy.role,
          employeeId: redact ? null : (task.createdBy.employeeId ?? null),
          designation: task.createdBy.designation ?? null,
        }
      : {
          id: '',
          name: 'Unknown Creator',
          role: UserRole.MEMBER,
          employeeId: null,
          designation: null,
        },
    responsible: task.assignments?.[0]?.responsibleUser
      ? {
          id: task.assignments[0].responsibleUser.publicId,
          name: task.assignments[0].responsibleUser.name,
          role: task.assignments[0].responsibleUser.role,
          employeeId: redact
            ? null
            : (task.assignments[0].responsibleUser.employeeId ?? null),
          designation: task.assignments[0].responsibleUser.designation ?? null,
        }
      : null,
    reviewer: task.reviewer
      ? {
          id: task.reviewer.publicId,
          name: task.reviewer.name,
          role: task.reviewer.role,
          employeeId: discoveryOnly ? null : (task.reviewer.employeeId ?? null),
          designation: task.reviewer.designation ?? null,
        }
      : null,
    batchId: task.batch?.publicId ?? null,
    recurrence: task.recurrence?.publicId
      ? mapTaskRecurrenceSummary(task.recurrence)
      : null,
    reminder: redact ? null : task.reminder,
    distribution: task.distribution,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    isOverdue: isTaskOverdue(task, now),
  };
}
