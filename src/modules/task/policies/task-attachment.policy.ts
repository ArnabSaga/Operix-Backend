import {
  TaskDistributionStatus,
  TaskScope,
  TaskStatus,
  UserRole,
} from '../../../../generated/prisma/enums.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';
import { resolveTaskMutationAuthority } from './task-mutation-authority.policy.js';

export type TaskAttachmentMutationDecision =
  | { allowed: true; authority: TaskAttachmentMutationAuthority }
  | { allowed: false; reason: 'FORBIDDEN' | 'LOCKED' };

export const TASK_ATTACHMENT_AUTHORITY = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  OWNER_ADMIN: 'OWNER_ADMIN',
  RESPONSIBLE_USER: 'RESPONSIBLE_USER',
  /**
   * A responsible ADMIN on a GLOBAL Task.
   *
   * Deliberately distinct from `OWNER_ADMIN` so claiming organization-wide work
   * can never be confused with administrative authority, and so the uploader
   * ownership lane is explicit rather than inferred from a role.
   */
  RESPONSIBLE_ADMIN_GLOBAL: 'RESPONSIBLE_ADMIN_GLOBAL',
} as const;

export type TaskAttachmentMutationAuthority =
  (typeof TASK_ATTACHMENT_AUTHORITY)[keyof typeof TASK_ATTACHMENT_AUTHORITY];

interface TaskAttachmentAuthoritySource {
  scope: TaskScope;
  teamId: string | null;
  createdById: string;
  team: { adminId: string } | null;
  responsibleUserId: string | null;
}

interface TaskAttachmentEditabilitySource {
  scope: TaskScope;
  status: TaskStatus;
  startedAt: Date | null;
  distribution: { status: TaskDistributionStatus } | null;
}

export function resolveTaskAttachmentMutationAuthority(
  viewer: OperixViewer,
  task: TaskAttachmentAuthoritySource,
): TaskAttachmentMutationAuthority | null {
  if (viewer.role === UserRole.SUPER_ADMIN) {
    return TASK_ATTACHMENT_AUTHORITY.SUPER_ADMIN;
  }

  // Administrative authority follows the current Team administration
  // relationship for a Team bound Task (the constant keeps its historical
  // `OWNER_ADMIN` name and now means "current Team Admin"), and the unchanged
  // creator rule for a Teamless Task. A historical creator never qualifies for
  // a Team bound Task, so a former Team Admin loses this authority immediately.
  if (
    viewer.role === UserRole.ADMIN &&
    resolveTaskMutationAuthority(viewer, task) !== null
  ) {
    return TASK_ATTACHMENT_AUTHORITY.OWNER_ADMIN;
  }

  if (
    (viewer.role === UserRole.MEMBER ||
      (viewer.role === UserRole.ADMIN &&
        task.scope === TaskScope.INDIVIDUAL)) &&
    task.responsibleUserId === viewer.userId
  ) {
    return TASK_ATTACHMENT_AUTHORITY.RESPONSIBLE_USER;
  }

  // A responsible ADMIN participates in GLOBAL execution exactly like a
  // responsible MEMBER: same lifecycle window, same uploader-scoped deletion,
  // same post-distribution exception. This grants no administrative authority.
  if (
    viewer.role === UserRole.ADMIN &&
    task.scope === TaskScope.GLOBAL &&
    task.responsibleUserId === viewer.userId
  ) {
    return TASK_ATTACHMENT_AUTHORITY.RESPONSIBLE_ADMIN_GLOBAL;
  }

  return null;
}

/**
 * Authorities that may only delete the attachment they uploaded themselves.
 *
 * One predicate keeps the policy and the service in step, so a future authority
 * cannot silently inherit delete-any capability by omission.
 */
export function isUploaderScopedAttachmentAuthority(
  authority: TaskAttachmentMutationAuthority,
): boolean {
  return (
    authority === TASK_ATTACHMENT_AUTHORITY.RESPONSIBLE_USER ||
    authority === TASK_ATTACHMENT_AUTHORITY.RESPONSIBLE_ADMIN_GLOBAL
  );
}

export function canMutateTaskAttachments(
  viewer: OperixViewer,
  task: TaskAttachmentAuthoritySource,
): boolean {
  return resolveTaskAttachmentMutationAuthority(viewer, task) !== null;
}

export function isTaskAttachmentLifecycleEditable(
  task: TaskAttachmentEditabilitySource,
): boolean {
  return (
    task.status === TaskStatus.DRAFT ||
    task.status === TaskStatus.PENDING ||
    (task.status === TaskStatus.ASSIGNED && task.startedAt === null) ||
    task.status === TaskStatus.IN_PROGRESS
  );
}

export function areTaskAttachmentsEditable(
  task: TaskAttachmentEditabilitySource,
): boolean {
  return isTaskAttachmentLifecycleEditable(task);
}

export function getTaskAttachmentMutationDecision(
  viewer: OperixViewer,
  task: TaskAttachmentAuthoritySource & TaskAttachmentEditabilitySource,
): TaskAttachmentMutationDecision {
  const authority = resolveTaskAttachmentMutationAuthority(viewer, task);

  if (!authority) {
    return { allowed: false, reason: 'FORBIDDEN' };
  }

  if (!isTaskAttachmentLifecycleEditable(task)) {
    return { allowed: false, reason: 'LOCKED' };
  }

  if (task.distribution?.status === TaskDistributionStatus.SENT) {
    const responsibleUserGlobalException =
      task.scope === TaskScope.GLOBAL &&
      (authority === TASK_ATTACHMENT_AUTHORITY.RESPONSIBLE_USER ||
        authority === TASK_ATTACHMENT_AUTHORITY.RESPONSIBLE_ADMIN_GLOBAL);

    if (!responsibleUserGlobalException) {
      return { allowed: false, reason: 'LOCKED' };
    }
  }

  return { allowed: true, authority };
}
