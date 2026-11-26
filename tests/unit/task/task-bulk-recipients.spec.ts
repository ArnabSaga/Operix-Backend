import { TaskBatchScope, UserRole } from '../../../generated/prisma/enums';
import type {
  BulkRecipient,
  BulkRecipientBlocker,
  BulkRecipientTeam,
} from '../../../src/modules/task/task-bulk-recipients';
import {
  BULK_BLOCKED_RECIPIENT_LIMIT,
  evaluateBulkRecipients,
} from '../../../src/modules/task/task-bulk-recipients';

const team = (adminId: string): BulkRecipientTeam => ({
  id: `team-${adminId}`,
  publicId: `team-${adminId}-public`,
  name: `Team ${adminId}`,
  admin: { id: adminId, role: UserRole.ADMIN, status: 'ACTIVE' },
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

describe('evaluateBulkRecipients', () => {
  it('counts Teamless Members while treating them as eligible', () => {
    const recipients = [
      recipient(UserRole.ADMIN, 'admin-db'),
      recipient(UserRole.MEMBER, 'member-db', team('admin-db')),
      recipient(UserRole.MEMBER, 'teamless-db'),
    ];

    expect(
      evaluateBulkRecipients(TaskBatchScope.GLOBAL, recipients, []),
    ).toEqual({
      status: 'ELIGIBLE',
      reason: null,
      counts: {
        admins: 1,
        members: 2,
        teamlessMembers: 1,
        eligible: 3,
        blocked: 0,
      },
      blocked: [],
      blockedTruncated: false,
    });
  });

  it('prioritises an independent-reviewer failure over other blockers', () => {
    const blockers: BulkRecipientBlocker[] = [
      {
        id: 'member-db-public',
        reason: 'TEAM_ADMIN_INACTIVE',
        teamId: 'team-public',
      },
      {
        id: 'admin-db-public',
        reason: 'NO_INDEPENDENT_REVIEWER',
        teamId: null,
      },
    ];

    const eligibility = evaluateBulkRecipients(
      TaskBatchScope.TEAM,
      [
        recipient(UserRole.ADMIN, 'admin-db'),
        recipient(UserRole.MEMBER, 'member-db', team('admin-db')),
      ],
      blockers,
    );

    expect(eligibility).toMatchObject({
      status: 'BLOCKED',
      reason: 'INDEPENDENT_REVIEWER_UNAVAILABLE',
      counts: { eligible: 0, blocked: 2 },
    });
  });

  it('additively blocks a Teamless Member in a TEAM audience', () => {
    const eligibility = evaluateBulkRecipients(
      TaskBatchScope.TEAM,
      [recipient(UserRole.MEMBER, 'teamless-db')],
      [],
    );

    expect(eligibility.reason).toBe('MEMBER_WITHOUT_ACTIVE_REVIEWER');
    expect(eligibility.blocked).toEqual([
      {
        id: 'teamless-db-public',
        reason: 'NO_TEAM_MEMBERSHIP',
        teamId: null,
      },
    ]);
  });

  it('ignores blockers for recipients that are not in the audience', () => {
    const eligibility = evaluateBulkRecipients(
      TaskBatchScope.GLOBAL,
      [recipient(UserRole.ADMIN, 'admin-db')],
      [
        {
          id: 'unknown-public',
          reason: 'NO_INDEPENDENT_REVIEWER',
          teamId: null,
        },
      ],
    );

    expect(eligibility.status).toBe('ELIGIBLE');
    expect(eligibility.blocked).toEqual([]);
  });

  it('bounds the blocked list while keeping the full count', () => {
    const recipients = Array.from({ length: 12 }, (_, index) =>
      recipient(UserRole.MEMBER, `member-${index}`),
    );
    const blockers: BulkRecipientBlocker[] = recipients.map((entry) => ({
      id: entry.publicId,
      reason: 'TEAM_ADMIN_INACTIVE',
      teamId: 'team-public',
    }));

    const eligibility = evaluateBulkRecipients(
      TaskBatchScope.GLOBAL,
      recipients,
      blockers,
    );

    expect(eligibility.counts).toMatchObject({ blocked: 12, eligible: 0 });
    expect(eligibility.blocked).toHaveLength(BULK_BLOCKED_RECIPIENT_LIMIT);
    expect(eligibility.blockedTruncated).toBe(true);
  });
});
