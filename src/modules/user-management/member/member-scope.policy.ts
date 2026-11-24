import { UserRole, UserStatus } from '../../../../generated/prisma/enums.js';
import type { Prisma } from '../../../../generated/prisma/client.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';

export function buildMemberScopeWhere(
  viewer: OperixViewer,
): Prisma.UserWhereInput {
  if (viewer.role === UserRole.SUPER_ADMIN) {
    return {
      role: UserRole.MEMBER,
    };
  }

  return {
    role: UserRole.MEMBER,
    teamMembership: {
      teamId: {
        in: viewer.scope.type === 'ADMIN' ? viewer.scope.teamIds : [],
      },
    },
  };
}

/**
 * Live administrative Member predicate for mutations.
 *
 * `buildMemberScopeWhere` compares against the viewer's *request-start* Team
 * snapshot (`viewer.scope.teamIds`). That is acceptable for read scopes, but a
 * write must be authorized against the Team administration relationship that
 * is current when the write executes, otherwise a Team reassignment or a Member
 * transfer committed mid-request could be bypassed by a stale snapshot.
 *
 * This predicate reads the relation instead: a Member qualifies only when their
 * current Team is administered by the viewer right now. The two forms are
 * equivalent whenever no Team has changed hands, because `viewer.scope.teamIds`
 * is itself built from `Team.adminId`.
 */
export function buildManagedMemberWhere(
  viewer: OperixViewer,
): Prisma.UserWhereInput {
  if (viewer.role === UserRole.SUPER_ADMIN) {
    return {
      role: UserRole.MEMBER,
    };
  }

  return {
    role: UserRole.MEMBER,
    teamMembership: {
      team: {
        adminId: viewer.userId,
      },
    },
  };
}

/**
 * Extra predicate for a Team-scoped Member list.
 *
 * Only an active Member whose *current* Team membership matches the requested
 * Team can qualify, which is the same eligibility `TaskService`
 * (`resolveResponsibleUser`) enforces when a Task is actually assigned.
 *
 * The filter is combined with {@link buildMemberScopeWhere}, so a Team the
 * viewer does not administer matches nothing: no Members and no Team metadata
 * are disclosed, and the response shape is identical to an empty page.
 */
export function buildMemberTeamFilterWhere(
  teamId: string,
): Prisma.UserWhereInput {
  return {
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
    teamMembership: {
      team: {
        publicId: teamId,
      },
    },
  };
}

/**
 * Member list predicate.
 *
 * Without `teamId` this is exactly the previous behavior. With `teamId` the
 * Team predicate is added, never substituted, so the viewer scope always holds.
 */
export function buildMemberListWhere(
  viewer: OperixViewer,
  teamId?: string,
): Prisma.UserWhereInput {
  const scopeWhere = buildMemberScopeWhere(viewer);

  if (!teamId) {
    return scopeWhere;
  }

  return {
    AND: [scopeWhere, buildMemberTeamFilterWhere(teamId)],
  };
}
