/**
 * UI-USER-PROFILE-B1.
 *
 * Self-service profile policy. The database is the source of truth: a User owns
 * `name` and `designation` for their own account, while `email`, `employeeId`,
 * `role`, `status`, Team membership and credentials stay administrator or
 * authentication owned and are never writable through this module.
 */

export const PROFILE_ACTIVITY = {
  UPDATED: 'PROFILE_UPDATED',
} as const;

export const PROFILE_EDITABLE_FIELDS = ['name', 'designation'] as const;

export type ProfileEditableField = (typeof PROFILE_EDITABLE_FIELDS)[number];
