import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DateTime } from 'luxon';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  TaskCompletionMode,
  TaskReviewAction,
  TaskStatus,
  UserRole,
} from '../../../generated/prisma/enums.js';
import type { ApplicationConfiguration } from '../../config/configuration.js';
import { PrismaService } from '../../database/prisma.service.js';
import { writeActivity } from '../../shared/activity/activity-write.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { runSerializableTransaction } from '../../shared/database/serializable-transaction.js';
import { createNotification } from '../../shared/notification/notification-write.js';
import { PerformanceRecognitionService } from '../notification/performance-recognition.service.js';
import { TeamRiskService } from '../notification/team-risk.service.js';
import type { CreateReviewDto } from './dto/create-review.dto.js';
import { REVIEW_ACTIVITY, REVIEW_NOTIFICATION } from './review.constant.js';
import type {
  PendingReviewItem,
  SafeReviewResponse,
} from './review.interface.js';
import { reviewSelect } from './review.select.js';
import {
  assertReviewAuthority,
  resolveReviewableSubmission,
} from './submission-review.policy.js';

@Injectable()
export class ReviewService {
  private readonly logger = new Logger(ReviewService.name);
  private readonly timezone: string;

  constructor(
    private readonly prisma: PrismaService,
    configService?: ConfigService<ApplicationConfiguration, true>,
    private readonly recognitionService?: PerformanceRecognitionService,
    private readonly teamRiskService?: TeamRiskService,
  ) {
    this.timezone =
      configService?.get('app.businessTimezone', { infer: true }) ??
      'Asia/Dhaka';
  }

  /**
   * Authorized pending-review discovery.
   *
   * The SQL predicate narrows by current review authority (current Team Admin
   * for Team Tasks, named reviewer for Teamless Tasks) and the service checks
   * the latest submission and absence of a review. This mirrors
   * `resolveReviewableSubmission` so the queue can never advertise a submission
   * the review action would reject.
   */
  async listPendingReviews(viewer: OperixViewer): Promise<PendingReviewItem[]> {
    assertReviewAuthority(viewer);

    const authorityWhere: Prisma.TaskWhereInput =
      viewer.role === UserRole.ADMIN
        ? {
            OR: [
              { teamId: { not: null }, team: { adminId: viewer.userId } },
              { teamId: null, reviewerUserId: viewer.userId },
            ],
          }
        : { teamId: null, reviewerUserId: viewer.userId };

    const tasks = await this.prisma.task.findMany({
      where: {
        AND: [
          authorityWhere,
          {
            status: { in: [TaskStatus.SUBMITTED, TaskStatus.RESUBMITTED] },
            completionMode: TaskCompletionMode.REVIEW_REQUIRED,
          },
        ],
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 100,
      select: {
        publicId: true,
        title: true,
        priority: true,
        status: true,
        dueAt: true,
        team: { select: { publicId: true, name: true } },
        submissions: {
          orderBy: [{ version: 'desc' }, { id: 'desc' }],
          take: 1,
          select: {
            publicId: true,
            version: true,
            editRevision: true,
            submittedAt: true,
            submittedBy: { select: { publicId: true, name: true } },
            reviews: { take: 1, select: { id: true } },
          },
        },
      },
    });

    const pending: PendingReviewItem[] = [];
    for (const task of tasks) {
      const latest = task.submissions[0];
      if (!latest || latest.reviews.length > 0) continue;
      pending.push({
        submissionId: latest.publicId,
        taskId: task.publicId,
        taskTitle: task.title,
        taskStatus: task.status,
        priority: task.priority,
        dueAt: task.dueAt,
        team: task.team
          ? { id: task.team.publicId, name: task.team.name }
          : null,
        submittedBy: latest.submittedBy
          ? { id: latest.submittedBy.publicId, name: latest.submittedBy.name }
          : null,
        version: latest.version,
        editRevision: latest.editRevision,
        submittedAt: latest.submittedAt,
      });
    }
    return pending;
  }

  async createReview(
    viewer: OperixViewer,
    submissionId: string,
    dto: CreateReviewDto,
  ): Promise<SafeReviewResponse> {
    assertReviewAuthority(viewer);
    let completed: { taskPublicId: string; memberId: string } | null = null;

    const response = await runSerializableTransaction(
      this.prisma,
      async (tx) => {
        const submission = await resolveReviewableSubmission(
          tx,
          viewer,
          submissionId,
        );

        const reviewStartedAt = new Date();

        await tx.task.update({
          where: {
            id: submission.taskId,
          },
          data: {
            status: TaskStatus.UNDER_REVIEW,
          },
          select: {
            id: true,
          },
        });

        await tx.taskStatusHistory.create({
          data: {
            taskId: submission.taskId,
            fromStatus: submission.task.status,
            toStatus: TaskStatus.UNDER_REVIEW,
            changedById: viewer.userId,
            notes: 'Task review started.',
            changedAt: reviewStartedAt,
          },
        });

        const decisionAt = createMonotonicDecisionDate(reviewStartedAt);
        const review = await tx.taskReview.create({
          data: {
            submissionId: submission.id,
            reviewerId: viewer.userId,
            action: dto.action,
            feedback: dto.feedback ?? null,
            reviewedAt: decisionAt,
          },
          select: reviewSelect,
        });

        const finalStatus =
          dto.action === TaskReviewAction.APPROVE
            ? TaskStatus.COMPLETED
            : TaskStatus.REVISION_REQUIRED;

        await tx.task.update({
          where: {
            id: submission.taskId,
          },
          data: {
            status: finalStatus,
            completedAt:
              dto.action === TaskReviewAction.APPROVE ? decisionAt : undefined,
          },
          select: {
            id: true,
          },
        });

        await tx.taskStatusHistory.create({
          data: {
            taskId: submission.taskId,
            fromStatus: TaskStatus.UNDER_REVIEW,
            toStatus: finalStatus,
            changedById: viewer.userId,
            notes:
              dto.action === TaskReviewAction.APPROVE
                ? 'Task approved.'
                : 'Task revision requested.',
            changedAt: decisionAt,
          },
        });

        const activity =
          dto.action === TaskReviewAction.APPROVE
            ? REVIEW_ACTIVITY.TASK_APPROVED
            : REVIEW_ACTIVITY.TASK_REVISION_REQUESTED;

        await writeActivity(tx, {
          actorId: viewer.userId,
          action: activity,
          entityType: 'TASK',
          entityId: submission.taskId,
          metadata: {
            taskId: submission.taskId,
            submissionId: submission.id,
            reviewId: review.id,
            version: submission.version,
            action: dto.action,
          },
        });

        const approved = dto.action === TaskReviewAction.APPROVE;
        const referenceCode = submission.task.referenceCode || 'Task';
        const taskTitle = submission.task.title;
        await createNotification(tx, {
          receiverId: submission.submittedById,
          actorId: viewer.userId,
          type: approved
            ? REVIEW_NOTIFICATION.TASK_APPROVED
            : REVIEW_NOTIFICATION.TASK_REVISION_REQUESTED,
          title: approved
            ? 'Task completed successfully'
            : 'Revision requested',
          body: approved
            ? `Great work! Task ${referenceCode} (${taskTitle}) was completed on ${formatLocalDateTime(decisionAt, this.timezone)}, and your contribution has been recorded.`
            : `Revision was requested for Task ${referenceCode} (${taskTitle}). Review the feedback and resubmit when ready.`,
          targetType: approved ? 'TASK' : 'SUBMISSION',
          targetId: approved ? submission.taskId : submission.id,
        });
        if (approved) {
          completed = {
            taskPublicId: submission.task.publicId,
            memberId: submission.submittedById,
          };
        }

        return {
          submissionId: review.submission.publicId,
          reviewer: {
            id: review.reviewer.publicId,
            name: review.reviewer.name,
          },
          action: review.action,
          feedback: review.feedback,
          reviewedAt: review.reviewedAt,
          createdAt: review.createdAt,
        };
      },
    );

    const completion = completed as {
      taskPublicId: string;
      memberId: string;
    } | null;
    if (completion) {
      if (this.recognitionService) {
        await this.recognitionService
          .recordTaskCompletion({
            taskId: completion.taskPublicId,
            actorId: viewer.userId,
            source: 'REVIEW',
            memberId: completion.memberId,
          })
          .catch((error: unknown) => {
            this.logger.warn('Task completion recognition failed.', {
              eventId: completion.taskPublicId,
              errorName: error instanceof Error ? error.name : 'UnknownError',
            });
          });
      }
      if (this.teamRiskService) {
        await this.teamRiskService.reconcile().catch((error: unknown) => {
          this.logger.warn('Team risk reconciliation failed.', {
            eventId: completion.taskPublicId,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          });
        });
      }
    }

    return response;
  }
}

function formatLocalDateTime(date: Date, timezone: string): string {
  return DateTime.fromJSDate(date, { zone: 'utc' })
    .setZone(timezone)
    .toFormat('yyyy-LL-dd HH:mm');
}

function createMonotonicDecisionDate(reviewStartedAt: Date): Date {
  const decisionAt = new Date();

  if (decisionAt.getTime() <= reviewStartedAt.getTime()) {
    return new Date(reviewStartedAt.getTime() + 1);
  }

  return decisionAt;
}
