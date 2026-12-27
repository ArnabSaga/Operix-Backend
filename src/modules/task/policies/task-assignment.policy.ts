import { HttpStatus } from '@nestjs/common';
import type { PrismaTransactionClient } from '../../../shared/database/transaction-client.type.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';
import { APP_ERROR_CODE } from '../../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import { TaskStatus } from '../../../../generated/prisma/enums.js';
import { buildTaskScopeWhere } from './task-scope.policy.js';
import {
  hasTaskMutationAuthority,
  taskMutationAuthoritySelect,
} from './task-mutation-authority.policy.js';
import { TASK_ERROR_CODE } from '../task.constant.js';

export type TaskAssignmentPolicyClient = Pick<PrismaTransactionClient, 'task'>;

export const assignableTaskSelect = {
  id: true,
  publicId: true,
  referenceCode: true,
  title: true,
  description: true,
  remarks: true,
  priority: true,
  dueAt: true,
  reminder: {
    select: { status: true, scheduledAt: true, sentAt: true },
  },
  status: true,
  scope: true,
  ...taskMutationAuthoritySelect,
  completionMode: true,
  team: { select: { name: true, adminId: true } },
  category: { select: { id: true, name: true } },
  assignments: {
    where: { unassignedAt: null },
    select: { responsibleUserId: true },
    take: 2,
  },
} as const;

/**
 * Resolves the Task an Admin may reassign, or throws the stable errors the
 * assignment workflow exposes.
 *
 * Order is part of the contract:
 *  - a Task outside the viewer read scope is masked as `TASK_NOT_FOUND`, so a
 *    foreign Team's Task is indistinguishable from an absent one;
 *  - a readable Task without current Team authority is `403 FORBIDDEN`
 *    without disclosing Team structure;
 *  - responsibility stays locked outside `PENDING`/`ASSIGNED`.
 *
 * Authority follows the current Team administration relationship, never the
 * historical creator, so a former Team Admin is refused and a newly appointed
 * Team Admin is allowed. The same resolver backs the advisory AI recommendation
 * endpoint, which therefore inherits the rule without any other change.
 */
export async function resolveAssignableTask(
  client: TaskAssignmentPolicyClient,
  viewer: OperixViewer,
  taskPublicId: string,
) {
  const task = await client.task.findFirst({
    where: {
      AND: [{ publicId: taskPublicId }, buildTaskScopeWhere(viewer)],
    },
    select: assignableTaskSelect,
  });

  if (!task) {
    throw new AppException(
      HttpStatus.NOT_FOUND,
      TASK_ERROR_CODE.TASK_NOT_FOUND,
      'Task not found.',
    );
  }

  if (!hasTaskMutationAuthority(viewer, task)) {
    throw new AppException(
      HttpStatus.FORBIDDEN,
      APP_ERROR_CODE.FORBIDDEN,
      'You do not have access to this action.',
    );
  }

  if (
    task.status !== TaskStatus.DRAFT &&
    task.status !== TaskStatus.PENDING &&
    task.status !== TaskStatus.ASSIGNED
  ) {
    throw new AppException(
      HttpStatus.CONFLICT,
      TASK_ERROR_CODE.INVALID_TASK_TRANSITION,
      'Task responsibility is locked.',
    );
  }

  return task;
}
