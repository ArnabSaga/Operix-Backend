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

  return null;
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
    const responsibleMemberGlobalException =
      task.scope === TaskScope.GLOBAL &&
      viewer.role === UserRole.MEMBER &&
      authority === TASK_ATTACHMENT_AUTHORITY.RESPONSIBLE_USER;

    if (!responsibleMemberGlobalException) {
      return { allowed: false, reason: 'LOCKED' };
    }
  }

  return { allowed: true, authority };
}
