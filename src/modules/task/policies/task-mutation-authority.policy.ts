import { UserRole } from '../../../../generated/prisma/enums.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';

/**
 * Fields every administrative mutation authority decision needs.
 *
 * `teamId`, `createdById` and `team.adminId` are the only inputs: the decision
 * follows the *current* Team administration relationship, never a historical
 * creator attribution.
 */
export const taskMutationAuthoritySelect = {
  teamId: true,
  createdById: true,
  team: { select: { adminId: true } },
} as const;

/**
 * Shared shape accepted by the policy.
 *
 * Both `Task` and `TaskRecurrence` expose these three fields with the same
 * names, so one predicate serves every administrative mutation path and no
 * service duplicates the Team rule.
 */
export interface TaskMutationAuthoritySource {
  teamId: string | null;
  createdById: string;
  team: { adminId: string } | null;
}

export const TASK_MUTATION_AUTHORITY = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  TEAM_ADMIN: 'TEAM_ADMIN',
  OWNER: 'OWNER',
} as const;

export type TaskMutationAuthority =
  (typeof TASK_MUTATION_AUTHORITY)[keyof typeof TASK_MUTATION_AUTHORITY];

/**
 * The canonical "this viewer currently administers that Team" predicate.
 *
 * `Team.adminId` always references an eligible active Admin
 * (`TeamService.resolveActiveAdminId`), and the viewer must hold the ADMIN role
 * themselves. Shared by Task mutation authority and Submission review authority
 * so the rule exists in exactly one place.
 */
export function isCurrentTeamAdmin(
  viewer: OperixViewer,
  team: { adminId: string } | null | undefined,
): boolean {
  return viewer.role === UserRole.ADMIN && team?.adminId === viewer.userId;
}

/**
 * Resolves administrative mutation authority for a Task or recurrence series.
 *
 * - `SUPER_ADMIN` keeps organization wide authority.
 * - A Team bound record (`teamId != null`) belongs to the Admin who currently
 *   administers that Team (`Team.adminId`). A historical `createdById` match
 *   never grants authority, so a former Team Admin loses it immediately and a
 *   newly appointed Team Admin gains it.
 * - A Teamless record keeps the pre-A3 creator rule unchanged: the Admin who
 *   created it remains authoritative, and no new Admin global permission is
 *   introduced.
 * - `MEMBER` receives no administrative authority here; Member rights are
 *   responsible-user rights resolved by the caller.
 *
 * A Team without an eligible active Admin therefore yields `null` for every
 * Admin and remains manageable only through the `SUPER_ADMIN` override.
 */
export function resolveTaskMutationAuthority(
  viewer: OperixViewer,
  task: TaskMutationAuthoritySource,
): TaskMutationAuthority | null {
  if (viewer.role === UserRole.SUPER_ADMIN) {
    return TASK_MUTATION_AUTHORITY.SUPER_ADMIN;
  }

  if (viewer.role !== UserRole.ADMIN) {
    return null;
  }

  if (task.teamId !== null) {
    return isCurrentTeamAdmin(viewer, task.team)
      ? TASK_MUTATION_AUTHORITY.TEAM_ADMIN
      : null;
  }

  return task.createdById === viewer.userId
    ? TASK_MUTATION_AUTHORITY.OWNER
    : null;
}

export function hasTaskMutationAuthority(
  viewer: OperixViewer,
  task: TaskMutationAuthoritySource,
): boolean {
  return resolveTaskMutationAuthority(viewer, task) !== null;
}
