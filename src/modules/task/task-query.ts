import type { Prisma } from '../../../generated/prisma/client.js';
import { TaskStatus } from '../../../generated/prisma/enums.js';
import { TaskScope } from '../../../generated/prisma/enums.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import type { ListTaskQueryDto } from './dto/list-task-query.dto.js';
import { TaskSort } from './task.constant.js';
import {
  buildTaskDiscoveryScopeWhere,
  buildTaskReadScopeWhere,
  buildTaskScopeWhere,
  TASK_CLAIM_POOL_WHERE,
} from './policies/task-scope.policy.js';
import type { TaskReadVisibility } from './policies/task-scope.policy.js';

/**
 * Build the Task list predicate.
 *
 * `visibility` is an explicit authorization mode, not a DTO value. A
 * `scope=GLOBAL` query alone therefore never grants organization-wide
 * visibility: only `ORGANIZATION` does, and only for the GLOBAL branch.
 * Defaulting to `NARROW` keeps every internal caller fail-closed.
 *
 * `claimable=true` under `ORGANIZATION` is a third, dedicated read mode: the
 * Open Claim discovery pool (see `buildTaskDiscoveryScopeWhere`). It is never
 * reachable from an internal caller, because those never pass `ORGANIZATION`.
 */
export function buildTaskListWhere(
  viewer: OperixViewer,
  query: ListTaskQueryDto,
  now: Date,
  visibility: TaskReadVisibility = 'NARROW',
): Prisma.TaskWhereInput {
  const scopeWhere = resolveListScopeWhere(viewer, query, visibility);
  const filterConditions = buildTaskFilterConditions(query, now);
  const isScopeEmpty = Object.keys(scopeWhere).length === 0;

  return {
    AND: isScopeEmpty ? filterConditions : [scopeWhere, ...filterConditions],
  };
}

function resolveListScopeWhere(
  viewer: OperixViewer,
  query: ListTaskQueryDto,
  visibility: TaskReadVisibility,
): Prisma.TaskWhereInput {
  if (visibility === 'NARROW') return buildTaskScopeWhere(viewer);

  // The discovery pool always wins over the organization-wide GLOBAL branch:
  // an opted-in `claimable` read must never fall back to a broader read scope.
  if (query.claimable === true) return buildTaskDiscoveryScopeWhere(viewer);

  if (query.scope === TaskScope.GLOBAL) {
    return buildTaskReadScopeWhere(viewer, visibility);
  }

  return buildTaskScopeWhere(viewer);
}

export function getTaskOrderBy(
  sort: TaskSort = TaskSort.CREATED_AT_DESC,
): Prisma.TaskOrderByWithRelationInput[] {
  switch (sort) {
    case TaskSort.CREATED_AT_ASC:
      return [{ createdAt: 'asc' }, { id: 'asc' }];
    case TaskSort.DUE_AT_ASC:
      return [{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }];
    case TaskSort.DUE_AT_DESC:
      return [{ dueAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }];
    case TaskSort.PRIORITY_ASC:
      return [{ priority: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }];
    case TaskSort.PRIORITY_DESC:
      return [{ priority: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }];
    case TaskSort.CREATED_AT_DESC:
    default:
      return [{ createdAt: 'desc' }, { id: 'desc' }];
  }
}

function buildTaskFilterConditions(
  query: ListTaskQueryDto,
  now: Date,
): Prisma.TaskWhereInput[] {
  const conditions: Prisma.TaskWhereInput[] = [];

  if (query.scope) {
    conditions.push({ scope: query.scope });
  } else if (query.teamId) {
    conditions.push({ scope: TaskScope.TEAM });
  }

  if (query.status) {
    conditions.push({
      status: query.status,
    });
  }

  if (query.priority) {
    conditions.push({
      priority: query.priority,
    });
  }

  // Discovery predicate for the Open Claim pool. It mirrors the claim mutation
  // preconditions so the list can never advertise a Task that `claimTask` would
  // reject. It is a read-only narrowing condition.
  if (query.claimable === true) {
    conditions.push(TASK_CLAIM_POOL_WHERE);
  }

  if (query.teamId) {
    conditions.push({
      team: { publicId: query.teamId },
    });
  }

  if (query.responsibleUserId) {
    conditions.push({
      assignments: {
        some: {
          responsibleUser: { publicId: query.responsibleUserId },
          unassignedAt: null,
        },
      },
    });
  }

  if (query.ownerId) {
    conditions.push({ createdBy: { publicId: query.ownerId } });
  }

  if (query.recurrenceId) {
    conditions.push({ recurrence: { publicId: query.recurrenceId } });
  }

  if (query.recurrenceFrequency) {
    conditions.push({ recurrence: { frequency: query.recurrenceFrequency } });
  }

  if (query.overdue === true) {
    conditions.push({
      dueAt: {
        lt: now,
      },
      status: {
        notIn: [TaskStatus.DRAFT, TaskStatus.COMPLETED, TaskStatus.CANCELLED],
      },
    });
  }

  if (query.overdue === false) {
    conditions.push({
      OR: [
        {
          dueAt: null,
        },
        {
          dueAt: {
            gte: now,
          },
        },
        {
          status: {
            in: [TaskStatus.DRAFT, TaskStatus.COMPLETED, TaskStatus.CANCELLED],
          },
        },
      ],
    });
  }

  // Upcoming deadline rows are active Tasks with a future due date. The
  // predicate is applied after the authorization scope so the panel can never
  // count or expose unauthorized Tasks.
  if (query.upcoming === true) {
    conditions.push({
      dueAt: {
        gte: now,
      },
      status: {
        notIn: [TaskStatus.DRAFT, TaskStatus.COMPLETED, TaskStatus.CANCELLED],
      },
    });
  }

  if (query.q) {
    conditions.push({
      OR: [
        {
          referenceCode: {
            contains: query.q,
            mode: 'insensitive',
          },
        },
        {
          title: {
            contains: query.q,
            mode: 'insensitive',
          },
        },
        {
          description: {
            contains: query.q,
            mode: 'insensitive',
          },
        },
      ],
    });
  }

  return conditions;
}
