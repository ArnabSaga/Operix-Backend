import {
  TaskReviewAction,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import { DashboardService } from '../../../src/modules/dashboard/dashboard.service';
import {
  calculateTopContributorTotals,
  createEmptyTopContributorContribution,
  selectTopContributorRanking,
} from '../../../src/modules/dashboard/dashboard.calculator';
import type { DashboardTopContributorCandidate } from '../../../src/modules/dashboard/dashboard.calculator';
import type {
  DashboardTopContributorEntry,
  DashboardTopContributorsResponse,
} from '../../../src/modules/dashboard/dashboard.interface';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

const jestApi = import.meta.jest;

/**
 * 2026-08-22T10:00:00Z is 2026-08-22T16:00:00+06:00 in Asia/Dhaka.
 * The 30-day window therefore starts at Dhaka midnight on 2026-07-24,
 * which is 2026-07-23T18:00:00Z - not a UTC midnight, and not a rolling
 * 720-hour span. The exact instants are asserted below on purpose.
 */
const fixedNow = new Date('2026-08-22T10:00:00.000Z');
const expectedWindowStart = '2026-07-23T18:00:00.000Z';
const expectedWindowEnd = '2026-08-22T10:00:00.000Z';

const MINIMUM_COMPLETED = 1;
const LIMIT = 3;

function windowInput() {
  return {
    start: new Date('2026-07-22T18:00:00.000Z'),
    endExclusive: new Date('2026-08-22T10:00:00.000Z'),
  };
}

/* ==========================================================================
   Pure calculator
   ========================================================================== */

describe('Top contributor calculator (UI-D05-C3-B1)', () => {
  it('credits a completion to the single active responsible member', () => {
    const totals = calculateTopContributorTotals(
      [
        {
          completedAt: new Date('2026-08-10T09:00:00.000Z'),
          dueAt: null,
          responsibleUserIds: ['member-a'],
        },
        {
          completedAt: new Date('2026-08-11T09:00:00.000Z'),
          dueAt: null,
          responsibleUserIds: ['member-a'],
        },
      ],
      [],
      windowInput(),
    );

    expect(totals.get('member-a')).toMatchObject({ completedTasks: 2 });
  });

  it('never credits a task with no active assignment', () => {
    const totals = calculateTopContributorTotals(
      [
        {
          completedAt: new Date('2026-08-10T09:00:00.000Z'),
          dueAt: null,
          responsibleUserIds: [],
        },
      ],
      [],
      windowInput(),
    );

    expect(totals.size).toBe(0);
  });

  it('never credits one task to two members', () => {
    const totals = calculateTopContributorTotals(
      [
        {
          completedAt: new Date('2026-08-10T09:00:00.000Z'),
          dueAt: null,
          responsibleUserIds: ['member-a', 'member-b'],
        },
      ],
      [],
      windowInput(),
    );

    expect(totals.size).toBe(0);
  });

  it('applies the window as start-inclusive and end-exclusive', () => {
    const window = windowInput();

    const totals = calculateTopContributorTotals(
      [
        // exactly on the start boundary: counts
        {
          completedAt: new Date('2026-07-22T18:00:00.000Z'),
          dueAt: null,
          responsibleUserIds: ['on-start'],
        },
        // one millisecond before the start: excluded
        {
          completedAt: new Date('2026-07-22T17:59:59.999Z'),
          dueAt: null,
          responsibleUserIds: ['before'],
        },
        // exactly on the exclusive end: excluded
        {
          completedAt: new Date('2026-08-22T10:00:00.000Z'),
          dueAt: null,
          responsibleUserIds: ['on-end'],
        },
      ],
      [],
      window,
    );

    expect(totals.get('on-start')).toMatchObject({ completedTasks: 1 });
    expect(totals.has('before')).toBe(false);
    expect(totals.has('on-end')).toBe(false);
  });

  it('ignores rows with no usable completion timestamp', () => {
    const totals = calculateTopContributorTotals(
      [
        {
          completedAt: null,
          dueAt: null,
          responsibleUserIds: ['member-a'],
        },
        {
          completedAt: new Date('not-a-date'),
          dueAt: null,
          responsibleUserIds: ['member-a'],
        },
      ],
      [],
      windowInput(),
    );

    expect(totals.size).toBe(0);
  });

  it('counts on-time completions using the existing due-date convention', () => {
    const totals = calculateTopContributorTotals(
      [
        {
          completedAt: new Date('2026-08-10T09:00:00.000Z'),
          dueAt: new Date('2026-08-10T09:00:00.000Z'), // equal is on time
          responsibleUserIds: ['member-a'],
        },
        {
          completedAt: new Date('2026-08-11T09:00:00.000Z'),
          dueAt: new Date('2026-08-11T08:00:00.000Z'), // late
          responsibleUserIds: ['member-a'],
        },
      ],
      [],
      windowInput(),
    );

    expect(totals.get('member-a')).toMatchObject({
      completedTasks: 2,
      onTimeCompletedTasks: 1,
      completedWithDeadline: 2,
    });
  });

  it('never counts a deadline-less completion as on time or as deadline-bearing', () => {
    const totals = calculateTopContributorTotals(
      [
        {
          completedAt: new Date('2026-08-10T09:00:00.000Z'),
          dueAt: null,
          responsibleUserIds: ['member-a'],
        },
      ],
      [],
      windowInput(),
    );

    expect(totals.get('member-a')).toMatchObject({
      completedTasks: 1,
      onTimeCompletedTasks: 0,
      completedWithDeadline: 0,
    });
  });

  it('attributes review events to the submitter, inside the window', () => {
    const totals = calculateTopContributorTotals(
      [],
      [
        {
          submittedById: 'member-a',
          reviewedAt: new Date('2026-08-12T09:00:00.000Z'),
        },
        {
          submittedById: 'member-a',
          reviewedAt: new Date('2026-08-13T09:00:00.000Z'),
        },
        // outside the window: excluded
        {
          submittedById: 'member-a',
          reviewedAt: new Date('2026-07-01T09:00:00.000Z'),
        },
        // a different submitter
        {
          submittedById: 'member-b',
          reviewedAt: new Date('2026-08-14T09:00:00.000Z'),
        },
      ],
      windowInput(),
    );

    expect(totals.get('member-a')).toMatchObject({ revisionsRequested: 2 });
    expect(totals.get('member-b')).toMatchObject({ revisionsRequested: 1 });
  });

  it('counts only revision events that fall inside the window', () => {
    const totals = calculateTopContributorTotals(
      [],
      [
        {
          submittedById: 'member-a',
          reviewedAt: new Date('2026-08-22T10:00:00.000Z'), // exclusive end
        },
        {
          submittedById: 'member-a',
          reviewedAt: new Date('2026-08-22T09:59:59.999Z'),
        },
      ],
      windowInput(),
    );

    expect(totals.get('member-a')).toMatchObject({ revisionsRequested: 1 });
  });

  it('breaks ties through the full deterministic chain', () => {
    const candidates: DashboardTopContributorCandidate[] = [
      {
        id: 'id-volume',
        publicId: 'uuid-volume',
        name: 'Zulu Volume',
        status: UserStatus.ACTIVE,
        teamName: null,
      },
      {
        id: 'id-ontime',
        publicId: 'uuid-ontime',
        name: 'Alpha OnTime',
        status: UserStatus.ACTIVE,
        teamName: null,
      },
      {
        id: 'id-revisions',
        publicId: 'uuid-revisions',
        name: 'Alpha Revisions',
        status: UserStatus.ACTIVE,
        teamName: null,
      },
      {
        id: 'id-name-a',
        publicId: 'uuid-name-a',
        name: 'Alpha Aaa',
        status: UserStatus.ACTIVE,
        teamName: null,
      },
      {
        id: 'id-name-b',
        publicId: 'uuid-name-b',
        name: 'Alpha Bbb',
        status: UserStatus.ACTIVE,
        teamName: null,
      },
    ];

    const totalsByMemberId = new Map([
      // highest on-time count wins on the second key
      [
        'id-ontime',
        {
          completedTasks: 3,
          onTimeCompletedTasks: 3,
          completedWithDeadline: 3,
          revisionsRequested: 5,
        },
      ],
      [
        'id-volume',
        {
          completedTasks: 4,
          onTimeCompletedTasks: 0,
          completedWithDeadline: 0,
          revisionsRequested: 9,
        },
      ],
      // fewest revisions wins on the third key
      [
        'id-revisions',
        {
          completedTasks: 3,
          onTimeCompletedTasks: 1,
          completedWithDeadline: 2,
          revisionsRequested: 0,
        },
      ],
      // identical counts: name decides
      [
        'id-name-a',
        {
          completedTasks: 2,
          onTimeCompletedTasks: 2,
          completedWithDeadline: 2,
          revisionsRequested: 0,
        },
      ],
      [
        'id-name-b',
        {
          completedTasks: 2,
          onTimeCompletedTasks: 2,
          completedWithDeadline: 2,
          revisionsRequested: 0,
        },
      ],
    ]);

    const ranking = selectTopContributorRanking({
      candidates,
      totalsByMemberId,
      minimumCompletedTasks: MINIMUM_COMPLETED,
      limit: 5,
    });

    expect(ranking.entries.map((entry) => entry.memberId)).toEqual([
      'uuid-volume', // 4 completions
      'uuid-ontime', // 3 completions, 3 on time
      'uuid-revisions', // 3 completions, 1 on time, 0 revisions
      'uuid-name-a', // 2,2,0 then name
      'uuid-name-b',
    ]);
    expect(ranking.entries.map((entry) => entry.rank)).toEqual([1, 2, 3, 4, 5]);
  });

  it('breaks a full tie on publicId so the order is stable', () => {
    const candidates: DashboardTopContributorCandidate[] = [
      {
        id: 'id-b',
        publicId: 'uuid-bbb',
        name: 'Same Name',
        status: UserStatus.ACTIVE,
        teamName: null,
      },
      {
        id: 'id-a',
        publicId: 'uuid-aaa',
        name: 'Same Name',
        status: UserStatus.ACTIVE,
        teamName: null,
      },
    ];
    const totals = {
      completedTasks: 1,
      onTimeCompletedTasks: 0,
      completedWithDeadline: 1,
      revisionsRequested: 0,
    };

    const ranking = selectTopContributorRanking({
      candidates,
      totalsByMemberId: new Map([
        ['id-a', { ...totals }],
        ['id-b', { ...totals }],
      ]),
      minimumCompletedTasks: MINIMUM_COMPLETED,
      limit: 2,
    });

    expect(ranking.entries.map((entry) => entry.memberId)).toEqual([
      'uuid-aaa',
      'uuid-bbb',
    ]);
  });

  it('applies the eligibility floor and counts the population before limiting', () => {
    const candidates: DashboardTopContributorCandidate[] = Array.from(
      { length: 5 },
      (_, index) => ({
        id: `id-${index}`,
        publicId: `uuid-${index}`,
        name: `Member ${index}`,
        status: UserStatus.ACTIVE,
        teamName: null,
      }),
    );

    const totalsByMemberId = new Map([
      [
        'id-0',
        {
          completedTasks: 0,
          onTimeCompletedTasks: 0,
          completedWithDeadline: 0,
          revisionsRequested: 4,
        },
      ],
      [
        'id-1',
        {
          completedTasks: 9,
          onTimeCompletedTasks: 0,
          completedWithDeadline: 0,
          revisionsRequested: 0,
        },
      ],
      [
        'id-2',
        {
          completedTasks: 3,
          onTimeCompletedTasks: 0,
          completedWithDeadline: 0,
          revisionsRequested: 0,
        },
      ],
      [
        'id-3',
        {
          completedTasks: 2,
          onTimeCompletedTasks: 0,
          completedWithDeadline: 0,
          revisionsRequested: 0,
        },
      ],
    ]);

    const ranking = selectTopContributorRanking({
      candidates,
      totalsByMemberId,
      minimumCompletedTasks: MINIMUM_COMPLETED,
      limit: LIMIT,
    });

    // id-0 completed nothing and id-4 never appears: both are ineligible.
    expect(ranking.eligibleMemberCount).toBe(3);
    expect(ranking.entries).toHaveLength(3);
    expect(ranking.entries.map((entry) => entry.memberId)).toEqual([
      'uuid-1',
      'uuid-2',
      'uuid-3',
    ]);
    expect(ranking.entries.some((entry) => entry.memberId === 'uuid-0')).toBe(
      false,
    );
  });

  it('returns no placeholder places when fewer than three members qualify', () => {
    const candidates: DashboardTopContributorCandidate[] = [
      {
        id: 'id-a',
        publicId: 'uuid-a',
        name: 'Only Member',
        status: UserStatus.ACTIVE,
        teamName: 'Team A',
      },
    ];

    const ranking = selectTopContributorRanking({
      candidates,
      totalsByMemberId: new Map([
        [
          'id-a',
          {
            completedTasks: 1,
            onTimeCompletedTasks: 1,
            completedWithDeadline: 1,
            revisionsRequested: 0,
          },
        ],
      ]),
      minimumCompletedTasks: MINIMUM_COMPLETED,
      limit: LIMIT,
    });

    expect(ranking.entries).toHaveLength(1);
    expect(ranking.entries[0]).toMatchObject({ rank: 1, memberId: 'uuid-a' });
  });

  it('starts from a zeroed contribution record', () => {
    expect(createEmptyTopContributorContribution()).toEqual({
      completedTasks: 0,
      onTimeCompletedTasks: 0,
      completedWithDeadline: 0,
      revisionsRequested: 0,
    });
  });
});

/* ==========================================================================
   Service: authorization, bulk queries, response shape
   ========================================================================== */

function createViewer(role: UserRole): OperixViewer {
  return {
    userId:
      role === UserRole.ADMIN
        ? 'admin-a'
        : role === UserRole.MEMBER
          ? 'member-internal-1'
          : 'chief-a',
    role,
    status: UserStatus.ACTIVE,
    scope:
      role === UserRole.SUPER_ADMIN
        ? { type: 'GLOBAL' }
        : role === UserRole.ADMIN
          ? { type: 'ADMIN', teamIds: ['team-a', 'team-c'] }
          : { type: 'MEMBER', teamId: 'team-a' },
  };
}

function member(options: {
  id: string;
  publicId?: string;
  name: string;
  status?: UserStatus;
  teamName?: string | null;
}) {
  const teamName = options.teamName === undefined ? 'Team A' : options.teamName;

  return {
    id: options.id,
    publicId: options.publicId ?? `uuid-${options.id}`,
    name: options.name,
    status: options.status ?? UserStatus.ACTIVE,
    teamMembership: teamName === null ? null : { team: { name: teamName } },
  };
}

function completion(options: {
  completedAt: Date | null;
  dueAt?: Date | null;
  responsibleUserIds: string[];
}) {
  return {
    completedAt: options.completedAt,
    dueAt: options.dueAt ?? null,
    assignments: options.responsibleUserIds.map((responsibleUserId) => ({
      responsibleUserId,
    })),
  };
}

function revision(options: { submittedById: string; reviewedAt: Date | null }) {
  return {
    reviewedAt: options.reviewedAt,
    submission: { submittedById: options.submittedById },
  };
}

function createService(overrides: Record<string, unknown> = {}) {
  const prisma = {
    user: { findMany: jestApi.fn().mockResolvedValue([]) },
    task: { findMany: jestApi.fn().mockResolvedValue([]) },
    taskReview: { findMany: jestApi.fn().mockResolvedValue([]) },
    ...overrides,
  };
  const configService = {
    get: jestApi.fn().mockReturnValue('Asia/Dhaka'),
  };

  return {
    prisma,
    service: new DashboardService(
      prisma as never,
      { listPreview: jestApi.fn() } as never,
      { getUnreadCount: jestApi.fn(), listPreview: jestApi.fn() } as never,
      configService as never,
    ),
  };
}

function asResponse(value: unknown): DashboardTopContributorsResponse {
  return value as DashboardTopContributorsResponse;
}

function entryNames(response: DashboardTopContributorsResponse): string[] {
  return response.entries.map(
    (entry: DashboardTopContributorEntry) => entry.name,
  );
}

/**
 * Indexed access under `noUncheckedIndexedAccess`: a missing place is a real
 * failure here, not a silent `undefined`.
 */
function entryAt(
  response: DashboardTopContributorsResponse,
  index: number,
): DashboardTopContributorEntry {
  const entry = response.entries[index];

  if (!entry) {
    throw new Error(`expected a ranked entry at index ${index}`);
  }

  return entry;
}

function firstEntry(
  response: DashboardTopContributorsResponse,
): DashboardTopContributorEntry {
  return entryAt(response, 0);
}

describe('DashboardService.getTopContributors', () => {
  beforeEach(() => {
    jestApi.useFakeTimers().setSystemTime(fixedNow);
  });

  afterEach(() => {
    jestApi.useRealTimers();
  });

  it('ranks the complete eligible population and limits to three after sorting', async () => {
    // 25 members. The intended podium is deliberately the LAST three
    // alphabetically, so an alphabetical page or a name-ordered slice could
    // never produce this result.
    const members = Array.from({ length: 25 }, (_, index) =>
      member({
        id: `member-internal-${index + 1}`,
        name: `Member ${String(index + 1).padStart(2, '0')}`,
      }),
    );
    const completions = [
      ...Array.from({ length: 25 }, (_, index) =>
        completion({
          completedAt: new Date('2026-08-10T09:00:00.000Z'),
          responsibleUserIds: [`member-internal-${index + 1}`],
        }),
      ),
      ...Array.from({ length: 4 }, () =>
        completion({
          completedAt: new Date('2026-08-11T09:00:00.000Z'),
          responsibleUserIds: ['member-internal-25'],
        }),
      ),
      ...Array.from({ length: 3 }, () =>
        completion({
          completedAt: new Date('2026-08-11T09:00:00.000Z'),
          responsibleUserIds: ['member-internal-24'],
        }),
      ),
      ...Array.from({ length: 2 }, () =>
        completion({
          completedAt: new Date('2026-08-11T09:00:00.000Z'),
          responsibleUserIds: ['member-internal-23'],
        }),
      ),
    ];

    const { service, prisma } = createService({
      user: { findMany: jestApi.fn().mockResolvedValue(members) },
      task: { findMany: jestApi.fn().mockResolvedValue(completions) },
    });

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.SUPER_ADMIN)),
    );

    expect(response.scope).toBe('ORGANIZATION');
    expect(response.eligibleMemberCount).toBe(25);
    expect(entryNames(response)).toEqual([
      'Member 25',
      'Member 24',
      'Member 23',
    ]);
    expect(response.entries.map((entry) => entry.completedTasks)).toEqual([
      5, 4, 3,
    ]);
    expect(response.entries.map((entry) => entry.rank)).toEqual([1, 2, 3]);
    // three bulk queries, no per-member loop
    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.task.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.taskReview.findMany).toHaveBeenCalledTimes(1);
  });

  it('uses the local business midnight window from the existing helper', async () => {
    const { service } = createService();

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.SUPER_ADMIN)),
    );

    expect(response.window.key).toBe('LAST_30_DAYS');
    expect(response.window.days).toBe(30);
    expect(response.window.start.toISOString()).toBe(expectedWindowStart);
    expect(response.window.endExclusive.toISOString()).toBe(expectedWindowEnd);
    expect(response.context.asOf.toISOString()).toBe(expectedWindowEnd);
    expect(response.policy).toEqual({
      key: 'COMPLETED_TASKS',
      version: 1,
      minimumCompletedTasks: 1,
    });
  });

  it('queries no contributions when the authorized population is empty', async () => {
    const { service, prisma } = createService();

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.ADMIN)),
    );

    expect(response.eligibleMemberCount).toBe(0);
    expect(response.entries).toEqual([]);
    expect(response.self).toBeNull();
    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.task.findMany).not.toHaveBeenCalled();
    expect(prisma.taskReview.findMany).not.toHaveBeenCalled();
  });

  it('scopes an Admin to their teams and excludes GLOBAL work', async () => {
    const { service, prisma } = createService({
      user: {
        findMany: jestApi
          .fn()
          .mockResolvedValue([
            member({ id: 'member-internal-1', name: 'Team Member' }),
          ]),
      },
      task: {
        findMany: jestApi.fn().mockResolvedValue([
          completion({
            completedAt: new Date('2026-08-10T09:00:00.000Z'),
            responsibleUserIds: ['member-internal-1'],
          }),
        ]),
      },
    });

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.ADMIN)),
    );

    expect(response.scope).toBe('TEAM');
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          role: UserRole.MEMBER,
          teamMembership: { teamId: { in: ['team-a', 'team-c'] } },
        },
      }),
    );

    // The task predicate is the Admin's existing team scope: a GLOBAL task has
    // teamId = null and therefore cannot match it.
    expect(prisma.task.findMany).toHaveBeenCalledWith({
      where: {
        AND: [
          {
            status: { not: 'DRAFT' },
            teamId: { in: ['team-a', 'team-c'] },
          },
          {
            status: TaskStatus.COMPLETED,
            completedAt: {
              gte: new Date(expectedWindowStart),
              lt: new Date(expectedWindowEnd),
            },
            assignments: {
              some: {
                responsibleUserId: { in: ['member-internal-1'] },
                unassignedAt: null,
              },
            },
          },
        ],
      },
      select: {
        completedAt: true,
        dueAt: true,
        assignments: {
          where: { unassignedAt: null },
          select: { responsibleUserId: true },
        },
      },
    });

    // Revision events carry the same authorized task scope.
    expect(prisma.taskReview.findMany).toHaveBeenCalledWith({
      where: {
        action: TaskReviewAction.REQUEST_REVISION,
        reviewedAt: {
          gte: new Date(expectedWindowStart),
          lt: new Date(expectedWindowEnd),
        },
        submission: {
          submittedById: { in: ['member-internal-1'] },
          task: {
            is: {
              status: { not: 'DRAFT' },
              teamId: { in: ['team-a', 'team-c'] },
            },
          },
        },
      },
      select: {
        reviewedAt: true,
        submission: { select: { submittedById: true } },
      },
    });
    expect(entryNames(response)).toEqual(['Team Member']);
  });

  it('includes GLOBAL work for a Super Admin', async () => {
    const { service, prisma } = createService({
      user: {
        findMany: jestApi
          .fn()
          .mockResolvedValue([
            member({ id: 'member-internal-1', name: 'Global Worker' }),
          ]),
      },
      task: {
        findMany: jestApi.fn().mockResolvedValue([
          completion({
            completedAt: new Date('2026-08-10T09:00:00.000Z'),
            responsibleUserIds: ['member-internal-1'],
          }),
        ]),
      },
    });

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.SUPER_ADMIN)),
    );

    // No task-scope predicate for a Super Admin, so GLOBAL (teamId = null)
    // work stays eligible.
    expect(prisma.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {},
            {
              status: TaskStatus.COMPLETED,
              completedAt: {
                gte: new Date(expectedWindowStart),
                lt: new Date(expectedWindowEnd),
              },
              assignments: {
                some: {
                  responsibleUserId: { in: ['member-internal-1'] },
                  unassignedAt: null,
                },
              },
            },
          ],
        },
      }),
    );
    expect(entryNames(response)).toEqual(['Global Worker']);
  });

  it('returns only the authenticated member contribution', async () => {
    const { service } = createService({
      user: {
        findMany: jestApi.fn().mockResolvedValue([
          member({
            id: 'member-internal-1',
            publicId: 'uuid-self',
            name: 'Self Member',
          }),
        ]),
      },
      task: {
        findMany: jestApi.fn().mockResolvedValue([
          completion({
            completedAt: new Date('2026-08-10T09:00:00.000Z'),
            dueAt: new Date('2026-08-12T09:00:00.000Z'),
            responsibleUserIds: ['member-internal-1'],
          }),
        ]),
      },
      taskReview: {
        findMany: jestApi.fn().mockResolvedValue([
          revision({
            submittedById: 'member-internal-1',
            reviewedAt: new Date('2026-08-11T09:00:00.000Z'),
          }),
        ]),
      },
    });

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.MEMBER)),
    );

    expect(response.scope).toBe('SELF');
    expect(response.entries).toEqual([]);
    expect(response.eligibleMemberCount).toBe(1);
    expect(response.self).toEqual({
      completedTasks: 1,
      onTimeCompletedTasks: 1,
      completedWithDeadline: 1,
      revisionsRequested: 1,
    });

    const serialized = JSON.stringify(response);
    expect(serialized).not.toContain('uuid-self');
    expect(serialized).not.toMatch(/"rank"/);
  });

  it('reports a member with no qualifying work as a truthful zero', async () => {
    const { service } = createService({
      user: {
        findMany: jestApi.fn().mockResolvedValue([
          member({
            id: 'member-internal-1',
            publicId: 'uuid-self',
            name: 'Idle Member',
            status: UserStatus.INACTIVE,
          }),
        ]),
      },
    });

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.MEMBER)),
    );

    expect(response.self).toEqual(createEmptyTopContributorContribution());
    expect(response.eligibleMemberCount).toBe(0);
    expect(response.entries).toEqual([]);
  });

  it('exposes public identifiers and no sensitive fields', async () => {
    const { service } = createService({
      user: {
        findMany: jestApi.fn().mockResolvedValue([
          member({
            id: 'member-internal-1',
            publicId: 'uuid-public-1',
            name: 'Visible Member',
            teamName: 'Quality Control',
          }),
        ]),
      },
      task: {
        findMany: jestApi.fn().mockResolvedValue([
          completion({
            completedAt: new Date('2026-08-10T09:00:00.000Z'),
            responsibleUserIds: ['member-internal-1'],
          }),
        ]),
      },
    });

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.SUPER_ADMIN)),
    );

    expect(firstEntry(response).memberId).toBe('uuid-public-1');
    expect(Object.keys(firstEntry(response)).sort()).toEqual(
      [
        'completedTasks',
        'completedWithDeadline',
        'memberId',
        'name',
        'onTimeCompletedTasks',
        'rank',
        'revisionsRequested',
        'status',
        'teamName',
      ].sort(),
    );

    const serialized = JSON.stringify(response);
    expect(serialized).not.toContain('member-internal-1');
    expect(serialized).not.toMatch(/email|password|hash|session/i);
    expect(firstEntry(response)).not.toHaveProperty('email');
  });

  it('keeps an inactive contributor visible with their real status', async () => {
    const { service } = createService({
      user: {
        findMany: jestApi.fn().mockResolvedValue([
          member({
            id: 'member-internal-1',
            name: 'Departed Member',
            status: UserStatus.INACTIVE,
          }),
        ]),
      },
      task: {
        findMany: jestApi.fn().mockResolvedValue([
          completion({
            completedAt: new Date('2026-08-10T09:00:00.000Z'),
            responsibleUserIds: ['member-internal-1'],
          }),
        ]),
      },
    });

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.SUPER_ADMIN)),
    );

    expect(firstEntry(response).status).toBe(UserStatus.INACTIVE);
  });

  it('ignores a completion outside the window even if the query returned it', async () => {
    const { service } = createService({
      user: {
        findMany: jestApi
          .fn()
          .mockResolvedValue([
            member({ id: 'member-internal-1', name: 'Out Of Window' }),
          ]),
      },
      task: {
        findMany: jestApi.fn().mockResolvedValue([
          completion({
            completedAt: new Date('2026-07-01T09:00:00.000Z'),
            responsibleUserIds: ['member-internal-1'],
          }),
        ]),
      },
    });

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.SUPER_ADMIN)),
    );

    expect(response.entries).toEqual([]);
    expect(response.eligibleMemberCount).toBe(0);
  });

  it('attributes revisions to the submitting member, not the reviewer', async () => {
    const { service } = createService({
      user: {
        findMany: jestApi
          .fn()
          .mockResolvedValue([
            member({ id: 'member-internal-1', name: 'Revise A' }),
            member({ id: 'member-internal-2', name: 'Revise B' }),
          ]),
      },
      task: {
        findMany: jestApi.fn().mockResolvedValue([
          completion({
            completedAt: new Date('2026-08-10T09:00:00.000Z'),
            responsibleUserIds: ['member-internal-1'],
          }),
          completion({
            completedAt: new Date('2026-08-10T09:00:00.000Z'),
            responsibleUserIds: ['member-internal-2'],
          }),
        ]),
      },
      taskReview: {
        findMany: jestApi.fn().mockResolvedValue([
          revision({
            submittedById: 'member-internal-1',
            reviewedAt: new Date('2026-08-11T09:00:00.000Z'),
          }),
          revision({
            submittedById: 'member-internal-1',
            reviewedAt: new Date('2026-08-12T09:00:00.000Z'),
          }),
        ]),
      },
    });

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.SUPER_ADMIN)),
    );

    // Equal completions and equal on-time counts, so the fewest-revisions
    // tie-break promotes member 2 to first place.
    expect(entryNames(response)).toEqual(['Revise B', 'Revise A']);
    expect(entryAt(response, 1).revisionsRequested).toBe(2);
    expect(entryAt(response, 0).revisionsRequested).toBe(0);
  });

  it('never reports a rank for a single eligible member beyond place one', async () => {
    const { service } = createService({
      user: {
        findMany: jestApi
          .fn()
          .mockResolvedValue([
            member({ id: 'member-internal-1', name: 'Solo' }),
          ]),
      },
      task: {
        findMany: jestApi.fn().mockResolvedValue([
          completion({
            completedAt: new Date('2026-08-10T09:00:00.000Z'),
            responsibleUserIds: ['member-internal-1'],
          }),
        ]),
      },
    });

    const response = asResponse(
      await service.getTopContributors(createViewer(UserRole.ADMIN)),
    );

    expect(response.entries).toHaveLength(1);
    expect(response.eligibleMemberCount).toBe(1);
  });

  it('filters revision events by the REQUEST_REVISION action and the window', async () => {
    const { service, prisma } = createService({
      user: {
        findMany: jestApi
          .fn()
          .mockResolvedValue([
            member({ id: 'member-internal-1', name: 'Filtered Member' }),
          ]),
      },
    });

    await service.getTopContributors(createViewer(UserRole.SUPER_ADMIN));

    expect(prisma.taskReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          action: TaskReviewAction.REQUEST_REVISION,
          reviewedAt: {
            gte: new Date(expectedWindowStart),
            lt: new Date(expectedWindowEnd),
          },
          submission: {
            submittedById: { in: ['member-internal-1'] },
            task: { is: {} },
          },
        },
      }),
    );
  });
});
