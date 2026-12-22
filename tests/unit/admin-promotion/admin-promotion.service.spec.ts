import { HttpStatus } from '@nestjs/common';
import {
  AdminPromotionRequestStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import type { PrismaService } from '../../../src/database/prisma.service';
import { AdminPromotionService } from '../../../src/modules/admin-promotion/admin-promotion.service';
import {
  ADMIN_PROMOTION_ACTIVITY,
  ADMIN_PROMOTION_ERROR_CODE,
  ADMIN_PROMOTION_NOTIFICATION,
  ADMIN_PROMOTION_NOTIFICATION_TARGET,
} from '../../../src/modules/admin-promotion/admin-promotion.constant';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

const jestApi = import.meta.jest;
const requestDbId = 'promotion-db';
const requestPublicId = '77777777-7777-4777-8777-777777777777';

const memberViewer: OperixViewer = {
  userId: 'member-db',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
  scope: { type: 'MEMBER', teamId: 'team-db' },
};
const superAdminViewer: OperixViewer = {
  userId: 'sa-db',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'GLOBAL' },
};

function selectedRequest(
  status: AdminPromotionRequestStatus = AdminPromotionRequestStatus.PENDING,
) {
  return {
    id: requestDbId,
    publicId: requestPublicId,
    requestedRole: UserRole.ADMIN,
    reason: 'I manage operational schedules for my Team.',
    status,
    reviewReason: null,
    decisionAt:
      status === AdminPromotionRequestStatus.PENDING ? null : new Date(),
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    updatedAt: new Date('2026-12-01T10:00:00.000Z'),
    requester: {
      publicId: '88888888-8888-4888-8888-888888888888',
      name: 'Member One',
      email: 'member@example.com',
      employeeId: null,
      designation: null,
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
      teamMembership: {
        team: {
          publicId: '99999999-9999-4999-8999-999999999999',
          name: 'Team One',
        },
      },
    },
    reviewer: null,
  };
}

function createHarness() {
  const pendingResult = selectedRequest(AdminPromotionRequestStatus.PENDING);
  const tx = {
    $queryRaw: jestApi.fn().mockResolvedValue([]),
    user: {
      findFirst: jestApi.fn().mockResolvedValue({
        id: 'member-db',
        name: 'Member One',
      }),
      findUnique: jestApi.fn().mockResolvedValue({
        id: 'member-db',
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
        teamMembership: { id: 'team-member-db', teamId: 'team-db' },
      }),
      updateMany: jestApi.fn().mockResolvedValue({ count: 1 }),
      findMany: jestApi.fn().mockResolvedValue([{ id: 'sa-db' }]),
    },
    adminPromotionRequest: {
      findFirst: jestApi.fn().mockResolvedValue(null),
      create: jestApi.fn().mockResolvedValue(pendingResult),
      findMany: jestApi.fn().mockResolvedValue([pendingResult]),
      count: jestApi.fn().mockResolvedValue(1),
      findUnique: jestApi
        .fn()
        .mockImplementation(
          ({ where }: { where?: { publicId?: string; id?: string } }) => {
            if (where?.publicId) {
              return Promise.resolve({
                id: requestDbId,
                requesterId: 'member-db',
              });
            }
            if (where?.id) {
              return Promise.resolve({
                id: requestDbId,
                requesterId: 'member-db',
                status: AdminPromotionRequestStatus.PENDING,
                publicId: requestPublicId,
              });
            }
            return Promise.resolve(null);
          },
        ),
      updateMany: jestApi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jestApi
        .fn()
        .mockResolvedValue(
          selectedRequest(AdminPromotionRequestStatus.APPROVED),
        ),
    },
    teamMember: { deleteMany: jestApi.fn().mockResolvedValue({ count: 1 }) },
    taskAssignment: { count: jestApi.fn().mockResolvedValue(0) },
    taskSubmission: { count: jestApi.fn().mockResolvedValue(0) },
    task: { findMany: jestApi.fn().mockResolvedValue([]) },
    taskRecurrence: { count: jestApi.fn().mockResolvedValue(0) },
    taskBatchRecurrenceRecipient: {
      count: jestApi.fn().mockResolvedValue(0),
    },
    notification: {
      create: jestApi.fn().mockResolvedValue({ id: 'notification-db' }),
      updateMany: jestApi.fn().mockResolvedValue({ count: 1 }),
    },
    activityLog: {
      create: jestApi.fn().mockResolvedValue({ id: 'activity-db' }),
    },
  };
  const prisma = {
    $transaction: jestApi.fn(
      (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    ),
    user: tx.user,
    adminPromotionRequest: tx.adminPromotionRequest,
  } as unknown as PrismaService;
  return { service: new AdminPromotionService(prisma), tx };
}

function expectAppException(
  error: unknown,
  status: number,
  code: string,
): void {
  const exception = error as {
    getStatus: () => number;
    getResponse: () => { code: string; details?: unknown };
  };
  expect(exception.getStatus()).toBe(status);
  expect(exception.getResponse().code).toBe(code);
}

describe('AdminPromotionService', () => {
  it('creates a pending ADMIN request for an active Member and notifies active Super Admins', async () => {
    const { service, tx } = createHarness();

    const result = await service.createRequest(memberViewer, {
      reason: 'I manage operational schedules for my Team.',
    });

    expect(result.id).toBe(requestPublicId);
    expect(result.requestedRole).toBe(UserRole.ADMIN);
    expect(tx.adminPromotionRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          requesterId: 'member-db',
          requestedRole: UserRole.ADMIN,
          reason: 'I manage operational schedules for my Team.',
        },
      }),
    );
    expect(tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        receiverId: 'sa-db',
        type: ADMIN_PROMOTION_NOTIFICATION.REQUESTED,
        targetType: ADMIN_PROMOTION_NOTIFICATION_TARGET.REVIEW,
        targetId: requestDbId,
      }) as Record<string, unknown>,
    });
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'member-db',
        action: ADMIN_PROMOTION_ACTIVITY.REQUESTED,
      }) as Record<string, unknown>,
    });
  });

  it('rejects non-Members and duplicate pending requests', async () => {
    const nonMember = createHarness();
    nonMember.tx.user.findFirst.mockResolvedValue(null);
    await nonMember.service
      .createRequest(memberViewer, { reason: 'Reason text' })
      .then(
        () => fail('expected rejection'),
        (error: unknown) =>
          expectAppException(error, HttpStatus.FORBIDDEN, 'FORBIDDEN'),
      );
    expect(nonMember.tx.adminPromotionRequest.create).not.toHaveBeenCalled();

    const duplicate = createHarness();
    duplicate.tx.adminPromotionRequest.findFirst.mockResolvedValue({
      id: 'existing-db',
    });
    await duplicate.service
      .createRequest(memberViewer, { reason: 'Reason text' })
      .then(
        () => fail('expected rejection'),
        (error: unknown) =>
          expectAppException(
            error,
            HttpStatus.CONFLICT,
            ADMIN_PROMOTION_ERROR_CODE.ALREADY_PENDING,
          ),
      );
    expect(duplicate.tx.adminPromotionRequest.create).not.toHaveBeenCalled();
  });

  it('atomically promotes a Member, removes obsolete Team membership, resolves review notifications, and audits', async () => {
    const { service, tx } = createHarness();
    tx.user.findFirst.mockResolvedValue({ id: 'sa-db' });

    const result = await service.approve(superAdminViewer, requestPublicId, {
      note: 'Approved after review.',
    });

    expect(result.status).toBe(AdminPromotionRequestStatus.APPROVED);
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'member-db',
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      },
      data: { role: UserRole.ADMIN },
    });
    expect(tx.teamMember.deleteMany).toHaveBeenCalledWith({
      where: { id: 'team-member-db', memberId: 'member-db' },
    });
    expect(tx.adminPromotionRequest.updateMany).toHaveBeenCalledWith({
      where: {
        id: requestDbId,
        status: AdminPromotionRequestStatus.PENDING,
      },
      data: {
        status: AdminPromotionRequestStatus.APPROVED,
        reviewerId: 'sa-db',
        reviewReason: 'Approved after review.',
        decisionAt: expect.any(Date) as Date,
      },
    });
    expect(tx.notification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          targetType: ADMIN_PROMOTION_NOTIFICATION_TARGET.REVIEW,
          targetId: requestDbId,
          resolvedAt: null,
        },
        data: expect.objectContaining({
          resolution: AdminPromotionRequestStatus.APPROVED,
        }) as Record<string, unknown>,
      }),
    );
    expect(tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        receiverId: 'member-db',
        type: ADMIN_PROMOTION_NOTIFICATION.APPROVED,
        targetType: ADMIN_PROMOTION_NOTIFICATION_TARGET.RESULT,
      }) as Record<string, unknown>,
    });
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'sa-db',
        action: ADMIN_PROMOTION_ACTIVITY.APPROVED,
      }) as Record<string, unknown>,
    });
  });

  it('blocks approval when unresolved work would be invalidated', async () => {
    const { service, tx } = createHarness();
    tx.user.findFirst.mockResolvedValue({ id: 'sa-db' });
    tx.taskAssignment.count.mockResolvedValue(2);
    tx.taskSubmission.count.mockResolvedValue(1);

    const error = await service
      .approve(superAdminViewer, requestPublicId, {})
      .then(
        () => null,
        (caught: unknown) => caught,
      );

    expectAppException(
      error,
      HttpStatus.CONFLICT,
      ADMIN_PROMOTION_ERROR_CODE.BLOCKED_BY_UNRESOLVED_WORK,
    );
    const response = (
      error as {
        getResponse: () => { message?: string; details?: unknown };
      }
    ).getResponse();
    expect(response.message).toContain('2 active Task assignments');
    expect(response.details).toEqual({
      blockers: expect.arrayContaining([
        { code: 'ACTIVE_TASK_ASSIGNMENTS', count: 2 },
        { code: 'PENDING_SUBMISSIONS', count: 1 },
      ]) as unknown[],
    });
    expect(tx.user.updateMany).not.toHaveBeenCalled();
    expect(tx.teamMember.deleteMany).not.toHaveBeenCalled();
    expect(tx.adminPromotionRequest.updateMany).not.toHaveBeenCalled();
  });

  it('requires an active Super Admin reviewer and an eligible requester', async () => {
    const nonReviewer = createHarness();
    nonReviewer.tx.user.findFirst.mockResolvedValue(null);
    await nonReviewer.service
      .approve(superAdminViewer, requestPublicId, {})
      .then(
        () => fail('expected rejection'),
        (error: unknown) =>
          expectAppException(error, HttpStatus.FORBIDDEN, 'FORBIDDEN'),
      );
    expect(
      nonReviewer.tx.adminPromotionRequest.findUnique,
    ).not.toHaveBeenCalled();

    const ineligible = createHarness();
    ineligible.tx.user.findFirst.mockResolvedValue({ id: 'sa-db' });
    ineligible.tx.user.findUnique.mockResolvedValue({
      id: 'member-db',
      role: UserRole.MEMBER,
      status: UserStatus.SUSPENDED,
      teamMembership: null,
    });
    await ineligible.service
      .approve(superAdminViewer, requestPublicId, {})
      .then(
        () => fail('expected rejection'),
        (error: unknown) =>
          expectAppException(
            error,
            HttpStatus.CONFLICT,
            ADMIN_PROMOTION_ERROR_CODE.REQUESTER_NOT_ELIGIBLE,
          ),
      );
    expect(ineligible.tx.user.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a pending request without changing role or Team membership', async () => {
    const { service, tx } = createHarness();
    tx.user.findFirst.mockResolvedValue({ id: 'sa-db' });
    tx.adminPromotionRequest.findUniqueOrThrow.mockResolvedValue(
      selectedRequest(AdminPromotionRequestStatus.REJECTED),
    );

    const result = await service.reject(superAdminViewer, requestPublicId, {
      reason: 'Please complete current assignments first.',
    });

    expect(result.status).toBe(AdminPromotionRequestStatus.REJECTED);
    expect(tx.user.updateMany).not.toHaveBeenCalled();
    expect(tx.teamMember.deleteMany).not.toHaveBeenCalled();
    expect(tx.adminPromotionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: AdminPromotionRequestStatus.REJECTED,
          reviewerId: 'sa-db',
          reviewReason: 'Please complete current assignments first.',
        }) as Record<string, unknown>,
      }),
    );
    expect(tx.notification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          resolution: AdminPromotionRequestStatus.REJECTED,
        }) as Record<string, unknown>,
      }),
    );
    expect(tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        receiverId: 'member-db',
        type: ADMIN_PROMOTION_NOTIFICATION.REJECTED,
      }) as Record<string, unknown>,
    });
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'sa-db',
        action: ADMIN_PROMOTION_ACTIVITY.REJECTED,
      }) as Record<string, unknown>,
    });
  });

  it('returns own request status and eligibility only for the viewer', async () => {
    const { service, tx } = createHarness();

    const pending = await service.getMyStatus(memberViewer);
    expect(pending.canRequest).toBe(false);
    expect(pending.requests).toHaveLength(1);
    expect(tx.adminPromotionRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { requesterId: 'member-db' },
      }),
    );

    tx.adminPromotionRequest.findMany.mockResolvedValue([]);
    const eligible = await service.getMyStatus(memberViewer);
    expect(eligible.canRequest).toBe(true);
    expect(eligible.latestRequest).toBeNull();

    tx.user.findUnique.mockResolvedValue({
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
    });
    const admin = await service.getMyStatus(superAdminViewer);
    expect(admin.canRequest).toBe(false);
  });
});
