import type { Prisma } from '../../../generated/prisma/client.js';
import { PROFILE_EDITABLE_FIELDS } from './profile.constant.js';
import type { UserProfileResponse } from './profile.interface.js';
import { profileSelect } from './profile.select.js';

export type SelectedProfile = Prisma.UserGetPayload<{
  select: typeof profileSelect;
}>;

export function mapUserProfile(profile: SelectedProfile): UserProfileResponse {
  const membership = profile.teamMembership?.team;

  return {
    id: profile.publicId,
    name: profile.name,
    email: profile.email,
    emailVerified: profile.emailVerified,
    image: profile.image,
    employeeId: profile.employeeId,
    designation: profile.designation,
    role: profile.role,
    status: profile.status,
    passwordSetupRequired: profile.passwordSetupRequired,
    team: membership
      ? {
          id: membership.publicId,
          name: membership.name,
        }
      : null,
    administeredTeams: profile.administeredTeams.map((team) => ({
      id: team.publicId,
      name: team.name,
    })),
    // Returned as a copy so a consumer cannot mutate the shared constant.
    editableFields: [...PROFILE_EDITABLE_FIELDS],
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}
