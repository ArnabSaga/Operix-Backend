import {
  TaskCompletionMode,
  TaskPriority,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import type { PrismaService } from '../../../src/database/prisma.service';
import { ReviewService } from '../../../src/modules/submission/review.service';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

const jestApi = import.meta.jest;

const adminViewer: OperixViewer = {
  userId: 'admin-a',
  role: UserRole.ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'ADMIN', teamIds: ['team-a'] },
};
const superAdminViewer: OperixViewer = {
  userId: 'chief-a',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'GLOBAL' },
};
const memberViewer: OperixViewer = {
  userId: 'member-a',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
  scope: { type: 'MEMBER', teamId: 'team-a' },
};

function taskRow(overrides: Record<string, unknown> = {}) {
  return {
    publicId: '11111111-1111-4111-8111-111111111111',
    title: 'Team task',
    priority: TaskPriority.HIGH,
    status: TaskStatus.SUBMITTED,
    dueAt: new Date('2026-12-20T10:00:00.000Z'),
    team: { publicId: '22222222-2222-4222-8222-222222222222', name: 'Team A' },
    submissions: [
      {
        publicId: '33333333-3333-4333-8333-333333333333',
        version: 2,
        editRevision: 1,
        submittedAt: new Date('2026-12-19T10:00:00.000Z'),
        submittedBy: {
          publicId: '44444444-4444-4444-8444-444444444444',
          name: 'Member One',
        },
        reviews: [],
      },
    ],
    ...overrides,
  };
}

function createService(tasks: unknown[]) {
  const task = { findMany: jestApi.fn().mockResolvedValue(tasks) };
  const prisma = { task } as unknown as PrismaService;
  return {
    service: new ReviewService(prisma),
    findMany: task.findMany,
  };
}

describe('ReviewService.listPendingReviews', () => {
  it('returns only unreviewed latest submissions in the reviewer authority scope', async () => {
    const { service, findMany } = createService([
      taskRow(),
      taskRow({
        submissions: [
          {
            publicId: '55555555-5555-4555-8555-555555555555',
            version: 2,
            editRevision: 0,
            submittedAt: new Date(),
            submittedBy: null,
            reviews: [{ id: 'review-db' }],
          },
        ],
      }),
    ]);

    const result = await service.listPendingReviews(adminViewer);

    expect(result).toEqual([
      {
        submissionId: '33333333-3333-4333-8333-333333333333',
        taskId: '11111111-1111-4111-8111-111111111111',
        taskTitle: 'Team task',
        taskStatus: TaskStatus.SUBMITTED,
        priority: TaskPriority.HIGH,
        dueAt: new Date('2026-12-20T10:00:00.000Z'),
        team: { id: '22222222-2222-4222-8222-222222222222', name: 'Team A' },
        submittedBy: {
          id: '44444444-4444-4444-8444-444444444444',
          name: 'Member One',
        },
        version: 2,
        editRevision: 1,
        submittedAt: new Date('2026-12-19T10:00:00.000Z'),
      },
    ]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              OR: [
                { teamId: { not: null }, team: { adminId: 'admin-a' } },
                { teamId: null, reviewerUserId: 'admin-a' },
              ],
            },
            {
              status: {
                in: [TaskStatus.SUBMITTED, TaskStatus.RESUBMITTED],
              },
              completionMode: TaskCompletionMode.REVIEW_REQUIRED,
            },
          ],
        },
      }),
    );
  });

  it('keeps Super Admin authority limited to named Teamless reviewer tasks', async () => {
    const { service, findMany } = createService([]);

    await expect(service.listPendingReviews(superAdminViewer)).resolves.toEqual(
      [],
    );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { teamId: null, reviewerUserId: 'chief-a' },
            expect.any(Object),
          ],
        },
      }),
    );
  });

  it('denies Members from the review queue', async () => {
    const { service } = createService([]);

    await expect(
      service.listPendingReviews(memberViewer),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'FORBIDDEN' },
    });
  });
});
