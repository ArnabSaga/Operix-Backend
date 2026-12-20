import {
  TaskScope,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface.js';
import {
  buildClaimantWhere,
  canRoleClaim,
} from '../../../src/modules/task/policies/task-claim.policy.js';

function createViewer(role: UserRole): OperixViewer {
  return {
    userId: `${role.toLowerCase()}-user`,
    role,
    status: UserStatus.ACTIVE,
    scope:
      role === UserRole.SUPER_ADMIN
        ? { type: 'GLOBAL' }
        : role === UserRole.ADMIN
          ? { type: 'ADMIN', teamIds: ['team-a'] }
          : { type: 'MEMBER', teamId: 'team-a' },
  };
}

describe('task claim policy', () => {
  describe('canRoleClaim', () => {
    it('lets a Member reach every scope, matching Stage A', () => {
      expect(canRoleClaim(UserRole.MEMBER, TaskScope.GLOBAL)).toBe(true);
      expect(canRoleClaim(UserRole.MEMBER, TaskScope.TEAM)).toBe(true);
      expect(canRoleClaim(UserRole.MEMBER, TaskScope.INDIVIDUAL)).toBe(true);
    });

    it('lets an Admin reach only Global tasks', () => {
      expect(canRoleClaim(UserRole.ADMIN, TaskScope.GLOBAL)).toBe(true);
      expect(canRoleClaim(UserRole.ADMIN, TaskScope.TEAM)).toBe(false);
      expect(canRoleClaim(UserRole.ADMIN, TaskScope.INDIVIDUAL)).toBe(false);
    });

    it('never lets a Super Admin self claim', () => {
      expect(canRoleClaim(UserRole.SUPER_ADMIN, TaskScope.GLOBAL)).toBe(false);
      expect(canRoleClaim(UserRole.SUPER_ADMIN, TaskScope.TEAM)).toBe(false);
      expect(canRoleClaim(UserRole.SUPER_ADMIN, TaskScope.INDIVIDUAL)).toBe(
        false,
      );
    });
  });

  describe('buildClaimantWhere', () => {
    it('re-reads Admin role and status without a Team condition', () => {
      expect(
        buildClaimantWhere(createViewer(UserRole.ADMIN), {
          scope: TaskScope.GLOBAL,
          teamId: null,
        }),
      ).toEqual({
        id: 'admin-user',
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      });
    });

    it('keeps the Member Team membership requirement for a Team task', () => {
      expect(
        buildClaimantWhere(createViewer(UserRole.MEMBER), {
          scope: TaskScope.TEAM,
          teamId: 'team-a',
        }),
      ).toEqual({
        id: 'member-user',
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
        teamMembership: { teamId: 'team-a' },
      });
    });

    it('omits the Member membership requirement for a Teamless task', () => {
      expect(
        buildClaimantWhere(createViewer(UserRole.MEMBER), {
          scope: TaskScope.GLOBAL,
          teamId: null,
        }),
      ).toEqual({
        id: 'member-user',
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      });
    });
  });
});
