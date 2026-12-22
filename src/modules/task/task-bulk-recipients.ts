import { HttpStatus } from '@nestjs/common';
import {
  TaskBatchScope,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import { AppException } from '../../shared/errors/app.exception.js';
import { TASK_ERROR_CODE } from './task.constant.js';

/**
 * Upper bound on the number of blocked recipients echoed in a diagnostic
 * payload. The full count is always reported separately, so a large
 * organization can never inflate an error response.
 */
export const BULK_BLOCKED_RECIPIENT_LIMIT = 10;

/** Why a bulk recipient set cannot be materialized. */
export type BulkEligibilityReason =
  | 'NO_ACTIVE_RECIPIENTS'
  | 'MEMBER_WITHOUT_ACTIVE_REVIEWER'
  | 'INDEPENDENT_REVIEWER_UNAVAILABLE'
  | 'TEAM_WITHOUT_ACTIVE_ADMIN'
  | 'TEAM_UNAVAILABLE';

/** Why one specific Member cannot receive a review-required Task. */
export type BulkRecipientBlockReason =
  | 'NO_TEAM_MEMBERSHIP'
  | 'TEAM_ADMIN_NOT_ADMIN'
  | 'TEAM_ADMIN_INACTIVE'
  | 'NO_INDEPENDENT_REVIEWER';

export interface BulkTeamAdmin {
  id: string;
  role: UserRole;
  status: UserStatus;
}

export interface BulkRecipientTeam {
  id: string;
  publicId: string;
  name: string;
  admin: BulkTeamAdmin;
}

/**
 * A resolved bulk recipient. `id` is the server-private key and exists only so
 * the write phase can persist rows; every diagnostic payload is built from
 * `publicId` exclusively.
 */
export interface BulkRecipient {
  id: string;
  publicId: string;
  name: string;
  email: string;
  role: UserRole;
  designation?: string | null;
  teamMembership: { team: BulkRecipientTeam } | null;
}

export interface BulkRecipientBlocker {
  id: string;
  reason: BulkRecipientBlockReason;
  teamId: string | null;
}

export interface BulkRecipientCounts {
  admins: number;
  members: number;
  teamlessMembers: number;
  eligible: number;
  blocked: number;
}

export interface BulkRecipientEligibility {
  status: 'ELIGIBLE' | 'BLOCKED';
  reason: BulkEligibilityReason | null;
  counts: BulkRecipientCounts;
  blocked: BulkRecipientBlocker[];
  blockedTruncated: boolean;
}

/**
 * Structured `details` attached to `409 TASK_NOT_ASSIGNABLE`. It contains
 * counts, public UUIDs, and block reasons only - never names, emails, or
 * server-private identifiers.
 */
export interface BulkRecipientDiagnostics {
  scope: TaskBatchScope;
  reason: BulkEligibilityReason;
  teamId: string | null;
  counts: BulkRecipientCounts;
  blocked: BulkRecipientBlocker[];
  blockedTruncated: boolean;
}

const EMPTY_COUNTS: BulkRecipientCounts = {
  admins: 0,
  members: 0,
  teamlessMembers: 0,
  eligible: 0,
  blocked: 0,
};

/**
 * Pure reviewer test shared by Team resolution, preview, and materialization so
 * the three paths can never drift.
 */
export function evaluateTeamAdminReviewer(
  admin: Pick<BulkTeamAdmin, 'role' | 'status'>,
): BulkRecipientBlockReason | null {
  if (admin.role !== UserRole.ADMIN) return 'TEAM_ADMIN_NOT_ADMIN';
  if (admin.status !== UserStatus.ACTIVE) return 'TEAM_ADMIN_INACTIVE';
  return null;
}

/**
 * Pure evaluation of a resolved recipient set and the reviewer plan computed
 * for it. It never queries and never mutates, which is what lets the read-only
 * preview reuse the exact rules the create command applies inside its
 * transaction.
 *
 * `reviewerBlockers` is the authoritative source of per-recipient blockers; the
 * recipient shape alone is no longer sufficient because a Teamless Member is
 * eligible whenever an independent reviewer exists.
 */
export function evaluateBulkRecipients(
  scope: TaskBatchScope,
  recipients: readonly BulkRecipient[],
  reviewerBlockers: readonly BulkRecipientBlocker[],
): BulkRecipientEligibility {
  const admins = recipients.filter(
    (recipient) => recipient.role === UserRole.ADMIN,
  ).length;
  const members = recipients.length - admins;
  const teamlessMembers = recipients.filter(
    (recipient) =>
      recipient.role === UserRole.MEMBER && recipient.teamMembership === null,
  ).length;

  // Defensive guards that must hold regardless of the caller: a per-recipient
  // blocker can never target an unknown recipient, and a Teamless recipient is
  // invalid only for a TEAM audience.
  const known = new Set(recipients.map((recipient) => recipient.publicId));
  const blockers = reviewerBlockers.filter((blocker) => known.has(blocker.id));
  if (scope === TaskBatchScope.TEAM) {
    for (const recipient of recipients) {
      if (
        recipient.role === UserRole.MEMBER &&
        recipient.teamMembership === null &&
        !blockers.some((blocker) => blocker.id === recipient.publicId)
      ) {
        blockers.push({
          id: recipient.publicId,
          reason: 'NO_TEAM_MEMBERSHIP',
          teamId: null,
        });
      }
    }
  }

  const blocked = blockers.length;
  const reason: BulkEligibilityReason | null =
    recipients.length === 0
      ? 'NO_ACTIVE_RECIPIENTS'
      : blocked > 0
        ? blockers.some(
            (blocker) => blocker.reason === 'NO_INDEPENDENT_REVIEWER',
          )
          ? 'INDEPENDENT_REVIEWER_UNAVAILABLE'
          : 'MEMBER_WITHOUT_ACTIVE_REVIEWER'
        : null;
  const bounded = blockers.slice(0, BULK_BLOCKED_RECIPIENT_LIMIT);

  return {
    status: reason === null ? 'ELIGIBLE' : 'BLOCKED',
    reason,
    counts: {
      admins,
      members,
      teamlessMembers,
      eligible: recipients.length - blocked,
      blocked,
    },
    blocked: bounded,
    blockedTruncated: blocked > bounded.length,
  };
}

export function buildBulkRecipientDiagnostics(
  scope: TaskBatchScope,
  eligibility: BulkRecipientEligibility,
  teamId: string | null = null,
): BulkRecipientDiagnostics {
  return {
    scope,
    reason: eligibility.reason ?? 'NO_ACTIVE_RECIPIENTS',
    teamId,
    counts: eligibility.counts,
    blocked: eligibility.blocked,
    blockedTruncated: eligibility.blockedTruncated,
  };
}

/** Eligibility for a Team that cannot be used as a batch audience. */
export function blockedTeamEligibility(
  scope: TaskBatchScope,
  reason: Extract<
    BulkEligibilityReason,
    'TEAM_WITHOUT_ACTIVE_ADMIN' | 'TEAM_UNAVAILABLE'
  >,
): BulkRecipientEligibility {
  return {
    status: 'BLOCKED',
    reason,
    counts: EMPTY_COUNTS,
    blocked: [],
    blockedTruncated: false,
  };
}

function messageForReason(reason: BulkEligibilityReason): string {
  switch (reason) {
    case 'NO_ACTIVE_RECIPIENTS':
      return 'No active Admin or Member recipients are available.';
    case 'MEMBER_WITHOUT_ACTIVE_REVIEWER':
      return 'Every active Member must have an active Team Admin reviewer.';
    case 'INDEPENDENT_REVIEWER_UNAVAILABLE':
      return 'Every recipient needs an independent reviewer, but no other active Super Admin is available.';
    case 'TEAM_WITHOUT_ACTIVE_ADMIN':
      return 'The selected Team must have an active Admin.';
    case 'TEAM_UNAVAILABLE':
      return 'The selected Team is unavailable.';
  }
}

function throwNotAssignable(
  scope: TaskBatchScope,
  reason: BulkEligibilityReason,
  eligibility: BulkRecipientEligibility,
  teamId: string | null,
): never {
  throw new AppException(
    HttpStatus.CONFLICT,
    TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
    messageForReason(reason),
    buildBulkRecipientDiagnostics(scope, eligibility, teamId),
  );
}

/**
 * Enforces the canonical all-or-nothing recipient policy. Messages and the
 * `409 / TASK_NOT_ASSIGNABLE` contract are unchanged; only `details` is added.
 */
export function assertBulkRecipientsEligible(
  scope: TaskBatchScope,
  eligibility: BulkRecipientEligibility,
  teamId: string | null = null,
): void {
  if (eligibility.status === 'ELIGIBLE' || eligibility.reason === null) return;

  throwNotAssignable(scope, eligibility.reason, eligibility, teamId);
}

/**
 * Throws the masked `TEAM_UNAVAILABLE` diagnostic. Used for an unknown Team and
 * for a Team the viewer is not authorized to inspect, so both are identical.
 */
export function throwTeamUnavailable(
  scope: TaskBatchScope,
  requestedTeamId: string | null,
): never {
  throwNotAssignable(
    scope,
    'TEAM_UNAVAILABLE',
    blockedTeamEligibility(scope, 'TEAM_UNAVAILABLE'),
    requestedTeamId,
  );
}

/**
 * Asserts that the resolved Team can serve as a batch audience and returns it
 * narrowed, so callers never rely on a non-null assertion.
 */
export function assertTeamAssignable<
  T extends { publicId: string; admin: BulkTeamAdmin },
>(scope: TaskBatchScope, team: T | null, requestedTeamId: string | null): T {
  if (!team) {
    throwNotAssignable(
      scope,
      'TEAM_UNAVAILABLE',
      blockedTeamEligibility(scope, 'TEAM_UNAVAILABLE'),
      requestedTeamId,
    );
  }
  if (evaluateTeamAdminReviewer(team.admin)) {
    throwNotAssignable(
      scope,
      'TEAM_WITHOUT_ACTIVE_ADMIN',
      blockedTeamEligibility(scope, 'TEAM_WITHOUT_ACTIVE_ADMIN'),
      team.publicId,
    );
  }
  return team;
}
