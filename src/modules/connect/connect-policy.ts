import {
  ChatChannelVisibility,
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';

/**
 * CONNECT-B2 permission policy.
 *
 * These pure functions implement the owner-approved V1 communication policy and
 * are deliberately free of I/O so the full matrix can be unit tested:
 *
 *   Super Admin  may start a DM with any active user.
 *   Admin        may start a DM with Super Admins, other Admins, and Members of
 *                a Team that Admin administers.
 *   Member       may start a DM with Super Admins, their own Team Admin, and
 *                Members of their own Team.
 *   Teamless Member may start a DM with Super Admins only.
 *   Nobody may start a DM with themselves or with a non-ACTIVE account.
 *   Super Admin has no automatic read access to unrelated direct conversations.
 *
 * Channel visibility:
 *   ORGANIZATION  discoverable to active users, membership required to read.
 *   TEAM          discoverable only to live Team members or the Team Admin.
 *   PRIVATE       invitation only; never discoverable or self-joinable.
 */

export type DirectMessageDenial = 'SELF' | 'TARGET_INACTIVE' | 'NOT_ELIGIBLE';

export interface DirectMessageViewer {
  userId: string;
  role: UserRole;
  teamId: string | null;
  teamAdminId: string | null;
  administeredTeamIds: readonly string[];
}

export interface DirectMessageTarget {
  userId: string;
  role: UserRole;
  status: UserStatus;
  teamId: string | null;
}

export interface ChannelPolicyViewer {
  userId: string;
  role: UserRole;
  teamId: string | null;
  administeredTeamIds: readonly string[];
}

export interface ChannelPolicyRecord {
  visibility: ChatChannelVisibility;
  teamId: string | null;
  ownerId: string;
}

/** `null` means the direct message may be created. */
export function evaluateDirectMessageEligibility(
  viewer: DirectMessageViewer,
  target: DirectMessageTarget,
): DirectMessageDenial | null {
  if (viewer.userId === target.userId) {
    return 'SELF';
  }

  if (target.status !== UserStatus.ACTIVE) {
    return 'TARGET_INACTIVE';
  }

  if (viewer.role === UserRole.SUPER_ADMIN) {
    return null;
  }

  if (viewer.role === UserRole.ADMIN) {
    if (
      target.role === UserRole.SUPER_ADMIN ||
      target.role === UserRole.ADMIN
    ) {
      return null;
    }

    if (
      target.role === UserRole.MEMBER &&
      target.teamId !== null &&
      viewer.administeredTeamIds.includes(target.teamId)
    ) {
      return null;
    }

    return 'NOT_ELIGIBLE';
  }

  // Member. A Super Admin is always reachable.
  if (target.role === UserRole.SUPER_ADMIN) {
    return null;
  }

  // The Member's own Team Admin.
  if (
    target.role === UserRole.ADMIN &&
    viewer.teamAdminId !== null &&
    target.userId === viewer.teamAdminId
  ) {
    return null;
  }

  // Same-Team Members.
  if (
    target.role === UserRole.MEMBER &&
    viewer.teamId !== null &&
    target.teamId === viewer.teamId
  ) {
    return null;
  }

  return 'NOT_ELIGIBLE';
}

export function isTeamScopedForViewer(
  viewer: ChannelPolicyViewer,
  teamId: string | null,
): boolean {
  if (!teamId) {
    return false;
  }

  if (viewer.role === UserRole.ADMIN) {
    return viewer.administeredTeamIds.includes(teamId);
  }

  if (viewer.role === UserRole.MEMBER) {
    return viewer.teamId === teamId;
  }

  // Super Admin is not implicitly a Team member or Team administrator.
  return false;
}

export function canCreateChannel(
  viewer: ChannelPolicyViewer,
  visibility: ChatChannelVisibility,
  teamId: string | null,
): boolean {
  if (visibility === ChatChannelVisibility.PRIVATE) {
    return true;
  }

  if (visibility === ChatChannelVisibility.ORGANIZATION) {
    return (
      viewer.role === UserRole.SUPER_ADMIN || viewer.role === UserRole.ADMIN
    );
  }

  if (visibility === ChatChannelVisibility.TEAM) {
    if (!teamId) {
      return false;
    }

    if (viewer.role === UserRole.SUPER_ADMIN) {
      return true;
    }

    return (
      viewer.role === UserRole.ADMIN &&
      viewer.administeredTeamIds.includes(teamId)
    );
  }

  return false;
}

export function canDiscoverChannel(
  viewer: ChannelPolicyViewer,
  channel: ChannelPolicyRecord,
  isParticipant: boolean,
): boolean {
  if (isParticipant) {
    return true;
  }

  if (channel.visibility === ChatChannelVisibility.ORGANIZATION) {
    return true;
  }

  if (channel.visibility === ChatChannelVisibility.TEAM) {
    return isTeamScopedForViewer(viewer, channel.teamId);
  }

  return false;
}

export function canJoinChannel(
  viewer: ChannelPolicyViewer,
  channel: ChannelPolicyRecord,
): boolean {
  if (channel.visibility === ChatChannelVisibility.ORGANIZATION) {
    return true;
  }

  if (channel.visibility === ChatChannelVisibility.TEAM) {
    return isTeamScopedForViewer(viewer, channel.teamId);
  }

  // PRIVATE channels grow through explicit invitations only.
  return false;
}

export function isChannelAdmin(
  viewerId: string,
  channel: ChannelPolicyRecord,
  viewerRole: ChatParticipantRole | null,
): boolean {
  if (channel.ownerId === viewerId) {
    return true;
  }

  return viewerRole === ChatParticipantRole.ADMIN;
}

export interface TeamChannelOwnerInput {
  viewerId: string;
  viewerRole: UserRole;
  teamAdminId: string;
  teamAdminStatus: UserStatus;
}

/**
 * CONNECT-R1 — operational owner for a newly created TEAM channel.
 *
 * The B2 creation contract makes the creator the owner and participant. That is
 * correct for an ADMIN who administers the Team, but a SUPER_ADMIN may create a
 * TEAM channel for a Team they do not administer. Keeping the Super Admin as
 * owner would produce an owner who can never pass the live Team gate and can
 * therefore never read, rename, invite or transfer the channel.
 *
 * A Super Admin must not receive implicit message access, so the only safe
 * owner is the Team's current administrator: they already belong to the Team
 * and could have created the channel themselves under the approved policy.
 *
 * Returns `null` when the Team's administrator is not ACTIVE, because creating
 * the channel would leave it unmanageable. This helper only selects an eligible
 * existing owner; it grants no new authority to anyone.
 */
export function resolveTeamChannelOwner(
  input: TeamChannelOwnerInput,
): string | null {
  if (input.viewerRole === UserRole.ADMIN) {
    return input.viewerId;
  }

  if (input.teamAdminId === input.viewerId) {
    return input.viewerId;
  }

  return input.teamAdminStatus === UserStatus.ACTIVE ? input.teamAdminId : null;
}
