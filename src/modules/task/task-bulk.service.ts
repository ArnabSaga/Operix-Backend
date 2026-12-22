import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  TaskBatchRecipientMode,
  TaskBatchScope,
  TaskCompletionMode,
  TaskPriority,
  TaskRecurrenceBlockedReason,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import type { ApplicationConfiguration } from '../../config/configuration.js';
import { PrismaService } from '../../database/prisma.service.js';
import { writeActivity } from '../../shared/activity/activity-write.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { runSerializableTransaction } from '../../shared/database/serializable-transaction.js';
import type { PrismaTransactionClient } from '../../shared/database/transaction-client.type.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import { isPublicId } from '../../shared/identity/public-id.pipe.js';
import type { TaskAssignedEmailInput } from '../../shared/mail/mail.interface.js';
import { MailService } from '../../shared/mail/mail.service.js';
import { createNotification } from '../../shared/notification/notification-write.js';
import {
  createRecurrenceAnchor,
  getNextOccurrence,
  getOccurrenceKey,
} from '../../shared/time/business-time.js';
import type { BulkRecipientOptionsQueryDto } from './dto/bulk-recipient-preview-query.dto.js';
import type { CreateBulkTaskDto } from './dto/create-bulk-task.dto.js';
import {
  TASK_ACTIVITY,
  TASK_ERROR_CODE,
  TASK_NOTIFICATION,
} from './task.constant.js';
import type {
  BulkRecipientOption,
  BulkRecipientPreviewPerson,
  BulkRecipientPreviewResponse,
  BulkTaskResponse,
} from './task.interface.js';
import {
  assertBulkRecipientsEligible,
  assertTeamAssignable,
  blockedTeamEligibility,
  buildBulkRecipientDiagnostics,
  evaluateBulkRecipients,
  evaluateTeamAdminReviewer,
  throwTeamUnavailable,
  type BulkRecipient,
} from './task-bulk-recipients.js';
import {
  buildBulkReviewerPlan,
  type BulkReviewerPerson,
  type BulkReviewerPlan,
} from './task-bulk-reviewer.policy.js';
import { generateTaskReferenceCode } from './task-reference.js';

const BULK_TASK_TRANSACTION_TIMEOUT_MS = 60_000;
const BULK_RECURRENCE_BATCH_SIZE = 25;
const BULK_REVIEWER_LIMIT = 10;
const BULK_RECIPIENT_PREVIEW_LIMIT = 100;
const BULK_RECIPIENT_INVALID_DETAIL_LIMIT = 50;

interface BulkTemplate {
  createdById: string;
  scope: TaskBatchScope;
  recipientMode: TaskBatchRecipientMode;
  teamId: string | null;
  categoryId: string | null;
  title: string;
  description: string | null;
  remarks: string | null;
  priority: TaskPriority;
  reminderLeadMinutes: number | null;
}

@Injectable()
export class TaskBulkService {
  private readonly logger = new Logger(TaskBulkService.name);
  private readonly businessTimezone: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    configService: ConfigService<ApplicationConfiguration, true>,
  ) {
    this.businessTimezone = configService.get('app.businessTimezone', {
      infer: true,
    });
  }

  async createBulkTask(
    viewer: OperixViewer,
    dto: CreateBulkTaskDto,
  ): Promise<BulkTaskResponse> {
    this.assertCreationRole(viewer);
    if (dto.dueAt <= new Date()) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        'Bulk task due date must be in the future.',
      );
    }
    this.assertScope(dto.scope, dto.teamId);
    const { recipientMode, selectedPublicIds } =
      this.resolveRecipientModeInput(dto);
    const idempotencyKey = dto.idempotencyKey ?? null;

    let result: { response: BulkTaskResponse; mails: TaskAssignedEmailInput[] };
    try {
      result = await runSerializableTransaction(
        this.prisma,
        async (tx) => {
          // The request snapshot is never the authority for creation: re-read the
          // actor and revalidate Team administration inside the transaction.
          const actor = await this.resolveCreationActor(tx, viewer);
          this.assertScopeAuthority(actor.role, dto.scope);
          if (dto.recurrence && actor.role !== UserRole.SUPER_ADMIN) {
            throw this.forbidden(
              'Recurring bulk batches are not available for Team Admins.',
            );
          }

          if (idempotencyKey) {
            const replay = await this.findIdempotentReplay(
              tx,
              actor.id,
              idempotencyKey,
            );
            if (replay) {
              return { response: replay, mails: [] };
            }
          }

          const team = await this.resolveAuthorizedTeam(
            tx,
            actor,
            dto.scope,
            dto.teamId,
          );
          const teamId = team?.id ?? null;
          const recipients = await this.resolveRecipients(
            tx,
            dto.scope,
            teamId,
            recipientMode,
            selectedPublicIds,
          );
          const reviewerPlan = await this.resolveReviewerPlan(
            tx,
            actor,
            dto.scope,
            recipients,
          );
          assertBulkRecipientsEligible(
            dto.scope,
            evaluateBulkRecipients(
              dto.scope,
              recipients,
              reviewerPlan.blockers,
            ),
            dto.scope === TaskBatchScope.TEAM ? (dto.teamId ?? null) : null,
          );
          // Locking the actor and every selected reviewer serializes this batch
          // against concurrent deactivation, so the statuses validated above are
          // still valid at write time.
          await this.lockAndValidateReviewers(tx, {
            actorId: actor.id,
            reviewers: reviewerPlan.reviewers.map((reviewer) => reviewer.id),
            scope: dto.scope,
            recipients,
            plan: reviewerPlan,
            teamPublicId:
              dto.scope === TaskBatchScope.TEAM ? (dto.teamId ?? null) : null,
          });

          const categoryId = await this.resolveCategoryId(tx, dto.categoryId);
          const template: BulkTemplate = {
            createdById: actor.id,
            scope: dto.scope,
            recipientMode,
            teamId,
            categoryId,
            title: dto.title,
            description: dto.description ?? null,
            remarks: dto.remarks ?? null,
            priority: dto.priority ?? TaskPriority.MEDIUM,
            reminderLeadMinutes: dto.recurrence?.reminderLeadMinutes ?? null,
          };

          let recurrenceId: string | null = null;
          let occurrenceKey: string | null = null;
          if (dto.recurrence) {
            const anchor = createRecurrenceAnchor(
              dto.dueAt,
              this.businessTimezone,
              dto.recurrence.frequency,
            );
            const nextOccurrenceAt = getNextOccurrence(
              dto.dueAt,
              this.businessTimezone,
              dto.recurrence.frequency,
              anchor,
            );
            const recurrence = await tx.taskBatchRecurrence.create({
              data: {
                ...template,
                frequency: dto.recurrence.frequency,
                anchorDueAt: dto.dueAt,
                ...anchor,
                nextOccurrenceAt,
                ...(recipientMode ===
                TaskBatchRecipientMode.SELECTED_INDIVIDUALS
                  ? {
                      selectedRecipients: {
                        create: recipients.map((recipient) => ({
                          userId: recipient.id,
                        })),
                      },
                    }
                  : {}),
              },
              select: { id: true },
            });
            recurrenceId = recurrence.id;
            occurrenceKey = getOccurrenceKey(dto.dueAt, this.businessTimezone);
          }

          const materialized = await this.materializeBatch(tx, {
            template,
            dueAt: dto.dueAt,
            recipients,
            reviewerAssignments: reviewerPlan.assignments,
            recurrenceId,
            occurrenceKey,
            idempotencyKey,
          });

          return {
            response: this.toResponse(materialized.batchPublicId, recipients),
            mails: materialized.mails,
          };
        },
        { timeoutMs: BULK_TASK_TRANSACTION_TIMEOUT_MS },
      );
    } catch (error) {
      if (idempotencyKey && isUniqueConstraintError(error)) {
        const replay = await this.findIdempotentReplay(
          this.prisma,
          viewer.userId,
          idempotencyKey,
        );
        if (replay) return replay;
      }
      throw error;
    }

    await this.sendAssignmentMails(result.mails);
    return result.response;
  }

  /**
   * Read-only eligibility preview for the Everyone configuration form.
   *
   * It reuses the exact recipient resolution and reviewer evaluation the create
   * command applies, but performs no writes and never raises the assignment
   * conflict: the UI needs an answer, not an error. Creation always revalidates
   * inside its own serializable transaction.
   */
  async previewBulkRecipients(
    viewer: OperixViewer,
    scope: TaskBatchScope,
    teamPublicId?: string,
    recipientModeInput?: TaskBatchRecipientMode,
    selectedPublicIdsInput?: string[],
  ): Promise<BulkRecipientPreviewResponse> {
    this.assertCreationRole(viewer);
    this.assertScope(scope, teamPublicId);
    const { recipientMode, selectedPublicIds } = this.resolveRecipientModeInput(
      {
        recipientMode: recipientModeInput,
        recipientUserIds: selectedPublicIdsInput,
      },
    );

    const actor = await this.resolveCreationActor(this.prisma, viewer);
    this.assertScopeAuthority(actor.role, scope);

    if (scope === TaskBatchScope.GLOBAL) {
      const recipients = await this.resolveRecipients(
        this.prisma,
        scope,
        null,
        recipientMode,
        selectedPublicIds,
      );
      const plan = await this.resolveReviewerPlan(
        this.prisma,
        actor,
        scope,
        recipients,
      );
      return this.buildPreviewResponse(
        scope,
        recipientMode,
        null,
        recipients,
        plan,
      );
    }

    const team = await this.prisma.team.findFirst({
      where: {
        publicId: teamPublicId!,
        ...(actor.role === UserRole.ADMIN ? { adminId: actor.id } : {}),
      },
      select: {
        id: true,
        publicId: true,
        name: true,
        admin: { select: { id: true, role: true, status: true } },
      },
    });
    if (!team) {
      return {
        scope,
        recipientMode,
        team: null,
        eligibility: blockedTeamEligibility(scope, 'TEAM_UNAVAILABLE'),
        recipients: [],
        recipientsTruncated: false,
        reviewers: [],
        reviewersTruncated: false,
      };
    }

    const responseTeam = { id: team.publicId, name: team.name };
    if (evaluateTeamAdminReviewer(team.admin)) {
      return {
        scope,
        recipientMode,
        team: responseTeam,
        eligibility: blockedTeamEligibility(scope, 'TEAM_WITHOUT_ACTIVE_ADMIN'),
        recipients: [],
        recipientsTruncated: false,
        reviewers: [],
        reviewersTruncated: false,
      };
    }

    const recipients = await this.resolveRecipients(
      this.prisma,
      scope,
      team.id,
      recipientMode,
      selectedPublicIds,
    );
    const plan = await this.resolveReviewerPlan(
      this.prisma,
      actor,
      scope,
      recipients,
    );
    return this.buildPreviewResponse(
      scope,
      recipientMode,
      responseTeam,
      recipients,
      plan,
    );
  }

  /**
   * Authorized, bounded searchable directory for the Selected Individuals
   * bulk picker. It returns only active ADMIN/MEMBER users inside the caller's
   * authorized scope; creation still revalidates every selected id.
   */
  async getRecipientOptions(
    viewer: OperixViewer,
    query: BulkRecipientOptionsQueryDto,
  ): Promise<BulkRecipientOption[]> {
    this.assertCreationRole(viewer);
    this.assertScope(query.scope, query.teamId);
    const actor = await this.resolveCreationActor(this.prisma, viewer);
    this.assertScopeAuthority(actor.role, query.scope);

    let teamId: string | null = null;
    if (query.scope === TaskBatchScope.TEAM) {
      const team = await this.prisma.team.findFirst({
        where: {
          publicId: query.teamId!,
          ...(actor.role === UserRole.ADMIN ? { adminId: actor.id } : {}),
        },
        select: { id: true },
      });
      if (!team) throwTeamUnavailable(query.scope, query.teamId ?? null);
      teamId = team.id;
    }

    const q = query.q?.trim();
    const conditions: Prisma.UserWhereInput[] = [
      {
        status: UserStatus.ACTIVE,
        role: { in: [UserRole.ADMIN, UserRole.MEMBER] },
      },
    ];
    if (q) {
      conditions.push({
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { designation: { contains: q, mode: 'insensitive' } },
          { employeeId: { contains: q, mode: 'insensitive' } },
        ],
      });
    }
    if (query.scope === TaskBatchScope.TEAM) {
      conditions.push({
        OR: [
          {
            role: UserRole.ADMIN,
            administeredTeams: { some: { id: teamId! } },
          },
          { role: UserRole.MEMBER, teamMembership: { teamId: teamId! } },
        ],
      });
    }

    const users = await this.prisma.user.findMany({
      where: { AND: conditions },
      select: {
        publicId: true,
        name: true,
        role: true,
        designation: true,
        teamMembership: {
          select: { team: { select: { publicId: true, name: true } } },
        },
        administeredTeams: {
          select: { publicId: true, name: true },
          orderBy: { name: 'asc' },
          take: 1,
        },
      },
      orderBy: [{ role: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      take: BULK_RECIPIENT_PREVIEW_LIMIT,
    });

    return users.map((user) => {
      const team =
        user.teamMembership?.team ?? user.administeredTeams[0] ?? null;
      return {
        id: user.publicId,
        name: user.name,
        role: user.role,
        team: team ? { id: team.publicId, name: team.name } : null,
        designation: user.designation ?? null,
      };
    });
  }

  async reconcileDueRecurrences(now: Date): Promise<{
    eligible: number;
    generated: number;
    blocked: number;
  }> {
    const recurrences = await this.prisma.taskBatchRecurrence.findMany({
      where: { isActive: true, nextOccurrenceAt: { lte: now } },
      orderBy: [{ nextOccurrenceAt: 'asc' }, { id: 'asc' }],
      take: BULK_RECURRENCE_BATCH_SIZE,
      select: { id: true },
    });
    let generated = 0;
    let blocked = 0;
    for (const recurrence of recurrences) {
      const result = await this.reconcileRecurrence(recurrence.id, now);
      if (result === 'generated') generated += 1;
      if (result === 'blocked') blocked += 1;
    }
    return { eligible: recurrences.length, generated, blocked };
  }

  async reconcileRecurrence(
    recurrenceId: string,
    now: Date,
  ): Promise<'generated' | 'blocked' | 'noop'> {
    try {
      const result = await runSerializableTransaction(
        this.prisma,
        async (tx) => {
          const recurrence = await tx.taskBatchRecurrence.findUnique({
            where: { id: recurrenceId },
            select: {
              id: true,
              createdById: true,
              scope: true,
              recipientMode: true,
              teamId: true,
              selectedRecipients: { select: { userId: true } },
              categoryId: true,
              title: true,
              description: true,
              remarks: true,
              priority: true,
              frequency: true,
              anchorLocalDay: true,
              anchorLocalWeekday: true,
              anchorLocalTime: true,
              nextOccurrenceAt: true,
              reminderLeadMinutes: true,
              isActive: true,
              lastBlockedOccurrenceKey: true,
              lastBlockedReason: true,
              createdBy: { select: { role: true, status: true } },
            },
          });
          if (!recurrence?.isActive || recurrence.nextOccurrenceAt > now) {
            return { state: 'noop' as const, mails: [] };
          }

          const dueAt = recurrence.nextOccurrenceAt;
          const occurrenceKey = getOccurrenceKey(dueAt, this.businessTimezone);
          const existing = await tx.taskBatch.findUnique({
            where: {
              recurrenceId_occurrenceKey: { recurrenceId, occurrenceKey },
            },
            select: { id: true },
          });
          if (existing) return { state: 'noop' as const, mails: [] };

          if (
            recurrence.createdBy.role !== UserRole.SUPER_ADMIN ||
            recurrence.createdBy.status !== UserStatus.ACTIVE
          ) {
            await this.recordBlocked(
              tx,
              recurrence,
              occurrenceKey,
              TaskRecurrenceBlockedReason.INVALID_SERIES_CONFIGURATION,
              now,
            );
            return { state: 'blocked' as const, mails: [] };
          }

          let recipients: BulkRecipient[];
          let reviewerPlan: BulkReviewerPlan;
          try {
            const resolved = await this.resolveOccurrenceRecipients(
              tx,
              recurrence,
            );
            recipients = resolved.recipients;
            reviewerPlan = resolved.reviewerPlan;
          } catch (error) {
            if (!(error instanceof AppException)) throw error;
            await this.recordBlocked(
              tx,
              recurrence,
              occurrenceKey,
              recurrence.scope === TaskBatchScope.TEAM
                ? TaskRecurrenceBlockedReason.TEAM_NOT_AVAILABLE
                : TaskRecurrenceBlockedReason.INVALID_SERIES_CONFIGURATION,
              now,
            );
            return { state: 'blocked' as const, mails: [] };
          }

          const anchor = {
            anchorLocalDay: recurrence.anchorLocalDay,
            anchorLocalWeekday: recurrence.anchorLocalWeekday,
            anchorLocalTime: recurrence.anchorLocalTime,
          };
          const nextOccurrenceAt = getNextOccurrence(
            dueAt,
            this.businessTimezone,
            recurrence.frequency,
            anchor,
          );
          const materialized = await this.materializeBatch(tx, {
            template: {
              createdById: recurrence.createdById,
              scope: recurrence.scope,
              recipientMode: recurrence.recipientMode,
              teamId: recurrence.teamId,
              categoryId: recurrence.categoryId,
              title: recurrence.title,
              description: recurrence.description,
              remarks: recurrence.remarks,
              priority: recurrence.priority,
              reminderLeadMinutes: recurrence.reminderLeadMinutes,
            },
            dueAt,
            recipients,
            reviewerAssignments: reviewerPlan.assignments,
            recurrenceId,
            occurrenceKey,
            idempotencyKey: null,
          });
          await tx.taskBatchRecurrence.update({
            where: { id: recurrence.id },
            data: {
              nextOccurrenceAt,
              lastBlockedOccurrenceKey: null,
              lastBlockedReason: null,
              lastBlockedNotifiedAt: null,
            },
            select: { id: true },
          });
          return { state: 'generated' as const, mails: materialized.mails };
        },
        { timeoutMs: BULK_TASK_TRANSACTION_TIMEOUT_MS },
      );

      if (result.mails.length > 0) await this.sendAssignmentMails(result.mails);
      return result.state;
    } catch (error) {
      if (isOccurrenceUniqueConflict(error)) return 'noop';
      throw error;
    }
  }

  private async materializeBatch(
    tx: PrismaTransactionClient,
    input: {
      template: BulkTemplate;
      dueAt: Date;
      recipients: BulkRecipient[];
      reviewerAssignments: ReadonlyMap<string, string>;
      recurrenceId: string | null;
      occurrenceKey: string | null;
      idempotencyKey: string | null;
    },
  ): Promise<{ batchPublicId: string; mails: TaskAssignedEmailInput[] }> {
    const batch = await tx.taskBatch.create({
      data: {
        createdById: input.template.createdById,
        recipientCount: input.recipients.length,
        scope: input.template.scope,
        recipientMode: input.template.recipientMode,
        ...(input.idempotencyKey
          ? { idempotencyKey: input.idempotencyKey }
          : {}),
        teamId: input.template.teamId,
        recurrenceId: input.recurrenceId,
        occurrenceKey: input.occurrenceKey,
      },
      select: { id: true, publicId: true },
    });
    const mails: TaskAssignedEmailInput[] = [];

    for (const recipient of input.recipients) {
      const memberTeam = recipient.teamMembership?.team ?? null;
      const reviewerUserId = input.reviewerAssignments.get(recipient.id);
      if (!reviewerUserId) {
        // Defensive: eligibility already asserted that every recipient has an
        // independent reviewer. Reaching this means the plan and the recipient
        // set drifted, so fail the whole batch rather than write an orphan.
        throw new AppException(
          HttpStatus.INTERNAL_SERVER_ERROR,
          APP_ERROR_CODE.INTERNAL_SERVER_ERROR,
          'Bulk reviewer plan is incomplete.',
        );
      }
      const task = await tx.task.create({
        data: {
          referenceCode: generateTaskReferenceCode(),
          title: input.template.title,
          description: input.template.description,
          remarks: input.template.remarks,
          priority: input.template.priority,
          status: TaskStatus.ASSIGNED,
          scope: TaskScope.INDIVIDUAL,
          dueAt: input.dueAt,
          completionMode: TaskCompletionMode.REVIEW_REQUIRED,
          allowSelfClaim: false,
          teamId: memberTeam?.id ?? null,
          categoryId: input.template.categoryId,
          createdById: input.template.createdById,
          batchId: batch.id,
          reviewerUserId,
          ...(input.template.reminderLeadMinutes !== null
            ? {
                reminder: {
                  create: {
                    scheduledAt: new Date(
                      input.dueAt.getTime() -
                        input.template.reminderLeadMinutes * 60_000,
                    ),
                  },
                },
              }
            : {}),
        },
        select: {
          id: true,
          publicId: true,
          referenceCode: true,
          title: true,
          priority: true,
          dueAt: true,
        },
      });
      await tx.taskAssignment.create({
        data: {
          taskId: task.id,
          responsibleUserId: recipient.id,
          assignedById: input.template.createdById,
        },
      });
      await tx.taskStatusHistory.createMany({
        data: [
          {
            taskId: task.id,
            fromStatus: null,
            toStatus: TaskStatus.PENDING,
            changedById: input.template.createdById,
            notes: 'Task created as part of a bulk assignment.',
          },
          {
            taskId: task.id,
            fromStatus: TaskStatus.PENDING,
            toStatus: TaskStatus.ASSIGNED,
            changedById: input.template.createdById,
            notes: 'Task assigned.',
          },
        ],
      });
      await writeActivity(tx, {
        actorId: input.template.createdById,
        action: TASK_ACTIVITY.TASK_CREATED,
        entityType: 'TASK',
        entityId: task.id,
        metadata: { referenceCode: task.referenceCode },
      });
      await writeActivity(tx, {
        actorId: input.template.createdById,
        action: TASK_ACTIVITY.TASK_RESPONSIBILITY_ASSIGNED,
        entityType: 'TASK',
        entityId: task.id,
      });
      await createNotification(tx, {
        receiverId: recipient.id,
        actorId: input.template.createdById,
        type: TASK_NOTIFICATION.TASK_ASSIGNED,
        title: 'New task assigned',
        body: 'A new task has been assigned to you.',
        targetType: 'TASK',
        targetId: task.id,
      });
      mails.push({
        responsibleUserId: recipient.id,
        responsibleName: recipient.name,
        responsibleEmail: recipient.email,
        taskId: task.publicId,
        referenceCode: task.referenceCode,
        title: task.title,
        priority: task.priority,
        dueAt: task.dueAt,
        assignmentNote: null,
      });
    }
    return { batchPublicId: batch.publicId, mails };
  }

  private recipientSelect() {
    return {
      id: true,
      publicId: true,
      name: true,
      email: true,
      role: true,
      designation: true,
      teamMembership: {
        select: {
          team: {
            select: {
              id: true,
              publicId: true,
              name: true,
              admin: { select: { id: true, role: true, status: true } },
            },
          },
        },
      },
      administeredTeams: { select: { id: true } },
    } as const;
  }

  private async resolveRecipients(
    tx: Pick<PrismaTransactionClient, 'user'>,
    scope: TaskBatchScope,
    teamId: string | null,
    recipientMode: TaskBatchRecipientMode = TaskBatchRecipientMode.EVERYONE,
    selectedPublicIds: string[] = [],
  ): Promise<BulkRecipient[]> {
    const select = this.recipientSelect();

    if (recipientMode === TaskBatchRecipientMode.SELECTED_INDIVIDUALS) {
      if (selectedPublicIds.length === 0) return [];
      const users = await tx.user.findMany({
        where: {
          publicId: { in: selectedPublicIds },
          status: UserStatus.ACTIVE,
          role: { in: [UserRole.ADMIN, UserRole.MEMBER] },
        },
        select,
        orderBy: [{ role: 'asc' }, { id: 'asc' }],
      });
      const byPublicId = new Map(users.map((user) => [user.publicId, user]));
      const invalid = selectedPublicIds.filter((publicId) => {
        const user = byPublicId.get(publicId);
        if (!user) return true;
        if (scope === TaskBatchScope.GLOBAL) return false;
        if (!teamId) return true;
        if (user.role === UserRole.MEMBER) {
          return user.teamMembership?.team.id !== teamId;
        }
        return !user.administeredTeams.some((team) => team.id === teamId);
      });
      if (invalid.length > 0) throw this.invalidSelectedRecipients(invalid);
      return users.map((user) => this.toBulkRecipient(user));
    }

    if (!teamId && scope === TaskBatchScope.TEAM) {
      throw new AppException(
        HttpStatus.CONFLICT,
        TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        'The selected Team is unavailable.',
        buildBulkRecipientDiagnostics(
          scope,
          blockedTeamEligibility(scope, 'TEAM_UNAVAILABLE'),
        ),
      );
    }

    if (recipientMode === TaskBatchRecipientMode.TEAM_MEMBERS_ONLY) {
      const users = await tx.user.findMany({
        where: {
          status: UserStatus.ACTIVE,
          role: UserRole.MEMBER,
          ...(scope === TaskBatchScope.TEAM
            ? { teamMembership: { teamId: teamId! } }
            : { teamMembership: { isNot: null } }),
        },
        select,
        orderBy: [{ role: 'asc' }, { id: 'asc' }],
      });
      return users.map((user) => this.toBulkRecipient(user));
    }

    if (recipientMode === TaskBatchRecipientMode.TEAM_ADMINS_ONLY) {
      const users = await tx.user.findMany({
        where: {
          status: UserStatus.ACTIVE,
          role: UserRole.ADMIN,
          administeredTeams:
            scope === TaskBatchScope.TEAM
              ? { some: { id: teamId! } }
              : { some: {} },
        },
        select,
        orderBy: [{ role: 'asc' }, { id: 'asc' }],
      });
      return users.map((user) => this.toBulkRecipient(user));
    }

    if (scope === TaskBatchScope.GLOBAL) {
      const users = await tx.user.findMany({
        where: {
          status: UserStatus.ACTIVE,
          role: { in: [UserRole.ADMIN, UserRole.MEMBER] },
        },
        select,
        orderBy: [{ role: 'asc' }, { id: 'asc' }],
      });
      return users.map((user) => this.toBulkRecipient(user));
    }

    const users = await tx.user.findMany({
      where: {
        status: UserStatus.ACTIVE,
        OR: [
          {
            role: UserRole.ADMIN,
            administeredTeams: { some: { id: teamId! } },
          },
          { role: UserRole.MEMBER, teamMembership: { teamId: teamId! } },
        ],
      },
      select,
      orderBy: [{ role: 'asc' }, { id: 'asc' }],
    });
    return users.map((user) => this.toBulkRecipient(user));
  }

  private toBulkRecipient(user: {
    id: string;
    publicId: string;
    name: string;
    email: string;
    role: UserRole;
    designation: string | null;
    teamMembership: BulkRecipient['teamMembership'];
  }): BulkRecipient {
    return {
      id: user.id,
      publicId: user.publicId,
      name: user.name,
      email: user.email,
      role: user.role,
      designation: user.designation,
      teamMembership: user.teamMembership,
    };
  }

  private async resolveSelectedRecipientsByInternalIds(
    tx: Pick<PrismaTransactionClient, 'user'>,
    scope: TaskBatchScope,
    teamId: string | null,
    userIds: string[],
  ): Promise<BulkRecipient[]> {
    if (userIds.length === 0) return [];
    const users = await tx.user.findMany({
      where: {
        id: { in: userIds },
        status: UserStatus.ACTIVE,
        role: { in: [UserRole.ADMIN, UserRole.MEMBER] },
      },
      select: this.recipientSelect(),
      orderBy: [{ role: 'asc' }, { id: 'asc' }],
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    const invalid = userIds.filter((userId) => {
      const user = byId.get(userId);
      if (!user) return true;
      if (scope === TaskBatchScope.GLOBAL) return false;
      if (!teamId) return true;
      if (user.role === UserRole.MEMBER) {
        return user.teamMembership?.team.id !== teamId;
      }
      return !user.administeredTeams.some((team) => team.id === teamId);
    });
    if (invalid.length > 0) {
      throw new AppException(
        HttpStatus.CONFLICT,
        TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        'One or more selected recurring recipients are no longer eligible.',
      );
    }
    return users.map((user) => this.toBulkRecipient(user));
  }

  private resolveRecipientModeInput(input: {
    recipientMode?: TaskBatchRecipientMode;
    recipientUserIds?: string[];
  }): {
    recipientMode: TaskBatchRecipientMode;
    selectedPublicIds: string[];
  } {
    const recipientMode =
      input.recipientMode ?? TaskBatchRecipientMode.EVERYONE;
    const rawIds = input.recipientUserIds ?? [];

    if (recipientMode !== TaskBatchRecipientMode.SELECTED_INDIVIDUALS) {
      if (rawIds.length > 0) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          APP_ERROR_CODE.VALIDATION_ERROR,
          'Selected recipients are only valid for selected individual targeting.',
        );
      }
      return { recipientMode, selectedPublicIds: [] };
    }

    if (rawIds.length === 0) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        'Select at least one individual recipient.',
      );
    }
    if (rawIds.some((id) => !isPublicId(id))) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        'Selected recipient identifiers must be public UUIDs.',
      );
    }
    return { recipientMode, selectedPublicIds: [...new Set(rawIds)] };
  }

  private invalidSelectedRecipients(invalidPublicIds: string[]): AppException {
    const bounded = invalidPublicIds.slice(
      0,
      BULK_RECIPIENT_INVALID_DETAIL_LIMIT,
    );
    return new AppException(
      HttpStatus.BAD_REQUEST,
      TASK_ERROR_CODE.BULK_SELECTED_RECIPIENTS_INVALID,
      'One or more selected recipients are not eligible for the selected scope.',
      {
        invalidRecipientIds: bounded,
        invalidTruncated: invalidPublicIds.length > bounded.length,
      },
    );
  }

  private buildPreviewResponse(
    scope: TaskBatchScope,
    recipientMode: TaskBatchRecipientMode,
    team: { id: string; name: string } | null,
    recipients: BulkRecipient[],
    plan: BulkReviewerPlan,
  ): BulkRecipientPreviewResponse {
    const previewPeople: BulkRecipientPreviewPerson[] = recipients
      .slice(0, BULK_RECIPIENT_PREVIEW_LIMIT)
      .map((recipient) => ({
        id: recipient.publicId,
        name: recipient.name,
        role: recipient.role,
        team: recipient.teamMembership?.team
          ? {
              id: recipient.teamMembership.team.publicId,
              name: recipient.teamMembership.team.name,
            }
          : null,
        designation: recipient.designation ?? null,
      }));
    return {
      scope,
      recipientMode,
      team,
      eligibility: this.evaluatePlan(scope, recipients, plan),
      recipients: previewPeople,
      recipientsTruncated: recipients.length > previewPeople.length,
      ...this.boundedReviewers(plan),
    };
  }

  private async findIdempotentReplay(
    client: Pick<PrismaTransactionClient, 'taskBatch'>,
    createdById: string,
    idempotencyKey: string,
  ): Promise<BulkTaskResponse | null> {
    const batch = await client.taskBatch.findUnique({
      where: {
        createdById_idempotencyKey: { createdById, idempotencyKey },
      },
      select: {
        publicId: true,
        tasks: {
          select: {
            assignments: {
              where: { unassignedAt: null },
              take: 1,
              select: {
                responsibleUser: { select: { role: true } },
              },
            },
          },
        },
      },
    });
    if (!batch) return null;
    const total = batch.tasks.length;
    const admins = batch.tasks.filter(
      (task) => task.assignments[0]?.responsibleUser.role === UserRole.ADMIN,
    ).length;
    return {
      batchId: batch.publicId,
      recipients: {
        total,
        admins,
        members: total - admins,
      },
      createdTasks: total,
    };
  }

  private assertScope(scope: TaskBatchScope, teamId?: string): void {
    const invalid =
      (scope === TaskBatchScope.TEAM && !teamId) ||
      (scope === TaskBatchScope.GLOBAL && teamId !== undefined);
    if (invalid) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        'Bulk recipient scope and Team selection are invalid.',
      );
    }
  }

  private assertCreationRole(viewer: OperixViewer): void {
    if (
      viewer.role !== UserRole.SUPER_ADMIN &&
      viewer.role !== UserRole.ADMIN
    ) {
      throw this.forbidden();
    }
  }

  private assertScopeAuthority(role: UserRole, scope: TaskBatchScope): void {
    if (role !== UserRole.SUPER_ADMIN && scope === TaskBatchScope.GLOBAL) {
      throw this.forbidden('Only a Super Admin may create a global batch.');
    }
  }

  private forbidden(
    message = 'You do not have access to this action.',
  ): AppException {
    return new AppException(
      HttpStatus.FORBIDDEN,
      APP_ERROR_CODE.FORBIDDEN,
      message,
    );
  }

  /**
   * Re-reads the caller inside the transaction. The request snapshot is never
   * the authority for creation or preview.
   */
  private async resolveCreationActor(
    tx: Pick<PrismaTransactionClient, 'user'>,
    viewer: OperixViewer,
  ): Promise<BulkReviewerPerson> {
    const actor = await tx.user.findFirst({
      where: {
        id: viewer.userId,
        status: UserStatus.ACTIVE,
        role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] },
      },
      select: { id: true, role: true, status: true },
    });
    if (!actor) throw this.forbidden();
    return actor;
  }

  /**
   * Resolves and locks the Team audience.
   *
   * The row lock serializes a concurrent Team administration transfer against
   * this creation: whichever transaction wins, the other observes the committed
   * result (SERIALIZABLE raises P2034 and the shared retry re-reads). An Admin
   * therefore cannot create a batch for a Team they no longer administer, and a
   * foreign or nonexistent Team is masked identically.
   */
  private async resolveAuthorizedTeam(
    tx: PrismaTransactionClient,
    actor: BulkReviewerPerson,
    scope: TaskBatchScope,
    publicId?: string,
  ): Promise<{
    id: string;
    publicId: string;
    admin: { id: string; role: UserRole; status: UserStatus };
  } | null> {
    if (scope === TaskBatchScope.GLOBAL) return null;

    const team = await tx.team.findFirst({
      where: {
        publicId: publicId!,
        ...(actor.role === UserRole.ADMIN ? { adminId: actor.id } : {}),
      },
      select: { id: true },
    });
    if (!team) throwTeamUnavailable(scope, publicId ?? null);

    await tx.$queryRaw`SELECT id FROM "team" WHERE id = ${team.id} FOR UPDATE`;

    const locked = await tx.team.findUnique({
      where: { id: team.id },
      select: {
        id: true,
        publicId: true,
        admin: { select: { id: true, role: true, status: true } },
      },
    });
    if (!locked) throwTeamUnavailable(scope, publicId ?? null);
    if (actor.role === UserRole.ADMIN && locked.admin.id !== actor.id) {
      throwTeamUnavailable(scope, publicId ?? null);
    }

    assertTeamAssignable(scope, locked, publicId ?? null);
    return locked;
  }

  /**
   * Deterministic independent Super Admin: the oldest ACTIVE Super Admin that is
   * not the creator. Only an Admin-created Team batch needs it (the creator is
   * itself a recipient), but resolution is centralised so preview and creation
   * cannot diverge.
   */
  private async resolveIndependentSuperAdmin(
    tx: Pick<PrismaTransactionClient, 'user'>,
    actor: BulkReviewerPerson,
  ): Promise<BulkReviewerPerson | null> {
    if (actor.role !== UserRole.ADMIN) return null;

    return tx.user.findFirst({
      where: {
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
        id: { not: actor.id },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, role: true, status: true },
    });
  }

  private async resolveReviewerPlan(
    tx: Pick<PrismaTransactionClient, 'user'>,
    actor: BulkReviewerPerson,
    scope: TaskBatchScope,
    recipients: BulkRecipient[],
  ): Promise<BulkReviewerPlan> {
    const independentSuperAdmin = await this.resolveIndependentSuperAdmin(
      tx,
      actor,
    );
    return buildBulkReviewerPlan({
      scope,
      recipients,
      creator: actor,
      independentSuperAdmin,
    });
  }

  private evaluatePlan(
    scope: TaskBatchScope,
    recipients: BulkRecipient[],
    plan: BulkReviewerPlan,
  ) {
    return evaluateBulkRecipients(scope, recipients, plan.blockers);
  }

  private boundedReviewers(plan: BulkReviewerPlan) {
    const bounded = plan.reviewers.slice(0, BULK_REVIEWER_LIMIT);
    return {
      reviewers: bounded,
      reviewersTruncated: plan.reviewers.length > bounded.length,
    };
  }

  /**
   * Locks the actor and every selected reviewer, then revalidates that each is
   * still an ACTIVE ADMIN or SUPER_ADMIN at write time. Locks are taken in a
   * stable order so concurrent batches cannot deadlock.
   */
  private async lockAndValidateReviewers(
    tx: PrismaTransactionClient,
    input: {
      actorId: string;
      reviewers: string[];
      scope: TaskBatchScope;
      recipients: BulkRecipient[];
      plan: BulkReviewerPlan;
      teamPublicId: string | null;
    },
  ): Promise<void> {
    const ids = [...new Set([input.actorId, ...input.reviewers])].sort();
    for (const id of ids) {
      await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${id} FOR UPDATE`;
    }

    const users = await tx.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, role: true, status: true },
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    const isEligibleReviewer = (user: {
      role: UserRole;
      status: UserStatus;
    }): boolean =>
      user.status === UserStatus.ACTIVE &&
      (user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN);

    const actor = byId.get(input.actorId);
    if (!actor || !isEligibleReviewer(actor)) {
      throw this.forbidden();
    }

    const invalid = new Set(
      input.reviewers.filter((id) => {
        const reviewer = byId.get(id);
        return !reviewer || !isEligibleReviewer(reviewer);
      }),
    );
    if (invalid.size === 0) return;

    const blockers = input.recipients
      .filter((recipient) => {
        const reviewerId = input.plan.assignments.get(recipient.id);
        return reviewerId !== undefined && invalid.has(reviewerId);
      })
      .map((recipient) => ({
        id: recipient.publicId,
        reason: 'NO_INDEPENDENT_REVIEWER' as const,
        teamId: null,
      }));
    const eligibility = evaluateBulkRecipients(input.scope, input.recipients, [
      ...input.plan.blockers,
      ...blockers,
    ]);

    throw new AppException(
      HttpStatus.CONFLICT,
      TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
      'Every recipient needs an active independent reviewer.',
      buildBulkRecipientDiagnostics(
        input.scope,
        eligibility,
        input.teamPublicId,
      ),
    );
  }

  private async resolveOccurrenceRecipients(
    tx: PrismaTransactionClient,
    recurrence: {
      scope: TaskBatchScope;
      teamId: string | null;
      recipientMode: TaskBatchRecipientMode;
      selectedRecipients: { userId: string }[];
      createdById: string;
      createdBy: { role: UserRole; status: UserStatus };
    },
  ): Promise<{ recipients: BulkRecipient[]; reviewerPlan: BulkReviewerPlan }> {
    const recipients =
      recurrence.recipientMode === TaskBatchRecipientMode.SELECTED_INDIVIDUALS
        ? await this.resolveSelectedRecipientsByInternalIds(
            tx,
            recurrence.scope,
            recurrence.teamId,
            recurrence.selectedRecipients.map((selected) => selected.userId),
          )
        : await this.resolveRecipients(
            tx,
            recurrence.scope,
            recurrence.teamId,
            recurrence.recipientMode,
          );
    const reviewerPlan = buildBulkReviewerPlan({
      scope: recurrence.scope,
      recipients,
      creator: {
        id: recurrence.createdById,
        role: recurrence.createdBy.role,
        status: recurrence.createdBy.status,
      },
      independentSuperAdmin: null,
    });
    assertBulkRecipientsEligible(
      recurrence.scope,
      evaluateBulkRecipients(
        recurrence.scope,
        recipients,
        reviewerPlan.blockers,
      ),
    );
    return { recipients, reviewerPlan };
  }

  private async resolveCategoryId(
    tx: PrismaTransactionClient,
    publicId?: string,
  ): Promise<string | null> {
    if (!publicId) return null;
    const category = await tx.taskCategory.findUnique({
      where: { publicId },
      select: { id: true },
    });
    if (!category) {
      throw new AppException(
        HttpStatus.CONFLICT,
        TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        'Task category does not exist.',
      );
    }
    return category.id;
  }

  private async recordBlocked(
    tx: PrismaTransactionClient,
    recurrence: {
      id: string;
      createdById: string;
      createdBy: { status: UserStatus };
      lastBlockedOccurrenceKey: string | null;
      lastBlockedReason: TaskRecurrenceBlockedReason | null;
    },
    occurrenceKey: string,
    reason: TaskRecurrenceBlockedReason,
    now: Date,
  ): Promise<void> {
    if (
      recurrence.lastBlockedOccurrenceKey === occurrenceKey &&
      recurrence.lastBlockedReason === reason
    ) {
      return;
    }
    await writeActivity(tx, {
      actorId: null,
      action: TASK_ACTIVITY.TASK_RECURRENCE_BLOCKED,
      entityType: 'TASK_BATCH_RECURRENCE',
      entityId: recurrence.id,
      metadata: { reason },
    });
    const receivers =
      recurrence.createdBy.status === UserStatus.ACTIVE
        ? [recurrence.createdById]
        : (
            await tx.user.findMany({
              where: {
                role: UserRole.SUPER_ADMIN,
                status: UserStatus.ACTIVE,
              },
              select: { id: true },
            })
          ).map(({ id }) => id);
    for (const receiverId of [...new Set(receivers)]) {
      await createNotification(tx, {
        receiverId,
        actorId: null,
        type: TASK_NOTIFICATION.TASK_RECURRENCE_BLOCKED,
        title: 'Recurring bulk task generation blocked',
        body: 'A recurring bulk task needs configuration attention.',
        targetType: 'TASK_BATCH_RECURRENCE',
        targetId: recurrence.id,
      });
    }
    await tx.taskBatchRecurrence.update({
      where: { id: recurrence.id },
      data: {
        lastBlockedOccurrenceKey: occurrenceKey,
        lastBlockedReason: reason,
        lastBlockedNotifiedAt: now,
      },
      select: { id: true },
    });
  }

  private toResponse(
    batchId: string,
    recipients: BulkRecipient[],
  ): BulkTaskResponse {
    const admins = recipients.filter(
      (recipient) => recipient.role === UserRole.ADMIN,
    ).length;
    return {
      batchId,
      recipients: {
        total: recipients.length,
        admins,
        members: recipients.length - admins,
      },
      createdTasks: recipients.length,
    };
  }

  private async sendAssignmentMails(
    mails: TaskAssignedEmailInput[],
  ): Promise<void> {
    await Promise.allSettled(
      mails.map((mail) => this.sendAssignmentBestEffort(mail)),
    );
  }

  private async sendAssignmentBestEffort(
    mail: TaskAssignedEmailInput,
  ): Promise<void> {
    try {
      await this.mailService.sendTaskAssignedEmail(mail);
    } catch (error) {
      this.logger.warn('Bulk task assignment email failed.', {
        eventId: mail.taskId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }
}

function isOccurrenceUniqueConflict(error: unknown): boolean {
  return isUniqueConstraintError(error);
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
