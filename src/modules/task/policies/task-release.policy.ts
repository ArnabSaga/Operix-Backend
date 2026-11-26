import { TaskScope, TaskStatus } from '../../../../generated/prisma/enums.js';

/**
 * Scopes that may ever be voluntarily released.
 *
 * `INDIVIDUAL` is the Assign Everyone child scope. Those Tasks are created by an
 * administrator on someone's behalf, so releasing one is an administrative
 * decision, not the assignee's. Excluding the scope here (rather than only in
 * the service) keeps the rule in exactly one place.
 */
export const RELEASABLE_TASK_SCOPES: readonly TaskScope[] = [
  TaskScope.GLOBAL,
  TaskScope.TEAM,
];

/** Why the current responsible user may not release this Task. */
export type TaskReleaseBlockReason =
  | 'TASK_NOT_ASSIGNED'
  | 'WORK_ALREADY_STARTED'
  | 'RECURRING_TASK'
  | 'SCOPE_NOT_RELEASABLE'
  | 'SELF_CLAIM_NOT_ENABLED';

export interface TaskReleaseFacts {
  status: TaskStatus;
  scope: TaskScope;
  startedAt: Date | null;
  recurrenceId: string | null;
  allowSelfClaim: boolean;
}

export type TaskReleaseEligibility =
  { allowed: true } | { allowed: false; reason: TaskReleaseBlockReason };

/**
 * Authoritative voluntary-release eligibility.
 *
 * Voluntary release only returns work the actor personally claimed. Every rule
 * below therefore protects a different accepted contract:
 *
 * - `ASSIGNED` + `startedAt === null`: work in progress is never discarded, and
 *   the TaskStatusHistory stays a linear `PENDING → ASSIGNED → PENDING` record.
 * - `recurrenceId === null`: a recurring occurrence belongs to its series, whose
 *   `defaultResponsibleUserId` is the operational source of truth.
 * - `GLOBAL`/`TEAM` only: every INDIVIDUAL Task is an Assign Everyone child.
 * - `allowSelfClaim === true`: this is the claim-provenance invariant. Every
 *   non-claim assignment writer forces `allowSelfClaim` to `false`
 *   (`assignTask`, bulk child creation, and creation with a responsible user),
 *   and `claimTask` never changes it. An active assignment on a Task whose
 *   `allowSelfClaim` is still `true` can therefore only have come from a claim,
 *   which is exactly the work a person may give back.
 */
export function evaluateTaskRelease(
  task: TaskReleaseFacts,
): TaskReleaseEligibility {
  if (task.status !== TaskStatus.ASSIGNED) {
    return { allowed: false, reason: 'TASK_NOT_ASSIGNED' };
  }
  if (task.startedAt !== null) {
    return { allowed: false, reason: 'WORK_ALREADY_STARTED' };
  }
  if (task.recurrenceId !== null) {
    return { allowed: false, reason: 'RECURRING_TASK' };
  }
  if (!RELEASABLE_TASK_SCOPES.includes(task.scope)) {
    return { allowed: false, reason: 'SCOPE_NOT_RELEASABLE' };
  }
  if (!task.allowSelfClaim) {
    return { allowed: false, reason: 'SELF_CLAIM_NOT_ENABLED' };
  }

  return { allowed: true };
}

/** The single active assignment fact release authorization depends on. */
export interface TaskReleaseAssignment {
  id: string;
  responsibleUserId: string;
  unassignedAt: Date | null;
}

/**
 * Release is authorized only for the current responsible user.
 *
 * This is deliberately *ownership* authority, not administrative authority:
 * organization-wide GLOBAL visibility, Team administration and Super Admin
 * status grant nothing here. The service re-reads the assignment inside the
 * serializable transaction so a stale request snapshot can never authorize a
 * release after a reassignment.
 */
export function isCurrentResponsibleActor(
  actorUserId: string,
  assignment: TaskReleaseAssignment,
): boolean {
  return (
    assignment.unassignedAt === null &&
    assignment.responsibleUserId === actorUserId
  );
}
