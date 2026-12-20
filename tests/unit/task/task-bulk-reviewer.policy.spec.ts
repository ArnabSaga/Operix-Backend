import {
  TaskBatchScope,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import type {
  BulkRecipient,
  BulkRecipientTeam,
} from '../../../src/modules/task/task-bulk-recipients';
import {
  buildBulkReviewerPlan,
  type BulkReviewerPerson,
} from '../../../src/modules/task/task-bulk-reviewer.policy';

const team = (admin: { id: string; role: UserRole; status: UserStatus }) => ({
  id: `team-${admin.id}`,
  publicId: `team-${admin.id}-public`,
  name: `Team ${admin.id}`,
  admin,
});

function recipient(
  role: UserRole,
  id: string,
  membershipTeam: BulkRecipientTeam | null = null,
): BulkRecipient {
  return {
    id,
    publicId: `${id}-public`,
    name: id,
    email: `${id}@example.test`,
    role,
    teamMembership: membershipTeam ? { team: membershipTeam } : null,
  };
}

const superAdmin: BulkReviewerPerson = {
  id: 'chief-db',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
};

const admin: BulkReviewerPerson = {
  id: 'admin-db',
  role: UserRole.ADMIN,
  status: UserStatus.ACTIVE,
};

const independent: BulkReviewerPerson = {
  id: 'chief-2-db',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
};

const activeAdmin = (id: string) =>
  team({ id, role: UserRole.ADMIN, status: UserStatus.ACTIVE });

describe('buildBulkReviewerPlan', () => {
  it('uses the current Team Admin for a Team Member', () => {
    const member = recipient(
      UserRole.MEMBER,
      'member-db',
      activeAdmin('admin-db'),
    );
    const plan = buildBulkReviewerPlan({
      scope: TaskBatchScope.GLOBAL,
      recipients: [member],
      creator: superAdmin,
      independentSuperAdmin: null,
    });

    expect(plan.assignments.get('member-db')).toBe('admin-db');
    expect(plan.blockers).toEqual([]);
    expect(plan.reviewers).toEqual([
      { id: 'admin-db', role: UserRole.ADMIN, recipientCount: 1 },
    ]);
  });

  it('uses the creating Super Admin for a Teamless Global Member', () => {
    const plan = buildBulkReviewerPlan({
      scope: TaskBatchScope.GLOBAL,
      recipients: [recipient(UserRole.MEMBER, 'teamless-db', null)],
      creator: superAdmin,
      independentSuperAdmin: null,
    });

    expect(plan.assignments.get('teamless-db')).toBe('chief-db');
    expect(plan.blockers).toEqual([]);
  });

  it('never allows a Teamless Member in a TEAM audience', () => {
    const plan = buildBulkReviewerPlan({
      scope: TaskBatchScope.TEAM,
      recipients: [recipient(UserRole.MEMBER, 'teamless-db', null)],
      creator: superAdmin,
      independentSuperAdmin: null,
    });

    expect(plan.assignments.size).toBe(0);
    expect(plan.blockers).toEqual([
      {
        id: 'teamless-db-public',
        reason: 'NO_TEAM_MEMBERSHIP',
        teamId: null,
      },
    ]);
  });

  it('uses the creator for Admin recipients when the creator is a Super Admin', () => {
    const plan = buildBulkReviewerPlan({
      scope: TaskBatchScope.GLOBAL,
      recipients: [recipient(UserRole.ADMIN, 'admin-db', null)],
      creator: superAdmin,
      independentSuperAdmin: null,
    });

    expect(plan.assignments.get('admin-db')).toBe('chief-db');
  });

  it('never reviews the creating Admin with themselves', () => {
    const creatorAdmin = recipient(UserRole.ADMIN, 'admin-db', null);
    const member = recipient(
      UserRole.MEMBER,
      'member-db',
      activeAdmin('admin-db'),
    );

    const plan = buildBulkReviewerPlan({
      scope: TaskBatchScope.TEAM,
      recipients: [creatorAdmin, member],
      creator: admin,
      independentSuperAdmin: independent,
    });

    expect(plan.assignments.get('admin-db')).toBe('chief-2-db');
    expect(plan.assignments.get('member-db')).toBe('admin-db');
    expect(
      [...plan.assignments.entries()].some(
        ([recipientId, reviewerId]) => recipientId === reviewerId,
      ),
    ).toBe(false);
  });

  it('blocks the creator recipient when no independent Super Admin exists', () => {
    const plan = buildBulkReviewerPlan({
      scope: TaskBatchScope.TEAM,
      recipients: [recipient(UserRole.ADMIN, 'admin-db', null)],
      creator: admin,
      independentSuperAdmin: null,
    });

    expect(plan.assignments.size).toBe(0);
    expect(plan.blockers).toEqual([
      {
        id: 'admin-db-public',
        reason: 'NO_INDEPENDENT_REVIEWER',
        teamId: null,
      },
    ]);
  });

  it('reports invalid Team Admins as blockers', () => {
    const inactive = buildBulkReviewerPlan({
      scope: TaskBatchScope.GLOBAL,
      recipients: [
        recipient(
          UserRole.MEMBER,
          'inactive-member',
          team({
            id: 'inactive-admin',
            role: UserRole.ADMIN,
            status: UserStatus.INACTIVE,
          }),
        ),
      ],
      creator: superAdmin,
      independentSuperAdmin: null,
    });
    expect(inactive.blockers[0]).toMatchObject({
      reason: 'TEAM_ADMIN_INACTIVE',
    });

    const notAdmin = buildBulkReviewerPlan({
      scope: TaskBatchScope.GLOBAL,
      recipients: [
        recipient(
          UserRole.MEMBER,
          'member-owner',
          team({
            id: 'member-owner-db',
            role: UserRole.MEMBER,
            status: UserStatus.ACTIVE,
          }),
        ),
      ],
      creator: superAdmin,
      independentSuperAdmin: null,
    });
    expect(notAdmin.blockers[0]).toMatchObject({
      reason: 'TEAM_ADMIN_NOT_ADMIN',
    });
  });

  it('aggregates reviewer counts and sorts Super Admins first', () => {
    const plan = buildBulkReviewerPlan({
      scope: TaskBatchScope.GLOBAL,
      recipients: [
        recipient(UserRole.ADMIN, 'admin-db', null),
        recipient(UserRole.MEMBER, 'teamless-db', null),
        recipient(UserRole.MEMBER, 'member-db', activeAdmin('admin-2-db')),
      ],
      creator: superAdmin,
      independentSuperAdmin: null,
    });

    expect(plan.reviewers).toEqual([
      { id: 'chief-db', role: UserRole.SUPER_ADMIN, recipientCount: 2 },
      { id: 'admin-2-db', role: UserRole.ADMIN, recipientCount: 1 },
    ]);
  });
});
