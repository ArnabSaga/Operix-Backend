import type { UserRole, UserStatus } from '../../../generated/prisma/enums.js';
import type { ProfileEditableField } from './profile.constant.js';

/**
 * UI-USER-PROFILE-B1.
 *
 * Public, viewer-scoped profile contract. `id` is the User public UUID; the
 * internal database id is never serialized. Team summaries expose the Team
 * public UUID and its stored name only.
 */

export interface ProfileTeamSummary {
  id: string;
  name: string;
}

export interface UserProfileResponse {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  employeeId: string | null;
  designation: string | null;
  role: UserRole;
  status: UserStatus;
  passwordSetupRequired: boolean;
  team: ProfileTeamSummary | null;
  administeredTeams: ProfileTeamSummary[];
  editableFields: ProfileEditableField[];
  createdAt: Date;
  updatedAt: Date;
}
