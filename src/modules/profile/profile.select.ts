/**
 * UI-USER-PROFILE-B1.
 *
 * The explicit read projection for a self-service profile. It intentionally
 * selects no credential, session or Token column; `Account.password` and
 * `Session.token` are not reachable from this select.
 */
export const profileSelect = {
  id: true,
  publicId: true,
  name: true,
  email: true,
  emailVerified: true,
  image: true,
  employeeId: true,
  designation: true,
  role: true,
  status: true,
  passwordSetupRequired: true,
  createdAt: true,
  updatedAt: true,
  teamMembership: {
    select: {
      team: {
        select: {
          publicId: true,
          name: true,
        },
      },
    },
  },
  administeredTeams: {
    select: {
      publicId: true,
      name: true,
    },
    orderBy: {
      name: 'asc',
    },
  },
} as const;
