import type { Prisma } from '../../../../generated/prisma/client.js';
import {
  TaskScope,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';

/**
 * Self-claim reach by role and Task scope.
 *
 * MEMBER keeps the Stage A reach on every scope it could already claim; the
 * per-Task Team membership requirement is enforced separately by
 * `buildClaimantWhere` and has always been the same for every Member Task.
 *
 * ADMIN is deliberately limited to GLOBAL Tasks: claiming is execution work,
 * not administration, so an Admin may join open organization-wide work but may
 * never take ownership of a private TEAM or INDIVIDUAL Task.
 *
 * SUPER_ADMIN has no self-claim path in V1. The route guard already rejects it
 * and this predicate keeps that decision true if the guard ever changes.
 */
export function canRoleClaim(role: UserRole, scope: TaskScope): boolean {
  if (role === UserRole.MEMBER) return true;
  if (role === UserRole.ADMIN) return scope === TaskScope.GLOBAL;
  return false;
}

export interface ClaimTaskFacts {
  scope: TaskScope;
  teamId: string | null;
}

/**
 * Claimant lookup executed inside the claim transaction.
 *
 * Role, status and Team membership are re-read from the database here so a
 * stale request snapshot can never authorize a claim after a demotion,
 * deactivation or Team removal.
 *
 * ADMIN: no Team condition. The Task itself is GLOBAL (see `canRoleClaim`).
 * MEMBER: the historical membership rule, keyed on the Task's Team. A Teamless
 * Task keeps the Stage A behaviour of requiring no membership row.
 */
export function buildClaimantWhere(
  viewer: OperixViewer,
  task: ClaimTaskFacts,
): Prisma.UserWhereInput {
  if (viewer.role === UserRole.ADMIN) {
    return {
      id: viewer.userId,
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
    };
  }

  return {
    id: viewer.userId,
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
    ...(task.teamId ? { teamMembership: { teamId: task.teamId } } : {}),
  };
}
