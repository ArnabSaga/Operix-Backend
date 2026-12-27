import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  AdminPromotionRequestStatus,
  TaskCompletionMode,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import { writeActivity } from '../../shared/activity/activity-write.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { runSerializableTransaction } from '../../shared/database/serializable-transaction.js';
import type { PrismaTransactionClient } from '../../shared/database/transaction-client.type.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import { createNotification } from '../../shared/notification/notification-write.js';
import { resolveNotifications } from '../../shared/notification/notification-resolution.js';
import {
  createPaginationMeta,
  normalizePagination,
} from '../../shared/pagination/pagination.helper.js';
import type { ApproveAdminPromotionRequestDto } from './dto/approve-admin-promotion-request.dto.js';
import type { CreateAdminPromotionRequestDto } from './dto/create-admin-promotion-request.dto.js';
import type { ListAdminPromotionRequestsQueryDto } from './dto/list-admin-promotion-requests-query.dto.js';
import type { RejectAdminPromotionRequestDto } from './dto/reject-admin-promotion-request.dto.js';
import {
  ADMIN_PROMOTION_ACTIVITY,
  ADMIN_PROMOTION_BLOCKER,
  ADMIN_PROMOTION_ERROR_CODE,
  ADMIN_PROMOTION_NOTIFICATION,
  ADMIN_PROMOTION_NOTIFICATION_TARGET,
  ADMIN_PROMOTION_TRANSACTION_TIMEOUT_MS,
  type AdminPromotionBlockerCode,
} from './admin-promotion.constant.js';
import type {
  AdminPromotionMyStatusResponse,
  PaginatedAdminPromotionRequestResponse,
  SafeAdminPromotionRequestResponse,
} from './admin-promotion.interface.js';
import {
  mapAdminPromotionRequest,
  type SelectedAdminPromotionRequest,
} from './admin-promotion.mapper.js';
import { adminPromotionRequestSelect } from './admin-promotion.select.js';

export interface PromotionBlockerSummary {
  code: AdminPromotionBlockerCode;
  count: number;
}

@Injectable()
export class AdminPromotionService {
  private readonly logger = new Logger(AdminPromotionService.name);

  constructor(private readonly prisma: PrismaService) {}

  async createRequest(
    viewer: OperixViewer,
    dto: CreateAdminPromotionRequestDto,
  ): Promise<SafeAdminPromotionRequestResponse> {
    try {
      const created = await runSerializableTransaction(
        this.prisma,
        async (tx) => {
          const actor = await tx.user.findFirst({
            where: {
              id: viewer.userId,
              role: UserRole.MEMBER,
              status: UserStatus.ACTIVE,
            },
            select: { id: true, name: true },
          });
          if (!actor) {
            throw new AppException(
              HttpStatus.FORBIDDEN,
              APP_ERROR_CODE.FORBIDDEN,
              'Only an active Member may request Admin access.',
            );
          }

          const pending = await tx.adminPromotionRequest.findFirst({
            where: {
              requesterId: actor.id,
              status: AdminPromotionRequestStatus.PENDING,
            },
            select: { id: true },
          });
          if (pending) throw this.alreadyPending();

          const request = await tx.adminPromotionRequest.create({
            data: {
              requesterId: actor.id,
              requestedRole: UserRole.ADMIN,
              reason: dto.reason,
            },
            select: adminPromotionRequestSelect,
          });

          await writeActivity(tx, {
            actorId: actor.id,
            action: ADMIN_PROMOTION_ACTIVITY.REQUESTED,
            entityType: 'ADMIN_PROMOTION_REQUEST',
            entityId: request.id,
          });

          const reviewers = await tx.user.findMany({
            where: {
              role: UserRole.SUPER_ADMIN,
              status: UserStatus.ACTIVE,
            },
            select: { id: true },
          });
          for (const reviewer of reviewers) {
            await createNotification(tx, {
              receiverId: reviewer.id,
              actorId: actor.id,
              type: ADMIN_PROMOTION_NOTIFICATION.REQUESTED,
              title: 'New Admin promotion request',
              body: `${actor.name} requested Admin access.`,
              targetType: ADMIN_PROMOTION_NOTIFICATION_TARGET.REVIEW,
              targetId: request.id,
            });
          }
          if (reviewers.length === 0) {
            this.logger.error(
              'Admin promotion request created without an active Super Admin reviewer.',
              { eventId: request.publicId },
            );
          }

          return request;
        },
        { timeoutMs: ADMIN_PROMOTION_TRANSACTION_TIMEOUT_MS },
      );
      return mapAdminPromotionRequest(created);
    } catch (error) {
      if (isUniqueConstraintViolation(error)) throw this.alreadyPending();
      throw error;
    }
  }

  async getMyStatus(
    viewer: OperixViewer,
  ): Promise<AdminPromotionMyStatusResponse> {
    const [actor, requests] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: viewer.userId },
        select: { role: true, status: true },
      }),
      this.prisma.adminPromotionRequest.findMany({
        where: { requesterId: viewer.userId },
        select: adminPromotionRequestSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 20,
      }),
    ]);

    const mapped = requests.map(mapAdminPromotionRequest);
    const hasPending = mapped.some(
      (request) => request.status === AdminPromotionRequestStatus.PENDING,
    );
    return {
      canRequest:
        actor?.role === UserRole.MEMBER &&
        actor.status === UserStatus.ACTIVE &&
        !hasPending,
      latestRequest: mapped[0] ?? null,
      requests: mapped,
    };
  }

  async listRequests(
    query: ListAdminPromotionRequestsQueryDto,
  ): Promise<PaginatedAdminPromotionRequestResponse> {
    const pagination = normalizePagination(query);
    const q = query.q?.trim();
    const where: Prisma.AdminPromotionRequestWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(q
        ? {
            OR: [
              { requester: { name: { contains: q, mode: 'insensitive' } } },
              { requester: { email: { contains: q, mode: 'insensitive' } } },
              {
                requester: {
                  employeeId: { contains: q, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.adminPromotionRequest.findMany({
        where,
        select: adminPromotionRequestSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: pagination.skip,
        take: pagination.take,
      }),
      this.prisma.adminPromotionRequest.count({ where }),
    ]);

    return {
      data: data.map(mapAdminPromotionRequest),
      meta: createPaginationMeta({ ...pagination, total }),
    };
  }

  async getRequest(
    requestId: string,
  ): Promise<SafeAdminPromotionRequestResponse> {
    const request = await this.prisma.adminPromotionRequest.findUnique({
      where: { publicId: requestId },
      select: adminPromotionRequestSelect,
    });
    if (!request) throw this.notFound();
    return mapAdminPromotionRequest(request);
  }

  async approve(
    viewer: OperixViewer,
    requestId: string,
    dto?: ApproveAdminPromotionRequestDto,
  ): Promise<SafeAdminPromotionRequestResponse> {
    const note = normalizeOptionalText(dto?.note);
    const decided = await runSerializableTransaction(
      this.prisma,
      async (tx) => {
        const reviewer = await this.resolveActiveReviewer(tx, viewer);
        const request = await this.lockPendingRequest(tx, requestId);
        if (request.requesterId === reviewer.id) throw this.selfReview();

        const requester = await tx.user.findUnique({
          where: { id: request.requesterId },
          select: {
            id: true,
            role: true,
            status: true,
            teamMembership: { select: { id: true, teamId: true } },
          },
        });
        if (
          requester?.status !== UserStatus.ACTIVE ||
          requester.role !== UserRole.MEMBER
        ) {
          throw new AppException(
            HttpStatus.CONFLICT,
            ADMIN_PROMOTION_ERROR_CODE.REQUESTER_NOT_ELIGIBLE,
            'The requester is no longer an active Member eligible for promotion.',
          );
        }

        const blockers = await this.findPromotionBlockers(tx, requester.id);
        if (blockers.length > 0) {
          throw new AppException(
            HttpStatus.CONFLICT,
            ADMIN_PROMOTION_ERROR_CODE.BLOCKED_BY_UNRESOLVED_WORK,
            `This Member still has unresolved work: ${formatPromotionBlockers(blockers)}. Resolve or reassign these items before approving promotion.`,
            { blockers },
          );
        }

        const now = new Date();
        const promoted = await tx.user.updateMany({
          where: {
            id: requester.id,
            role: UserRole.MEMBER,
            status: UserStatus.ACTIVE,
          },
          data: { role: UserRole.ADMIN },
        });
        if (promoted.count !== 1) {
          throw new AppException(
            HttpStatus.CONFLICT,
            ADMIN_PROMOTION_ERROR_CODE.REQUESTER_NOT_ELIGIBLE,
            'The requester changed while approving. Refresh and try again.',
          );
        }

        // TeamMember is a Member-role relationship. Removing it atomically
        // keeps role/membership invariants and Team counts consistent. Task
        // attribution and historical records are untouched.
        const teamMember = requester.teamMembership;
        if (teamMember) {
          const deleted = await tx.teamMember.deleteMany({
            where: { id: teamMember.id, memberId: requester.id },
          });
          if (deleted.count !== 1) {
            throw new AppException(
              HttpStatus.CONFLICT,
              APP_ERROR_CODE.CONCURRENT_MODIFICATION,
              'Team membership changed while approving. Refresh and try again.',
            );
          }
        }

        const transitioned = await tx.adminPromotionRequest.updateMany({
          where: {
            id: request.id,
            status: AdminPromotionRequestStatus.PENDING,
          },
          data: {
            status: AdminPromotionRequestStatus.APPROVED,
            reviewerId: reviewer.id,
            reviewReason: note,
            decisionAt: now,
          },
        });
        if (transitioned.count !== 1) throw this.notPending();

        await resolveNotifications(tx, {
          targetType: ADMIN_PROMOTION_NOTIFICATION_TARGET.REVIEW,
          targetId: request.id,
          resolution: AdminPromotionRequestStatus.APPROVED,
          resolvedAt: now,
        });
        await createNotification(tx, {
          receiverId: requester.id,
          actorId: reviewer.id,
          type: ADMIN_PROMOTION_NOTIFICATION.APPROVED,
          title: 'Admin access approved',
          body: 'Your request for Admin access was approved. Team assignment remains managed separately by a Super Admin.',
          targetType: ADMIN_PROMOTION_NOTIFICATION_TARGET.RESULT,
          targetId: request.id,
        });
        await writeActivity(tx, {
          actorId: reviewer.id,
          action: ADMIN_PROMOTION_ACTIVITY.APPROVED,
          entityType: 'ADMIN_PROMOTION_REQUEST',
          entityId: request.id,
          metadata: {
            previousRole: UserRole.MEMBER,
            newRole: UserRole.ADMIN,
            teamMembershipRemoved: teamMember !== null,
          },
        });

        return tx.adminPromotionRequest.findUniqueOrThrow({
          where: { id: request.id },
          select: adminPromotionRequestSelect,
        });
      },
      { timeoutMs: ADMIN_PROMOTION_TRANSACTION_TIMEOUT_MS },
    );

    return mapAdminPromotionRequest(decided);
  }

  async reject(
    viewer: OperixViewer,
    requestId: string,
    dto?: RejectAdminPromotionRequestDto,
  ): Promise<SafeAdminPromotionRequestResponse> {
    const reason = normalizeOptionalText(dto?.reason);
    const decided = await runSerializableTransaction(
      this.prisma,
      async (tx) => {
        const reviewer = await this.resolveActiveReviewer(tx, viewer);
        const request = await this.lockPendingRequest(tx, requestId);
        if (request.requesterId === reviewer.id) throw this.selfReview();

        const now = new Date();
        const transitioned = await tx.adminPromotionRequest.updateMany({
          where: {
            id: request.id,
            status: AdminPromotionRequestStatus.PENDING,
          },
          data: {
            status: AdminPromotionRequestStatus.REJECTED,
            reviewerId: reviewer.id,
            reviewReason: reason,
            decisionAt: now,
          },
        });
        if (transitioned.count !== 1) throw this.notPending();

        await resolveNotifications(tx, {
          targetType: ADMIN_PROMOTION_NOTIFICATION_TARGET.REVIEW,
          targetId: request.id,
          resolution: AdminPromotionRequestStatus.REJECTED,
          resolvedAt: now,
        });
        await createNotification(tx, {
          receiverId: request.requesterId,
          actorId: reviewer.id,
          type: ADMIN_PROMOTION_NOTIFICATION.REJECTED,
          title: 'Admin access request rejected',
          body: reason
            ? `Your request for Admin access was rejected: ${reason}`
            : 'Your request for Admin access was rejected.',
          targetType: ADMIN_PROMOTION_NOTIFICATION_TARGET.RESULT,
          targetId: request.id,
        });
        await writeActivity(tx, {
          actorId: reviewer.id,
          action: ADMIN_PROMOTION_ACTIVITY.REJECTED,
          entityType: 'ADMIN_PROMOTION_REQUEST',
          entityId: request.id,
          metadata: { reasonProvided: reason !== null },
        });

        return tx.adminPromotionRequest.findUniqueOrThrow({
          where: { id: request.id },
          select: adminPromotionRequestSelect,
        });
      },
      { timeoutMs: ADMIN_PROMOTION_TRANSACTION_TIMEOUT_MS },
    );

    return mapAdminPromotionRequest(decided);
  }

  private async resolveActiveReviewer(
    tx: PrismaTransactionClient,
    viewer: OperixViewer,
  ): Promise<{ id: string }> {
    const reviewer = await tx.user.findFirst({
      where: {
        id: viewer.userId,
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });
    if (!reviewer) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        APP_ERROR_CODE.FORBIDDEN,
        'Only an active Super Admin may review Admin promotion requests.',
      );
    }
    return reviewer;
  }

  private async lockPendingRequest(
    tx: PrismaTransactionClient,
    requestId: string,
  ): Promise<{
    id: string;
    requesterId: string;
    status: AdminPromotionRequestStatus;
  }> {
    const existing = await tx.adminPromotionRequest.findUnique({
      where: { publicId: requestId },
      select: { id: true, requesterId: true },
    });
    if (!existing) throw this.notFound();

    await tx.$queryRaw`SELECT id FROM "admin_promotion_request" WHERE id = ${existing.id} FOR UPDATE`;
    // Lock the requester so concurrent decisions and role changes serialize.
    await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${existing.requesterId} FOR UPDATE`;

    const request = await tx.adminPromotionRequest.findUnique({
      where: { id: existing.id },
      select: { id: true, requesterId: true, status: true },
    });
    if (!request) throw this.notFound();
    if (request.status !== AdminPromotionRequestStatus.PENDING) {
      throw this.notPending();
    }
    return request;
  }

  /**
   * Inspects role-dependent open work before a Member becomes an Admin.
   * Nothing here mutates or silently abandons work.
   */
  private async findPromotionBlockers(
    tx: PrismaTransactionClient,
    userId: string,
  ): Promise<PromotionBlockerSummary[]> {
    const [
      activeTaskAssignments,
      pendingSubmissions,
      reviewCandidates,
      activeTeamRecurrences,
      activeBatchRecurrences,
    ] = await Promise.all([
      tx.taskAssignment.count({
        where: {
          responsibleUserId: userId,
          unassignedAt: null,
          task: {
            status: {
              notIn: [
                TaskStatus.DRAFT,
                TaskStatus.COMPLETED,
                TaskStatus.CANCELLED,
              ],
            },
          },
        },
      }),
      tx.taskSubmission.count({
        where: {
          submittedById: userId,
          task: {
            status: {
              in: [
                TaskStatus.SUBMITTED,
                TaskStatus.UNDER_REVIEW,
                TaskStatus.RESUBMITTED,
                TaskStatus.REVISION_REQUIRED,
              ],
            },
          },
        },
      }),
      tx.task.findMany({
        where: {
          reviewerUserId: userId,
          completionMode: TaskCompletionMode.REVIEW_REQUIRED,
          status: { in: [TaskStatus.SUBMITTED, TaskStatus.RESUBMITTED] },
        },
        select: {
          id: true,
          submissions: {
            orderBy: [{ version: 'desc' }, { id: 'desc' }],
            take: 1,
            select: { reviews: { take: 1, select: { id: true } } },
          },
        },
      }),
      tx.taskRecurrence.count({
        where: {
          defaultResponsibleUserId: userId,
          isActive: true,
          teamId: { not: null },
        },
      }),
      tx.taskBatchRecurrenceRecipient.count({
        where: {
          userId,
          recurrence: { isActive: true },
        },
      }),
    ]);

    const pendingReviews = reviewCandidates.filter(
      (task) => task.submissions[0]?.reviews.length === 0,
    ).length;

    const blockers: PromotionBlockerSummary[] = [];
    const push = (code: AdminPromotionBlockerCode, count: number) => {
      if (count > 0) blockers.push({ code, count });
    };
    push(
      ADMIN_PROMOTION_BLOCKER.ACTIVE_TASK_ASSIGNMENTS,
      activeTaskAssignments,
    );
    push(ADMIN_PROMOTION_BLOCKER.PENDING_SUBMISSIONS, pendingSubmissions);
    push(ADMIN_PROMOTION_BLOCKER.PENDING_REVIEW_OBLIGATIONS, pendingReviews);
    push(
      ADMIN_PROMOTION_BLOCKER.ACTIVE_TEAM_RECURRENCES,
      activeTeamRecurrences,
    );
    push(
      ADMIN_PROMOTION_BLOCKER.ACTIVE_BATCH_RECURRENCES,
      activeBatchRecurrences,
    );
    return blockers;
  }

  private notFound(): AppException {
    return new AppException(
      HttpStatus.NOT_FOUND,
      ADMIN_PROMOTION_ERROR_CODE.NOT_FOUND,
      'Admin promotion request not found.',
    );
  }

  private notPending(): AppException {
    return new AppException(
      HttpStatus.CONFLICT,
      ADMIN_PROMOTION_ERROR_CODE.NOT_PENDING,
      'This promotion request is no longer pending.',
    );
  }

  private alreadyPending(): AppException {
    return new AppException(
      HttpStatus.CONFLICT,
      ADMIN_PROMOTION_ERROR_CODE.ALREADY_PENDING,
      'You already have a pending Admin access request.',
    );
  }

  private selfReview(): AppException {
    return new AppException(
      HttpStatus.FORBIDDEN,
      ADMIN_PROMOTION_ERROR_CODE.SELF_REVIEW_FORBIDDEN,
      'You cannot review your own promotion request.',
    );
  }
}

function formatPromotionBlockers(blockers: PromotionBlockerSummary[]): string {
  const labels: Record<AdminPromotionBlockerCode, string> = {
    ACTIVE_TASK_ASSIGNMENTS: 'active Task assignment',
    PENDING_SUBMISSIONS: 'pending submission',
    PENDING_REVIEW_OBLIGATIONS: 'pending review obligation',
    ACTIVE_TEAM_RECURRENCES: 'active Team recurrence responsibility',
    ACTIVE_BATCH_RECURRENCES: 'active recurring batch selection',
  };
  return blockers
    .map(
      (blocker) =>
        `${blocker.count} ${labels[blocker.code]}${blocker.count === 1 ? '' : 's'}`,
    )
    .join(', ');
}

function normalizeOptionalText(value: string | undefined): string | null {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : null;
}

function isUniqueConstraintViolation(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  ) {
    return true;
  }
  const meta = (
    error as {
      meta?: {
        code?: unknown;
        driverAdapterError?: { cause?: { originalCode?: unknown } };
      };
    }
  )?.meta;
  return (
    meta?.code === '23505' ||
    meta?.driverAdapterError?.cause?.originalCode === '23505'
  );
}

export type { SelectedAdminPromotionRequest };
