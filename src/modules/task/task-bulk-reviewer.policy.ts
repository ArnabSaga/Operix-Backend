import {
  TaskBatchScope,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import {
  evaluateTeamAdminReviewer,
  type BulkRecipient,
  type BulkRecipientBlocker,
} from './task-bulk-recipients.js';

/**
 * The minimal user facts reviewer resolution needs. `id` is the server-private
 * key; public identifiers never appear here.
 */
export interface BulkReviewerPerson {
  id: string;
  role: UserRole;
  status: UserStatus;
}

export interface BulkReviewerSummary {
  id: string;
  role: UserRole;
  recipientCount: number;
}

/**
 * Authoritative reviewer resolution for one Everyone batch.
 *
 * The plan is pure: preview, creation and recurring occurrence generation all
 * build it from the same inputs and then evaluate/materialize the same result,
 * so the three paths cannot drift.
 */
export interface BulkReviewerPlan {
  /** recipient internal id -> reviewer internal id */
  assignments: ReadonlyMap<string, string>;
  reviewers: BulkReviewerSummary[];
  blockers: BulkRecipientBlocker[];
}

export interface BulkReviewerPlanInput {
  scope: TaskBatchScope;
  recipients: readonly BulkRecipient[];
  creator: BulkReviewerPerson;
  /**
   * A deterministic independent Super Admin, resolved by the caller with a
   * stable order. Required only when the creator is a recipient (an Admin
   * creating a Team batch that includes themselves).
   */
  independentSuperAdmin: BulkReviewerPerson | null;
}

export function isEligibleSuperAdminReviewer(
  person: BulkReviewerPerson | null,
): person is BulkReviewerPerson {
  return (
    person !== null &&
    person.role === UserRole.SUPER_ADMIN &&
    person.status === UserStatus.ACTIVE
  );
}

/**
 * Resolves one reviewer per recipient.
 *
 * Rules:
 * - Member with a current Team -> the current Team Admin (validated role/status).
 * - Teamless Member in a GLOBAL batch -> the creating Super Admin.
 * - ADMIN recipient -> the creating Super Admin, or an independent Super Admin
 *   when the creator is that recipient.
 * - A Teamless Member is invalid for a TEAM audience.
 * - `reviewerUserId` may never equal the responsible user.
 */
export function buildBulkReviewerPlan(
  input: BulkReviewerPlanInput,
): BulkReviewerPlan {
  const creatorReviewer = isEligibleSuperAdminReviewer(input.creator)
    ? input.creator
    : null;
  const independentSuperAdmin = isEligibleSuperAdminReviewer(
    input.independentSuperAdmin,
  )
    ? input.independentSuperAdmin
    : null;

  const assignments = new Map<string, string>();
  const blockers: BulkRecipientBlocker[] = [];
  const counts = new Map<string, { role: UserRole; recipientCount: number }>();

  for (const recipient of input.recipients) {
    const team =
      recipient.role === UserRole.MEMBER
        ? (recipient.teamMembership?.team ?? null)
        : null;

    let reviewerId: string | null = null;
    let reviewerRole: UserRole | null = null;
    let blocker: BulkRecipientBlocker | null = null;

    if (team !== null) {
      const teamAdminBlock = evaluateTeamAdminReviewer(team.admin);
      if (teamAdminBlock) {
        blocker = {
          id: recipient.publicId,
          reason: teamAdminBlock,
          teamId: team.publicId,
        };
      } else {
        reviewerId = team.admin.id;
        reviewerRole = team.admin.role;
      }
    } else if (recipient.role === UserRole.MEMBER) {
      // A Teamless Member is a legal GLOBAL recipient and is reviewed by the
      // creating Super Admin. It is never a legal TEAM recipient.
      if (input.scope === TaskBatchScope.TEAM) {
        blocker = {
          id: recipient.publicId,
          reason: 'NO_TEAM_MEMBERSHIP',
          teamId: null,
        };
      } else {
        reviewerId = creatorReviewer?.id ?? independentSuperAdmin?.id ?? null;
        reviewerRole =
          creatorReviewer?.role ?? independentSuperAdmin?.role ?? null;
        if (reviewerId === null) {
          blocker = {
            id: recipient.publicId,
            reason: 'NO_INDEPENDENT_REVIEWER',
            teamId: null,
          };
        }
      }
    } else {
      // ADMIN recipient. The creating Super Admin reviews unless they are the
      // recipient themselves, in which case an independent Super Admin does.
      reviewerId = creatorReviewer?.id ?? independentSuperAdmin?.id ?? null;
      reviewerRole =
        creatorReviewer?.role ?? independentSuperAdmin?.role ?? null;
      if (reviewerId === null) {
        blocker = {
          id: recipient.publicId,
          reason: 'NO_INDEPENDENT_REVIEWER',
          teamId: null,
        };
      }
    }

    if (
      reviewerId !== null &&
      reviewerId === recipient.id &&
      blocker === null
    ) {
      // Self-review is prohibited for every recipient, including the one
      // defensive path where a creator could otherwise review themselves.
      const fallback =
        independentSuperAdmin !== null &&
        independentSuperAdmin.id !== recipient.id
          ? independentSuperAdmin
          : null;

      if (fallback === null) {
        blocker = {
          id: recipient.publicId,
          reason: 'NO_INDEPENDENT_REVIEWER',
          teamId: null,
        };
      } else {
        reviewerId = fallback.id;
        reviewerRole = fallback.role;
      }
    }

    if (blocker !== null || reviewerId === null || reviewerRole === null) {
      blockers.push(
        blocker ?? {
          id: recipient.publicId,
          reason: 'NO_INDEPENDENT_REVIEWER',
          teamId: null,
        },
      );
      continue;
    }

    assignments.set(recipient.id, reviewerId);
    const existing = counts.get(reviewerId);
    if (existing) {
      existing.recipientCount += 1;
    } else {
      counts.set(reviewerId, { role: reviewerRole, recipientCount: 1 });
    }
  }

  const reviewers = [...counts.entries()]
    .map(([id, value]) => ({
      id,
      role: value.role,
      recipientCount: value.recipientCount,
    }))
    .sort((left, right) => {
      const roleOrder = (role: UserRole) =>
        role === UserRole.SUPER_ADMIN ? 0 : 1;
      return (
        roleOrder(left.role) - roleOrder(right.role) ||
        left.id.localeCompare(right.id)
      );
    });

  return { assignments, reviewers, blockers };
}
