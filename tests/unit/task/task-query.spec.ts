import {
  TaskPriority,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import type { ListTaskQueryDto } from '../../../src/modules/task/dto/list-task-query.dto.js';
import {
  buildTaskArtifactScopeWhere,
  buildTaskDiscoveryScopeWhere,
  buildTaskReadScopeWhere,
  buildTaskScopeWhere,
  TASK_CLAIM_POOL_WHERE,
} from '../../../src/modules/task/policies/task-scope.policy.js';
import { buildTaskListWhere } from '../../../src/modules/task/task-query.js';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface.js';

const fixedDate = new Date('2026-10-05T09:00:00.000Z');

function createViewer(role: UserRole): OperixViewer {
  return {
    userId:
      role === UserRole.ADMIN
        ? 'admin-a'
        : role === UserRole.MEMBER
          ? 'member-a'
          : 'chief-a',
    role,
    status: UserStatus.ACTIVE,
    scope:
      role === UserRole.SUPER_ADMIN
        ? { type: 'GLOBAL' }
        : role === UserRole.ADMIN
          ? { type: 'ADMIN', teamIds: ['team-a'] }
          : { type: 'MEMBER', teamId: null },
  };
}

const nonDraft = { status: { not: TaskStatus.DRAFT } };

const narrowMemberScope = {
  AND: [
    nonDraft,
    {
      assignments: {
        some: { responsibleUserId: 'member-a', unassignedAt: null },
      },
    },
  ],
};

describe('buildTaskReadScopeWhere', () => {
  it('is byte-identical to the frozen narrow scope for NARROW', () => {
    for (const role of [
      UserRole.SUPER_ADMIN,
      UserRole.ADMIN,
      UserRole.MEMBER,
    ]) {
      const viewer = createViewer(role);
      expect(buildTaskReadScopeWhere(viewer, 'NARROW')).toEqual(
        buildTaskScopeWhere(viewer),
      );
    }
  });

  it('never mutates the frozen narrow scope for ORGANIZATION', () => {
    for (const role of [UserRole.ADMIN, UserRole.MEMBER]) {
      const viewer = createViewer(role);
      expect(buildTaskScopeWhere(viewer)).toEqual(
        buildTaskScopeWhere(createViewer(role)),
      );
    }
  });

  it('widens ORGANIZATION to the Teamless GLOBAL branch only', () => {
    expect(
      buildTaskReadScopeWhere(createViewer(UserRole.MEMBER), 'ORGANIZATION'),
    ).toEqual({
      OR: [
        narrowMemberScope,
        { scope: TaskScope.GLOBAL, teamId: null, ...nonDraft },
      ],
    });
  });

  it('keeps the SUPER_ADMIN empty predicate under ORGANIZATION', () => {
    expect(
      buildTaskReadScopeWhere(
        createViewer(UserRole.SUPER_ADMIN),
        'ORGANIZATION',
      ),
    ).toEqual({});
  });

  it('leaves the Teamless Member Team filter untouched', () => {
    const viewer = createViewer(UserRole.MEMBER);
    expect(viewer.scope).toEqual({ type: 'MEMBER', teamId: null });
    expect(buildTaskReadScopeWhere(viewer, 'ORGANIZATION')).toEqual({
      OR: [
        narrowMemberScope,
        { scope: TaskScope.GLOBAL, teamId: null, ...nonDraft },
      ],
    });
  });
});

describe('buildTaskDiscoveryScopeWhere', () => {
  it('lets a Member discover own-Team TEAM work and GLOBAL work only', () => {
    expect(buildTaskDiscoveryScopeWhere(createViewer(UserRole.MEMBER))).toEqual(
      {
        OR: [
          { scope: TaskScope.GLOBAL, teamId: null, ...nonDraft },
          {
            scope: TaskScope.TEAM,
            team: { members: { some: { memberId: 'member-a' } } },
          },
        ],
      },
    );
  });

  it('never grants an ADMIN a TEAM discovery branch', () => {
    expect(buildTaskDiscoveryScopeWhere(createViewer(UserRole.ADMIN))).toEqual({
      scope: TaskScope.GLOBAL,
      teamId: null,
      ...nonDraft,
    });
  });

  it('keeps the SUPER_ADMIN predicate empty', () => {
    expect(
      buildTaskDiscoveryScopeWhere(createViewer(UserRole.SUPER_ADMIN)),
    ).toEqual({});
  });

  it('resolves membership from the database relation, not a client scope', () => {
    const staleViewer = createViewer(UserRole.MEMBER);
    // The request snapshot claims a Team the viewer may already have left. The
    // predicate never reads it; it filters on the live `TeamMember` relation.
    staleViewer.scope = { type: 'MEMBER', teamId: 'team-stale' };

    expect(buildTaskDiscoveryScopeWhere(staleViewer)).toEqual({
      OR: [
        { scope: TaskScope.GLOBAL, teamId: null, ...nonDraft },
        {
          scope: TaskScope.TEAM,
          team: { members: { some: { memberId: 'member-a' } } },
        },
      ],
    });
  });

  it('shares one claim-pool predicate with the list and detail reads', () => {
    expect(TASK_CLAIM_POOL_WHERE).toEqual({
      status: TaskStatus.PENDING,
      allowSelfClaim: true,
      recurrenceId: null,
      assignments: { none: { unassignedAt: null } },
    });
  });

  it('never widens attachment reads to the discovery pool', () => {
    expect(buildTaskArtifactScopeWhere(createViewer(UserRole.MEMBER))).toEqual({
      OR: [
        { scope: TaskScope.GLOBAL, ...nonDraft },
        { scope: TaskScope.TEAM, AND: [narrowMemberScope] },
        { scope: TaskScope.INDIVIDUAL, AND: [narrowMemberScope] },
      ],
    });
  });
});

describe('buildTaskListWhere visibility plumbing', () => {
  const member = createViewer(UserRole.MEMBER);

  it('defaults to NARROW so an internal caller cannot widen a GLOBAL query', () => {
    const query: ListTaskQueryDto = { scope: TaskScope.GLOBAL };

    expect(buildTaskListWhere(member, query, fixedDate)).toEqual({
      AND: [narrowMemberScope, { scope: TaskScope.GLOBAL }],
    });
    expect(buildTaskListWhere(member, query, fixedDate, 'NARROW')).toEqual(
      buildTaskListWhere(member, query, fixedDate),
    );
  });

  it('grants organization-wide GLOBAL reads only under ORGANIZATION', () => {
    const where = buildTaskListWhere(
      member,
      { scope: TaskScope.GLOBAL },
      fixedDate,
      'ORGANIZATION',
    );

    expect(where).toEqual({
      AND: [
        {
          OR: [
            narrowMemberScope,
            { scope: TaskScope.GLOBAL, teamId: null, ...nonDraft },
          ],
        },
        { scope: TaskScope.GLOBAL },
      ],
    });
  });

  it('keeps an unfiltered list narrow under ORGANIZATION', () => {
    expect(buildTaskListWhere(member, {}, fixedDate, 'ORGANIZATION')).toEqual({
      AND: [narrowMemberScope],
    });
  });

  it('does not widen a TEAM filter under ORGANIZATION', () => {
    expect(
      buildTaskListWhere(
        member,
        { scope: TaskScope.TEAM },
        fixedDate,
        'ORGANIZATION',
      ),
    ).toEqual({
      AND: [narrowMemberScope, { scope: TaskScope.TEAM }],
    });
  });

  it('does not widen an INDIVIDUAL filter under ORGANIZATION', () => {
    expect(
      buildTaskListWhere(
        member,
        { scope: TaskScope.INDIVIDUAL },
        fixedDate,
        'ORGANIZATION',
      ),
    ).toEqual({
      AND: [narrowMemberScope, { scope: TaskScope.INDIVIDUAL }],
    });
  });

  it('collapses to filters only for a SUPER_ADMIN GLOBAL query', () => {
    expect(
      buildTaskListWhere(
        createViewer(UserRole.SUPER_ADMIN),
        { scope: TaskScope.GLOBAL },
        fixedDate,
        'ORGANIZATION',
      ),
    ).toEqual({ AND: [{ scope: TaskScope.GLOBAL }] });
  });

  it('adds the claimable predicate without inventing authority', () => {
    const where = buildTaskListWhere(
      member,
      { scope: TaskScope.GLOBAL, claimable: true },
      fixedDate,
      'ORGANIZATION',
    );

    expect(where).toEqual({
      AND: [
        {
          OR: [
            { scope: TaskScope.GLOBAL, teamId: null, ...nonDraft },
            {
              scope: TaskScope.TEAM,
              team: { members: { some: { memberId: 'member-a' } } },
            },
          ],
        },
        { scope: TaskScope.GLOBAL },
        TASK_CLAIM_POOL_WHERE,
      ],
    });
  });

  it('switches a claimable ORGANIZATION read to the discovery pool', () => {
    const where = buildTaskListWhere(
      member,
      { claimable: true },
      fixedDate,
      'ORGANIZATION',
    );

    expect(where).toEqual({
      AND: [buildTaskDiscoveryScopeWhere(member), TASK_CLAIM_POOL_WHERE],
    });
  });

  it('keeps an ADMIN claimable read GLOBAL-only', () => {
    const admin = createViewer(UserRole.ADMIN);

    const where = buildTaskListWhere(
      admin,
      { claimable: true },
      fixedDate,
      'ORGANIZATION',
    );

    expect(where).toEqual({
      AND: [
        { scope: TaskScope.GLOBAL, teamId: null, ...nonDraft },
        TASK_CLAIM_POOL_WHERE,
      ],
    });
  });

  it('never switches a NARROW read to the discovery pool', () => {
    const where = buildTaskListWhere(member, { claimable: true }, fixedDate);

    expect(where).toEqual({
      AND: [narrowMemberScope, TASK_CLAIM_POOL_WHERE],
    });
    expect(JSON.stringify(where)).not.toContain(
      JSON.stringify({
        scope: TaskScope.TEAM,
        team: { members: { some: { memberId: 'member-a' } } },
      }),
    );
  });

  it('ignores claimable=false', () => {
    expect(buildTaskListWhere(member, { claimable: false }, fixedDate)).toEqual(
      { AND: [narrowMemberScope] },
    );
  });

  it('filters upcoming deadlines after the viewer scope', () => {
    const where = buildTaskListWhere(member, { upcoming: true }, fixedDate);

    expect(where).toEqual({
      AND: [
        narrowMemberScope,
        {
          dueAt: { gte: fixedDate },
          status: {
            notIn: [
              TaskStatus.DRAFT,
              TaskStatus.COMPLETED,
              TaskStatus.CANCELLED,
            ],
          },
        },
      ],
    });
  });

  it('ignores upcoming=false', () => {
    expect(buildTaskListWhere(member, { upcoming: false }, fixedDate)).toEqual({
      AND: [narrowMemberScope],
    });
  });

  it('never injects a claim predicate from unrelated filters', () => {
    const where = buildTaskListWhere(
      member,
      { status: TaskStatus.PENDING, priority: TaskPriority.HIGH },
      fixedDate,
    );

    expect(where).toEqual({
      AND: [
        narrowMemberScope,
        { status: TaskStatus.PENDING },
        { priority: TaskPriority.HIGH },
      ],
    });
  });
});
