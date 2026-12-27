import type { Prisma } from '../../../../generated/prisma/client.js';
import { UserRole } from '../../../../generated/prisma/enums.js';
import { TaskScope } from '../../../../generated/prisma/enums.js';
import { TaskStatus } from '../../../../generated/prisma/enums.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';

/**
 * Explicit read-authorization mode for Task reads.
 *
 * `NARROW` is the pre-Stage-B behaviour and the fail-closed default. It must be
 * used by every internal caller (Ask Operix, exports, dashboards) that did not
 * deliberately opt in to organization-wide Global Task discovery.
 *
 * `ORGANIZATION` widens only the GLOBAL read branch. It never widens TEAM or
 * INDIVIDUAL reads, and it never grants mutation authority.
 */
export type TaskReadVisibility = 'NARROW' | 'ORGANIZATION';

export function buildTaskScopeWhere(
  viewer: OperixViewer,
): Prisma.TaskWhereInput {
  if (viewer.role === UserRole.SUPER_ADMIN) {
    return {};
  }

  // Drafts are private recovery work. Only Super Admins may read them.
  const nonDraft = { status: { not: TaskStatus.DRAFT } };

  if (viewer.role === UserRole.ADMIN) {
    return {
      AND: [
        nonDraft,
        {
          OR: [
            {
              teamId: {
                in: viewer.scope.type === 'ADMIN' ? viewer.scope.teamIds : [],
              },
            },
            {
              assignments: {
                some: {
                  responsibleUserId: viewer.userId,
                  unassignedAt: null,
                },
              },
            },
            // A named reviewer keeps Task access only for a Teamless Task. A Task
            // that belongs to a Team stays readable through the current Team scope
            // above, so a former Team Admin cannot keep reading it (or its history
            // and attachments) through the historical reviewer attribution.
            { reviewerUserId: viewer.userId, teamId: null },
          ],
        },
      ],
    };
  }

  return {
    AND: [
      nonDraft,
      {
        assignments: {
          some: {
            responsibleUserId: viewer.userId,
            unassignedAt: null,
          },
        },
      },
    ],
  };
}

/**
 * Read scope used by the public Task read endpoints.
 *
 * Stage B1 makes organization-visible GLOBAL Tasks discoverable by every active
 * authenticated user. That widening is expressed as a *separate* predicate so
 * `buildTaskScopeWhere` stays byte-identical for every existing caller.
 *
 * Only `ORGANIZATION` gains the additional GLOBAL branch, and only GLOBAL:
 * TEAM and INDIVIDUAL Tasks stay reachable exclusively through the narrow
 * predicate. SUPER_ADMIN already reads everything and keeps the empty filter.
 */
export function buildTaskReadScopeWhere(
  viewer: OperixViewer,
  visibility: TaskReadVisibility,
): Prisma.TaskWhereInput {
  const narrowWhere = buildTaskScopeWhere(viewer);

  if (visibility === 'NARROW') return narrowWhere;
  if (viewer.role === UserRole.SUPER_ADMIN) return {};

  return {
    OR: [
      narrowWhere,
      {
        scope: TaskScope.GLOBAL,
        teamId: null,
        status: { not: TaskStatus.DRAFT },
      },
    ],
  };
}

/**
 * Read predicate for the Open Claim discovery pool.
 *
 * This is a **separate, explicitly opted-in** predicate. It never widens
 * `buildTaskScopeWhere` or any mutation policy, and only the public Task list
 * and detail reads reach it. It answers exactly one question: *which Tasks may
 * this viewer discover as claimable work?*
 *
 * - MEMBER: organization-wide GLOBAL work plus Open Claim Tasks of the Team the
 *   Member belongs to **right now**. Membership is resolved by a live relation
 *   filter, so a stale request snapshot or a removed Team identifier cannot keep
 *   discovery access after a transfer.
 * - ADMIN: GLOBAL only. Admin claiming is organization-wide execution work, so
 *   discovery must not become a TEAM self-claim path for Admins.
 * - SUPER_ADMIN: unchanged empty predicate (it already reads everything and has
 *   no self-claim path in V1).
 *
 * The caller must always combine this with `TASK_CLAIM_POOL_WHERE`. Keeping the
 * two separate lets the detail read reuse the exact list predicate without
 * duplicating eligibility rules.
 */
export function buildTaskDiscoveryScopeWhere(
  viewer: OperixViewer,
): Prisma.TaskWhereInput {
  if (viewer.role === UserRole.SUPER_ADMIN) return {};

  if (viewer.role === UserRole.ADMIN) {
    return {
      scope: TaskScope.GLOBAL,
      teamId: null,
      status: { not: TaskStatus.DRAFT },
    };
  }

  return {
    OR: [
      {
        scope: TaskScope.GLOBAL,
        teamId: null,
        status: { not: TaskStatus.DRAFT },
      },
      {
        scope: TaskScope.TEAM,
        team: { members: { some: { memberId: viewer.userId } } },
      },
    ],
  };
}

/**
 * The exact state a Task must be in for `claimTask` to accept it.
 *
 * One constant feeds the discovery list, the discovery detail fallback and the
 * `claimable` query filter, so the list can never advertise a Task the claim
 * mutation would reject. It is a read-only narrowing condition and grants no
 * claim authority, which stays role-gated in the mutation path.
 */
export const TASK_CLAIM_POOL_WHERE = {
  status: TaskStatus.PENDING,
  allowSelfClaim: true,
  recurrenceId: null,
  assignments: { none: { unassignedAt: null } },
} satisfies Prisma.TaskWhereInput;

export function buildTaskArtifactScopeWhere(
  viewer: OperixViewer,
): Prisma.TaskWhereInput {
  if (viewer.role === UserRole.SUPER_ADMIN) return {};
  return {
    OR: [
      {
        scope: TaskScope.GLOBAL,
        status: { not: TaskStatus.DRAFT },
      },
      {
        scope: TaskScope.TEAM,
        AND: [buildTaskScopeWhere(viewer)],
      },
      {
        scope: TaskScope.INDIVIDUAL,
        AND: [buildTaskScopeWhere(viewer)],
      },
    ],
  };
}

/**
 * Read scope for a recurrence series.
 *
 * A Team bound series is readable only through the viewer's *current* Team
 * relationship, resolved on every request:
 *  - ADMIN  -> currently administers that Team (`Team.adminId`)
 *  - MEMBER -> currently in that Team and still the series default responsible
 *
 * A GLOBAL series is readable only by its current default responsible.
 * `broadcastAll` deliberately does not widen this: organization visible
 * recurrence metadata is a Stage B contract, not a Stage A one.
 *
 * `createdById` never grants access, so a former Team Admin loses the series
 * together with the Team. `defaultResponsibleUserId` is never sufficient on
 * its own for a Team bound series: it is always combined with live membership,
 * so a Member who left the Team or was replaced is denied.
 */
export function buildRecurrenceScopeWhere(
  viewer: OperixViewer,
): Prisma.TaskRecurrenceWhereInput {
  if (viewer.role === UserRole.SUPER_ADMIN) {
    return {};
  }

  const globalSeries: Prisma.TaskRecurrenceWhereInput = {
    scope: TaskScope.GLOBAL,
    defaultResponsibleUserId: viewer.userId,
  };

  if (viewer.role === UserRole.ADMIN) {
    return {
      OR: [
        {
          scope: TaskScope.TEAM,
          team: { adminId: viewer.userId },
        },
        globalSeries,
      ],
    };
  }

  return {
    OR: [
      {
        scope: TaskScope.TEAM,
        team: { members: { some: { memberId: viewer.userId } } },
        defaultResponsibleUserId: viewer.userId,
      },
      globalSeries,
    ],
  };
}
