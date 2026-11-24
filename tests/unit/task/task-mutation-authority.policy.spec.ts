import { UserRole, UserStatus } from '../../../generated/prisma/enums';
import {
  TASK_MUTATION_AUTHORITY,
  hasTaskMutationAuthority,
  resolveTaskMutationAuthority,
  taskMutationAuthoritySelect,
} from '../../../src/modules/task/policies/task-mutation-authority.policy';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

function viewer(
  role: UserRole,
  userId = 'admin-a',
  scope: OperixViewer['scope'] = { type: 'GLOBAL' },
): OperixViewer {
  return { userId, role, status: UserStatus.ACTIVE, scope };
}

function adminViewer(userId = 'admin-a'): OperixViewer {
  return viewer(UserRole.ADMIN, userId, { type: 'ADMIN', teamIds: [] });
}

describe('taskMutationAuthoritySelect', () => {
  it('selects exactly the authority inputs', () => {
    expect(taskMutationAuthoritySelect).toEqual({
      teamId: true,
      createdById: true,
      team: { select: { adminId: true } },
    });
  });
});

describe('resolveTaskMutationAuthority', () => {
  it('always grants Super Admin authority', () => {
    expect(
      resolveTaskMutationAuthority(viewer(UserRole.SUPER_ADMIN), {
        teamId: 'team-a',
        createdById: 'someone-else',
        team: { adminId: 'admin-b' },
      }),
    ).toBe(TASK_MUTATION_AUTHORITY.SUPER_ADMIN);

    expect(
      resolveTaskMutationAuthority(viewer(UserRole.SUPER_ADMIN), {
        teamId: null,
        createdById: 'someone-else',
        team: null,
      }),
    ).toBe(TASK_MUTATION_AUTHORITY.SUPER_ADMIN);
  });

  it('grants a Team bound record to the current Team Admin', () => {
    expect(
      resolveTaskMutationAuthority(adminViewer('admin-a'), {
        teamId: 'team-a',
        createdById: 'admin-a',
        team: { adminId: 'admin-a' },
      }),
    ).toBe(TASK_MUTATION_AUTHORITY.TEAM_ADMIN);
  });

  it('grants a newly appointed Team Admin authority over a predecessor record', () => {
    expect(
      resolveTaskMutationAuthority(adminViewer('admin-b'), {
        teamId: 'team-a',
        createdById: 'admin-a',
        team: { adminId: 'admin-b' },
      }),
    ).toBe(TASK_MUTATION_AUTHORITY.TEAM_ADMIN);
  });

  it('denies a former Team Admin even though it created the record', () => {
    expect(
      resolveTaskMutationAuthority(adminViewer('admin-a'), {
        teamId: 'team-a',
        createdById: 'admin-a',
        team: { adminId: 'admin-b' },
      }),
    ).toBeNull();
  });

  it('denies an Admin of another Team', () => {
    expect(
      resolveTaskMutationAuthority(adminViewer('admin-c'), {
        teamId: 'team-a',
        createdById: 'admin-a',
        team: { adminId: 'admin-b' },
      }),
    ).toBeNull();
  });

  it('denies every Admin when the Team relation is absent', () => {
    expect(
      resolveTaskMutationAuthority(adminViewer('admin-a'), {
        teamId: 'team-a',
        createdById: 'admin-a',
        team: null,
      }),
    ).toBeNull();
  });

  it('preserves the creator rule for a Teamless record', () => {
    expect(
      resolveTaskMutationAuthority(adminViewer('admin-a'), {
        teamId: null,
        createdById: 'admin-a',
        team: null,
      }),
    ).toBe(TASK_MUTATION_AUTHORITY.OWNER);

    expect(
      resolveTaskMutationAuthority(adminViewer('admin-b'), {
        teamId: null,
        createdById: 'admin-a',
        team: null,
      }),
    ).toBeNull();
  });

  it('never grants administrative authority to a Member', () => {
    const member = viewer(UserRole.MEMBER, 'member-a', {
      type: 'MEMBER',
      teamId: 'team-a',
    });

    expect(
      resolveTaskMutationAuthority(member, {
        teamId: 'team-a',
        createdById: 'member-a',
        team: { adminId: 'member-a' },
      }),
    ).toBeNull();

    expect(
      resolveTaskMutationAuthority(member, {
        teamId: null,
        createdById: 'member-a',
        team: null,
      }),
    ).toBeNull();
  });
});

describe('hasTaskMutationAuthority', () => {
  it('mirrors the resolved authority', () => {
    expect(
      hasTaskMutationAuthority(adminViewer('admin-a'), {
        teamId: 'team-a',
        createdById: 'admin-a',
        team: { adminId: 'admin-a' },
      }),
    ).toBe(true);

    expect(
      hasTaskMutationAuthority(adminViewer('admin-a'), {
        teamId: 'team-a',
        createdById: 'admin-a',
        team: { adminId: 'admin-b' },
      }),
    ).toBe(false);
  });
});
