import {
  ChatChannelVisibility,
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import {
  canCreateChannel,
  canDiscoverChannel,
  canJoinChannel,
  evaluateDirectMessageEligibility,
  isChannelAdmin,
  isTeamScopedForViewer,
  resolveTeamChannelOwner,
  type ChannelPolicyViewer,
  type DirectMessageTarget,
  type DirectMessageViewer,
} from '../../../src/modules/connect/connect-policy';

describe('CONNECT-B2 direct message policy', () => {
  const superAdmin: DirectMessageViewer = {
    userId: 'sa',
    role: UserRole.SUPER_ADMIN,
    teamId: null,
    teamAdminId: null,
    administeredTeamIds: [],
  };

  const admin: DirectMessageViewer = {
    userId: 'admin-a',
    role: UserRole.ADMIN,
    teamId: null,
    teamAdminId: null,
    administeredTeamIds: ['team-a'],
  };

  const member: DirectMessageViewer = {
    userId: 'member-a',
    role: UserRole.MEMBER,
    teamId: 'team-a',
    teamAdminId: 'admin-a',
    administeredTeamIds: [],
  };

  const teamlessMember: DirectMessageViewer = {
    userId: 'member-x',
    role: UserRole.MEMBER,
    teamId: null,
    teamAdminId: null,
    administeredTeamIds: [],
  };

  const target = (
    overrides: Partial<DirectMessageTarget> = {},
  ): DirectMessageTarget => ({
    userId: 'target',
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
    teamId: 'team-a',
    ...overrides,
  });

  it('lets a Super Admin reach any active user but never themselves', () => {
    expect(
      evaluateDirectMessageEligibility(
        superAdmin,
        target({ role: UserRole.MEMBER }),
      ),
    ).toBeNull();
    expect(
      evaluateDirectMessageEligibility(
        superAdmin,
        target({ role: UserRole.ADMIN }),
      ),
    ).toBeNull();
    expect(
      evaluateDirectMessageEligibility(
        superAdmin,
        target({ role: UserRole.SUPER_ADMIN }),
      ),
    ).toBeNull();
    expect(
      evaluateDirectMessageEligibility(superAdmin, target({ userId: 'sa' })),
    ).toBe('SELF');
    expect(
      evaluateDirectMessageEligibility(
        superAdmin,
        target({ status: UserStatus.SUSPENDED }),
      ),
    ).toBe('TARGET_INACTIVE');
  });

  it('limits an Admin to Super Admins, Admins and Members of administered Teams', () => {
    expect(
      evaluateDirectMessageEligibility(
        admin,
        target({ role: UserRole.SUPER_ADMIN }),
      ),
    ).toBeNull();
    expect(
      evaluateDirectMessageEligibility(
        admin,
        target({ role: UserRole.ADMIN, teamId: null }),
      ),
    ).toBeNull();
    expect(
      evaluateDirectMessageEligibility(
        admin,
        target({ role: UserRole.MEMBER, teamId: 'team-a' }),
      ),
    ).toBeNull();
    expect(
      evaluateDirectMessageEligibility(
        admin,
        target({ role: UserRole.MEMBER, teamId: 'team-b' }),
      ),
    ).toBe('NOT_ELIGIBLE');
    expect(
      evaluateDirectMessageEligibility(
        admin,
        target({ role: UserRole.MEMBER, teamId: null }),
      ),
    ).toBe('NOT_ELIGIBLE');
  });

  it('limits a Member to Super Admins, their own Team Admin and same-Team Members', () => {
    expect(
      evaluateDirectMessageEligibility(
        member,
        target({ role: UserRole.SUPER_ADMIN, teamId: null }),
      ),
    ).toBeNull();
    expect(
      evaluateDirectMessageEligibility(
        member,
        target({
          userId: 'admin-a',
          role: UserRole.ADMIN,
          teamId: null,
        }),
      ),
    ).toBeNull();
    expect(
      evaluateDirectMessageEligibility(
        member,
        target({ role: UserRole.MEMBER, teamId: 'team-a' }),
      ),
    ).toBeNull();
    expect(
      evaluateDirectMessageEligibility(
        member,
        target({
          userId: 'admin-b',
          role: UserRole.ADMIN,
          teamId: null,
        }),
      ),
    ).toBe('NOT_ELIGIBLE');
    expect(
      evaluateDirectMessageEligibility(
        member,
        target({ role: UserRole.MEMBER, teamId: 'team-b' }),
      ),
    ).toBe('NOT_ELIGIBLE');
  });

  it('allows a Teamless Member to reach only Super Admins', () => {
    expect(
      evaluateDirectMessageEligibility(
        teamlessMember,
        target({ role: UserRole.SUPER_ADMIN, teamId: null }),
      ),
    ).toBeNull();
    expect(
      evaluateDirectMessageEligibility(
        teamlessMember,
        target({ role: UserRole.ADMIN, teamId: null }),
      ),
    ).toBe('NOT_ELIGIBLE');
    expect(
      evaluateDirectMessageEligibility(
        teamlessMember,
        target({ role: UserRole.MEMBER, teamId: 'team-a' }),
      ),
    ).toBe('NOT_ELIGIBLE');
  });
});

describe('CONNECT-B2 channel policy', () => {
  const superAdmin: ChannelPolicyViewer = {
    userId: 'sa',
    role: UserRole.SUPER_ADMIN,
    teamId: null,
    administeredTeamIds: [],
  };
  const admin: ChannelPolicyViewer = {
    userId: 'admin-a',
    role: UserRole.ADMIN,
    teamId: null,
    administeredTeamIds: ['team-a'],
  };
  const member: ChannelPolicyViewer = {
    userId: 'member-a',
    role: UserRole.MEMBER,
    teamId: 'team-a',
    administeredTeamIds: [],
  };

  it('restricts channel creation by visibility', () => {
    expect(
      canCreateChannel(superAdmin, ChatChannelVisibility.ORGANIZATION, null),
    ).toBe(true);
    expect(
      canCreateChannel(admin, ChatChannelVisibility.ORGANIZATION, null),
    ).toBe(true);
    expect(
      canCreateChannel(member, ChatChannelVisibility.ORGANIZATION, null),
    ).toBe(false);

    expect(
      canCreateChannel(superAdmin, ChatChannelVisibility.TEAM, 'team-b'),
    ).toBe(true);
    expect(canCreateChannel(admin, ChatChannelVisibility.TEAM, 'team-a')).toBe(
      true,
    );
    expect(canCreateChannel(admin, ChatChannelVisibility.TEAM, 'team-b')).toBe(
      false,
    );
    expect(canCreateChannel(member, ChatChannelVisibility.TEAM, 'team-a')).toBe(
      false,
    );

    expect(canCreateChannel(member, ChatChannelVisibility.PRIVATE, null)).toBe(
      true,
    );
  });

  it('requires a Team id for TEAM visibility', () => {
    expect(canCreateChannel(superAdmin, ChatChannelVisibility.TEAM, null)).toBe(
      false,
    );
    expect(canCreateChannel(admin, ChatChannelVisibility.TEAM, null)).toBe(
      false,
    );
  });

  it('treats only Team membership or Team administration as Team scope', () => {
    expect(isTeamScopedForViewer(member, 'team-a')).toBe(true);
    expect(isTeamScopedForViewer(member, 'team-b')).toBe(false);
    expect(isTeamScopedForViewer(admin, 'team-a')).toBe(true);
    expect(isTeamScopedForViewer(admin, 'team-b')).toBe(false);
    expect(isTeamScopedForViewer(superAdmin, 'team-a')).toBe(false);
    expect(isTeamScopedForViewer(member, null)).toBe(false);
  });

  it('keeps discovery separate from read access', () => {
    const organization = {
      visibility: ChatChannelVisibility.ORGANIZATION,
      teamId: null,
      ownerId: 'someone',
    };
    const team = {
      visibility: ChatChannelVisibility.TEAM,
      teamId: 'team-a',
      ownerId: 'someone',
    };
    const privateChannel = {
      visibility: ChatChannelVisibility.PRIVATE,
      teamId: null,
      ownerId: 'someone',
    };

    expect(canDiscoverChannel(member, organization, false)).toBe(true);
    expect(canDiscoverChannel(member, team, false)).toBe(true);
    expect(canDiscoverChannel(member, privateChannel, false)).toBe(false);
    expect(canDiscoverChannel(member, privateChannel, true)).toBe(true);

    // A Super Admin is neither a Team member nor a Team administrator.
    expect(canDiscoverChannel(superAdmin, team, false)).toBe(false);
    expect(canDiscoverChannel(superAdmin, privateChannel, false)).toBe(false);
  });

  it('only allows self-join for Organization and eligible Team channels', () => {
    expect(
      canJoinChannel(member, {
        visibility: ChatChannelVisibility.ORGANIZATION,
        teamId: null,
        ownerId: 'someone',
      }),
    ).toBe(true);
    expect(
      canJoinChannel(member, {
        visibility: ChatChannelVisibility.TEAM,
        teamId: 'team-a',
        ownerId: 'someone',
      }),
    ).toBe(true);
    expect(
      canJoinChannel(member, {
        visibility: ChatChannelVisibility.TEAM,
        teamId: 'team-b',
        ownerId: 'someone',
      }),
    ).toBe(false);
    expect(
      canJoinChannel(member, {
        visibility: ChatChannelVisibility.PRIVATE,
        teamId: null,
        ownerId: 'someone',
      }),
    ).toBe(false);
  });

  it('treats the owner and ADMIN participants as channel administrators', () => {
    const channel = {
      visibility: ChatChannelVisibility.PRIVATE,
      teamId: null,
      ownerId: 'owner',
    };

    expect(isChannelAdmin('owner', channel, ChatParticipantRole.MEMBER)).toBe(
      true,
    );
    expect(isChannelAdmin('other', channel, ChatParticipantRole.ADMIN)).toBe(
      true,
    );
    expect(isChannelAdmin('other', channel, ChatParticipantRole.MEMBER)).toBe(
      false,
    );
    expect(isChannelAdmin('other', channel, null)).toBe(false);
  });
});

describe('CONNECT-R1 TEAM channel creation owner', () => {
  it('keeps an ADMIN creator as the operational owner', () => {
    expect(
      resolveTeamChannelOwner({
        viewerId: 'admin-a',
        viewerRole: UserRole.ADMIN,
        teamAdminId: 'admin-a',
        teamAdminStatus: UserStatus.ACTIVE,
      }),
    ).toBe('admin-a');

    // The creator's own inactive row is still refused by the account guard,
    // never by granting the channel to somebody else silently.
    expect(
      resolveTeamChannelOwner({
        viewerId: 'admin-a',
        viewerRole: UserRole.ADMIN,
        teamAdminId: 'admin-a',
        teamAdminStatus: UserStatus.SUSPENDED,
      }),
    ).toBe('admin-a');
  });

  it('assigns a Super Admin-created TEAM channel to the active Team Admin', () => {
    expect(
      resolveTeamChannelOwner({
        viewerId: 'sa',
        viewerRole: UserRole.SUPER_ADMIN,
        teamAdminId: 'admin-a',
        teamAdminStatus: UserStatus.ACTIVE,
      }),
    ).toBe('admin-a');
  });

  it('returns no owner when the Team Admin cannot own the channel', () => {
    expect(
      resolveTeamChannelOwner({
        viewerId: 'sa',
        viewerRole: UserRole.SUPER_ADMIN,
        teamAdminId: 'admin-a',
        teamAdminStatus: UserStatus.SUSPENDED,
      }),
    ).toBeNull();

    expect(
      resolveTeamChannelOwner({
        viewerId: 'sa',
        viewerRole: UserRole.SUPER_ADMIN,
        teamAdminId: 'admin-a',
        teamAdminStatus: UserStatus.INACTIVE,
      }),
    ).toBeNull();
  });

  it('keeps a Super Admin who is also the Team Admin as owner', () => {
    expect(
      resolveTeamChannelOwner({
        viewerId: 'sa',
        viewerRole: UserRole.SUPER_ADMIN,
        teamAdminId: 'sa',
        teamAdminStatus: UserStatus.ACTIVE,
      }),
    ).toBe('sa');
  });
});
