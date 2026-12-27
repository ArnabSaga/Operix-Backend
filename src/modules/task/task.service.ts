import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  TaskCompletionMode,
  TaskDistributionStatus,
  TaskPriority,
  TaskReminderStatus,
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
import { MailService } from '../../shared/mail/mail.service.js';
import type { TaskAssignedEmailInput } from '../../shared/mail/mail.interface.js';
import { createNotification } from '../../shared/notification/notification-write.js';
import {
  createPaginationMeta,
  normalizePagination,
} from '../../shared/pagination/pagination.helper.js';
import type { PaginationInput } from '../../shared/pagination/pagination.interface.js';
import {
  createRecurrenceAnchor,
  getNextOccurrence,
  getOccurrenceKey,
} from '../../shared/time/business-time.js';
import type { AssignTaskDto } from './dto/assign-task.dto.js';
import type { CancelTaskDto } from './dto/cancel-task.dto.js';
import type { CompleteTaskDto } from './dto/complete-task.dto.js';
import type { DraftTaskDto } from './dto/draft-task.dto.js';
import {
  TASK_ASSIGNMENT_STRATEGY,
  type CreateTaskDto,
} from './dto/create-task.dto.js';
import type { ListTaskQueryDto } from './dto/list-task-query.dto.js';
import type { UpdateTaskDto } from './dto/update-task.dto.js';
import {
  TASK_ACTIVITY,
  TASK_ERROR_CODE,
  TASK_NOTIFICATION,
} from './task.constant.js';
import type {
  PaginatedTaskResponse,
  PaginatedTaskStatusHistoryResponse,
  SafeTaskCategoryResponse,
  SafeTaskResponse,
} from './task.interface.js';
import { mapTaskResponse } from './task.mapper.js';
import type { TaskRedactionContext } from './task.mapper.js';
import { buildTaskListWhere, getTaskOrderBy } from './task-query.js';
import {
  buildTaskDiscoveryScopeWhere,
  buildTaskReadScopeWhere,
  buildTaskScopeWhere,
  TASK_CLAIM_POOL_WHERE,
} from './policies/task-scope.policy.js';
import type { TaskReadVisibility } from './policies/task-scope.policy.js';
import { resolveAssignableTask } from './policies/task-assignment.policy.js';
import {
  buildClaimantWhere,
  canRoleClaim,
} from './policies/task-claim.policy.js';
import {
  evaluateTaskRelease,
  isCurrentResponsibleActor,
  type TaskReleaseBlockReason,
} from './policies/task-release.policy.js';
import {
  hasTaskMutationAuthority,
  taskMutationAuthoritySelect,
} from './policies/task-mutation-authority.policy.js';
import type { TaskMutationAuthoritySource } from './policies/task-mutation-authority.policy.js';
import { generateTaskReferenceCode } from './task-reference.js';
import { TaskRecurrenceService } from './task-recurrence.service.js';
import { TaskDistributionService } from './task-distribution.service.js';
import { taskSelect } from './task.select.js';
import { PerformanceRecognitionService } from '../notification/performance-recognition.service.js';
import { TeamRiskService } from '../notification/team-risk.service.js';

const DIRECT_COMPLETION_AUTHORITY = {
  RESPONSIBLE: 'RESPONSIBLE',
  SUPER_ADMIN_OVERRIDE: 'SUPER_ADMIN_OVERRIDE',
  TEAM_ADMIN_OVERRIDE: 'TEAM_ADMIN_OVERRIDE',
} as const;

// Task creation and assignment run ~12-15 sequential writes plus public-ID
// lookups inside one serializable transaction. Over a pooled remote database
// this exceeds Prisma's 5s default interactive-transaction timeout (P2028),
// which surfaces as a generic 500. The explicit budget below is an upper
// bound only; it changes no business logic, eligibility, or side effects.
const TASK_ASSIGNMENT_TRANSACTION_TIMEOUT_MS = 15_000;

type DirectCompletionAuthority =
  (typeof DIRECT_COMPLETION_AUTHORITY)[keyof typeof DIRECT_COMPLETION_AUTHORITY];

@Injectable()
export class TaskService {
  private readonly logger = new Logger(TaskService.name);
  private readonly businessTimezone: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    private readonly recurrenceService?: TaskRecurrenceService,
    private readonly distributionService?: TaskDistributionService,
    configService?: ConfigService<ApplicationConfiguration, true>,
    private readonly teamRiskService?: TeamRiskService,
    private readonly recognitionService?: PerformanceRecognitionService,
  ) {
    this.businessTimezone =
      configService?.get('app.businessTimezone', { infer: true }) ??
      'Asia/Dhaka';
  }

  async createTask(
    viewer: OperixViewer,
    dto: CreateTaskDto,
  ): Promise<SafeTaskResponse> {
    this.assertCreationRole(viewer);
    const now = new Date();
    const scope = dto.scope ?? TaskScope.TEAM;
    const completionMode = this.resolveCompletionMode(dto);
    this.validateScopeInput(viewer, dto, scope, completionMode);
    this.validateAssignmentStrategyInput(dto);
    this.validateDistributionInput(dto, scope);
    this.validateRecurrenceInput(dto, completionMode, now);
    this.validateSelfClaimInput(dto, scope);

    const result = await runSerializableTransaction(
      this.prisma,
      async (tx) => {
        const teamId =
          scope === TaskScope.TEAM
            ? await this.resolveCreationTeamId(tx, viewer, dto.teamId!)
            : null;
        const categoryId = await this.resolveCategoryId(tx, dto.categoryId);
        const responsible = dto.responsibleUserId
          ? await this.resolveResponsibleUser(
              tx,
              dto.responsibleUserId,
              completionMode,
              teamId,
            )
          : null;
        const reviewerUserId =
          completionMode === TaskCompletionMode.REVIEW_REQUIRED
            ? await this.resolveTeamReviewerId(tx, teamId)
            : null;

        let recurrenceId: string | null = null;
        let occurrenceKey: string | null = null;
        let recurrenceReminderLeadMinutes: number | null = null;
        if (dto.recurrence && dto.dueAt && responsible) {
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
          recurrenceReminderLeadMinutes =
            dto.recurrence.reminderLeadMinutes === null
              ? null
              : (dto.recurrence.reminderLeadMinutes ?? 1_440);
          const recurrence = await tx.taskRecurrence.create({
            data: {
              frequency: dto.recurrence.frequency,
              scope,
              createdById: viewer.userId,
              defaultResponsibleUserId: responsible.id,
              teamId,
              categoryId,
              title: dto.title,
              description: dto.description ?? null,
              remarks: dto.remarks ?? null,
              priority: dto.priority ?? TaskPriority.MEDIUM,
              anchorDueAt: dto.dueAt,
              anchorLocalDay: anchor.anchorLocalDay,
              anchorLocalWeekday: anchor.anchorLocalWeekday,
              anchorLocalTime: anchor.anchorLocalTime,
              nextOccurrenceAt,
              reminderLeadMinutes: recurrenceReminderLeadMinutes,
              broadcastAll: dto.distribution !== undefined,
              distributionLeadMinutes: dto.distribution?.leadMinutes ?? null,
            },
            select: { id: true },
          });
          recurrenceId = recurrence.id;
          occurrenceKey = getOccurrenceKey(dto.dueAt, this.businessTimezone);
        }

        const initialStatus = responsible
          ? TaskStatus.ASSIGNED
          : TaskStatus.PENDING;
        const allowSelfClaim = this.resolveInitialSelfClaim(
          scope,
          dto,
          responsible !== null,
        );
        const task = await tx.task.create({
          data: {
            referenceCode: generateTaskReferenceCode(now),
            title: dto.title,
            description: dto.description ?? null,
            remarks: dto.remarks ?? null,
            priority: dto.priority ?? TaskPriority.MEDIUM,
            status: initialStatus,
            scope,
            dueAt: dto.dueAt ?? null,
            completionMode,
            allowSelfClaim,
            recurrenceId,
            occurrenceKey,
            teamId,
            categoryId,
            createdById: viewer.userId,
            reviewerUserId,
          },
          select: taskSelect,
        });

        if (responsible) {
          await tx.taskAssignment.create({
            data: {
              taskId: task.id,
              responsibleUserId: responsible.id,
              assignedById: viewer.userId,
              note: null,
            },
          });
          await writeActivity(tx, {
            actorId: viewer.userId,
            action: TASK_ACTIVITY.TASK_RESPONSIBILITY_ASSIGNED,
            entityType: 'TASK',
            entityId: task.id,
          });
        }

        await this.writeCreationHistory(
          tx,
          task.id,
          viewer.userId,
          initialStatus,
        );
        await writeActivity(tx, {
          actorId: viewer.userId,
          action: TASK_ACTIVITY.TASK_CREATED,
          entityType: 'TASK',
          entityId: task.id,
          metadata: { referenceCode: task.referenceCode },
        });

        if (recurrenceId && dto.dueAt) {
          if (recurrenceReminderLeadMinutes !== null) {
            await tx.taskReminder.create({
              data: {
                taskId: task.id,
                scheduledAt: new Date(
                  dto.dueAt.getTime() - recurrenceReminderLeadMinutes * 60_000,
                ),
              },
            });
          }
          await writeActivity(tx, {
            actorId: viewer.userId,
            action: TASK_ACTIVITY.TASK_RECURRENCE_CREATED,
            entityType: 'TASK_RECURRENCE',
            entityId: recurrenceId,
          });
        }

        let distributionId: string | null = null;
        let distributionScheduledAt: Date | null = null;
        if (dto.distribution) {
          const scheduledAt = dto.recurrence
            ? new Date(
                dto.dueAt!.getTime() - dto.distribution.leadMinutes! * 60_000,
              )
            : (dto.distribution.scheduledAt ?? now);
          distributionScheduledAt = scheduledAt;
          const distribution = await tx.taskDistribution.create({
            data: { taskId: task.id, scheduledAt },
            select: { id: true },
          });
          distributionId = distribution.id;
          await writeActivity(tx, {
            actorId: viewer.userId,
            action: TASK_ACTIVITY.TASK_DISTRIBUTION_SCHEDULED,
            entityType: 'TASK',
            entityId: task.id,
          });
        }

        const mail = responsible
          ? await this.createAssignmentSideEffects(
              tx,
              task,
              responsible,
              viewer.userId,
              null,
            )
          : null;

        const selected =
          responsible || distributionId
            ? await tx.task.findFirst({
                where: { id: task.id },
                select: taskSelect,
              })
            : task;
        if (!selected) throw this.taskNotFound();
        return {
          task: mapTaskResponse(selected, now),
          mail,
          immediateDistributionId:
            distributionId && distributionScheduledAt! <= now
              ? distributionId
              : null,
        };
      },
      { timeoutMs: TASK_ASSIGNMENT_TRANSACTION_TIMEOUT_MS },
    );

    await this.sendAssignmentBestEffort(result.mail);
    if (result.immediateDistributionId) {
      await this.distributionService
        ?.processDistribution(result.immediateDistributionId, new Date())
        .catch((error: unknown) => {
          this.logger.warn('Immediate task distribution failed.', {
            eventId: result.task.id,
            errorName: getErrorName(error),
          });
        });
    }
    return result.task;
  }

  async listTasks(
    viewer: OperixViewer,
    query: ListTaskQueryDto,
    visibility: TaskReadVisibility = 'NARROW',
  ): Promise<PaginatedTaskResponse> {
    this.validateListFilters(query);
    const normalized = normalizePagination(query);
    const now = new Date();
    // One predicate object feeds both `findMany` and `count` so the page and
    // `meta.total` can never be computed from different authorization scopes.
    const where = buildTaskListWhere(viewer, query, now, visibility);
    const orderBy = getTaskOrderBy(query.sort);
    const redaction = this.buildRedactionContext(viewer, visibility);
    // An Open Claim list row is visible through the discovery predicate alone.
    // Only TEAM rows are reduction-only there: a GLOBAL row keeps the Stage B1
    // organization read and its own redaction rule.
    const discoveryList =
      visibility === 'ORGANIZATION' && query.claimable === true;
    const [data, total] = await Promise.all([
      this.prisma.task.findMany({
        where,
        select: taskSelect,
        orderBy,
        skip: normalized.skip,
        take: normalized.take,
      }),
      this.prisma.task.count({ where }),
    ]);
    return {
      data: data.map((task) =>
        mapTaskResponse(
          task,
          now,
          discoveryList && task.scope === TaskScope.TEAM
            ? this.buildRedactionContext(viewer, visibility, true)
            : redaction,
        ),
      ),
      meta: createPaginationMeta({ ...normalized, total }),
    };
  }

  async getTasksForExport(
    viewer: OperixViewer,
    query: ListTaskQueryDto,
    now: Date,
    take: number,
  ): Promise<SafeTaskResponse[]> {
    this.validateListFilters(query);
    // Deliberately narrow: exports never inherit organization-wide Global
    // visibility, so they keep the fail-closed default.
    const tasks = await this.prisma.task.findMany({
      where: buildTaskListWhere(viewer, query, now),
      select: taskSelect,
      orderBy: getTaskOrderBy(query.sort),
      take,
    });
    return tasks.map((task) => mapTaskResponse(task, now));
  }

  /**
   * Read a single Task.
   *
   * The primary predicate is the normal read scope. When that fails, an
   * `ORGANIZATION` read falls back to the Open Claim discovery pool: a Member
   * may open a claimable Task that currently belongs to their own Team, which is
   * what makes the Available list actionable. The fallback is bounded by the
   * exact claim preconditions, so a Task stops being readable the moment it is
   * assigned, started or disabled, and the response is reduced to the
   * discovery-only field set. No mutation authority is derived from it.
   */
  async getTask(
    viewer: OperixViewer,
    taskId: string,
    visibility: TaskReadVisibility = 'NARROW',
  ): Promise<SafeTaskResponse> {
    const now = new Date();
    const scopeWhere = buildTaskReadScopeWhere(viewer, visibility);
    const task = await this.prisma.task.findFirst({
      where: {
        AND: [{ publicId: taskId }, scopeWhere],
      },
      select: taskSelect,
    });

    if (task) {
      return mapTaskResponse(
        task,
        now,
        this.buildRedactionContext(viewer, visibility),
      );
    }

    if (visibility !== 'ORGANIZATION') throw this.taskNotFound();

    const discoverable = await this.prisma.task.findFirst({
      where: {
        AND: [
          { publicId: taskId },
          buildTaskDiscoveryScopeWhere(viewer),
          TASK_CLAIM_POOL_WHERE,
        ],
      },
      select: taskSelect,
    });
    if (!discoverable) throw this.taskNotFound();

    return mapTaskResponse(
      discoverable,
      now,
      this.buildRedactionContext(viewer, visibility, true),
    );
  }

  async updateTask(
    viewer: OperixViewer,
    taskId: string,
    dto: UpdateTaskDto,
  ): Promise<SafeTaskResponse> {
    const suppliedFields = Object.keys(dto);
    if (suppliedFields.length === 0) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        'At least one editable Task field is required.',
      );
    }

    const now = new Date();
    const updated = await runSerializableTransaction(
      this.prisma,
      async (tx) => {
        const task = await tx.task.findFirst({
          where: { AND: [{ publicId: taskId }, buildTaskScopeWhere(viewer)] },
          select: {
            ...taskMutationAuthoritySelect,
            id: true,
            status: true,
            startedAt: true,
            dueAt: true,
            recurrenceId: true,
            title: true,
            description: true,
            remarks: true,
            priority: true,
            categoryId: true,
            distribution: {
              select: { status: true, scheduledAt: true },
            },
            reminder: {
              select: { status: true, scheduledAt: true },
            },
            assignments: {
              where: { unassignedAt: null },
              take: 1,
              select: { responsibleUserId: true },
            },
          },
        });

        if (!task) throw this.taskNotFound();
        this.assertCanEditTaskDefinition(viewer, task);

        const categoryId =
          dto.categoryId === undefined
            ? task.categoryId
            : await this.resolveCategoryId(tx, dto.categoryId ?? undefined);
        const nextValues = {
          title: dto.title ?? task.title,
          description:
            dto.description === undefined
              ? task.description
              : normalizeOptionalText(dto.description),
          remarks:
            dto.remarks === undefined
              ? task.remarks
              : normalizeOptionalText(dto.remarks),
          priority: dto.priority ?? task.priority,
          dueAt: dto.dueAt === undefined ? task.dueAt : dto.dueAt,
          categoryId,
        };
        const changedFields = [
          nextValues.title !== task.title ? 'title' : null,
          nextValues.description !== task.description ? 'description' : null,
          nextValues.remarks !== task.remarks ? 'remarks' : null,
          nextValues.priority !== task.priority ? 'priority' : null,
          !sameDate(nextValues.dueAt, task.dueAt) ? 'dueAt' : null,
          nextValues.categoryId !== task.categoryId ? 'categoryId' : null,
        ].filter((field): field is string => field !== null);

        if (changedFields.length === 0) {
          const current = await tx.task.findUnique({
            where: { id: task.id },
            select: taskSelect,
          });
          if (!current) throw this.taskNotFound();
          return current;
        }

        if (changedFields.includes('dueAt')) {
          await this.updatePendingDeadlineSideEffects(
            tx,
            task,
            nextValues.dueAt,
          );
        }

        const result = await tx.task.update({
          where: { id: task.id },
          data: {
            title: nextValues.title,
            description: nextValues.description,
            remarks: nextValues.remarks,
            priority: nextValues.priority,
            dueAt: nextValues.dueAt,
            category:
              nextValues.categoryId === null
                ? { disconnect: true }
                : { connect: { id: nextValues.categoryId } },
          },
          select: taskSelect,
        });

        await writeActivity(tx, {
          actorId: viewer.userId,
          action: TASK_ACTIVITY.TASK_UPDATED,
          entityType: 'TASK',
          entityId: task.id,
          metadata: { changedFields },
        });

        const meaningfulFields = changedFields.filter((field) =>
          ['title', 'description', 'priority', 'dueAt'].includes(field),
        );
        const responsibleId = task.assignments?.[0]?.responsibleUserId;
        if (
          meaningfulFields.length > 0 &&
          responsibleId &&
          responsibleId !== viewer.userId
        ) {
          await createNotification(tx, {
            receiverId: responsibleId,
            actorId: viewer.userId,
            type: TASK_NOTIFICATION.TASK_UPDATED,
            title: 'Task updated',
            body: `Task details changed: ${meaningfulFields.join(', ')}.`,
            targetType: 'TASK',
            targetId: task.id,
            dedupeKey: `task-updated:${task.id}:${result.updatedAt.toISOString()}:${responsibleId}`,
          });
        }

        return result;
      },
    );

    await this.reconcileTeamRiskBestEffort(taskId);
    return mapTaskResponse(updated, now);
  }

  async listTaskCategories(
    viewer: OperixViewer,
  ): Promise<SafeTaskCategoryResponse[]> {
    this.assertCreationRole(viewer);
    const categories = await this.prisma.taskCategory.findMany({
      select: {
        publicId: true,
        name: true,
        description: true,
        isActive: true,
      },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return categories.map((category) => ({
      id: category.publicId,
      name: category.name,
      description: category.description,
      isActive: category.isActive,
    }));
  }

  /**
   * Safe, explicit cancellation. Only unstarted pre-execution work with no
   * submission history can be cancelled; the Task record and its audit history
   * are preserved. Cancelling one occurrence never pauses the recurrence series
   * and cancelling one batch child never touches sibling Tasks.
   */
  async cancelTask(
    viewer: OperixViewer,
    taskId: string,
    dto: CancelTaskDto,
  ): Promise<SafeTaskResponse> {
    const note = normalizeOptionalText(dto.note);
    const cancelledAt = new Date();
    const updatedTask = await runSerializableTransaction(
      this.prisma,
      async (tx) => {
        const task = await tx.task.findFirst({
          where: { AND: [{ publicId: taskId }, buildTaskScopeWhere(viewer)] },
          select: {
            ...taskMutationAuthoritySelect,
            id: true,
            title: true,
            status: true,
            startedAt: true,
            cancelledAt: true,
            assignments: {
              where: { unassignedAt: null },
              take: 2,
              select: { responsibleUserId: true },
            },
            _count: { select: { submissions: true } },
          },
        });
        if (!task) throw this.taskNotFound();
        if (!hasTaskMutationAuthority(viewer, task)) throw this.forbidden();

        const cancellable =
          task.cancelledAt === null &&
          task._count.submissions === 0 &&
          (task.status === TaskStatus.PENDING ||
            (task.status === TaskStatus.ASSIGNED && task.startedAt === null));
        if (!cancellable) {
          throw new AppException(
            HttpStatus.CONFLICT,
            TASK_ERROR_CODE.TASK_NOT_CANCELLABLE,
            'Only unstarted Tasks with no submission history can be cancelled.',
          );
        }

        const transitioned = await tx.task.updateMany({
          where: {
            id: task.id,
            status: { in: [TaskStatus.PENDING, TaskStatus.ASSIGNED] },
            startedAt: null,
            cancelledAt: null,
          },
          data: {
            status: TaskStatus.CANCELLED,
            cancelledAt,
          },
        });
        if (transitioned.count !== 1) {
          throw new AppException(
            HttpStatus.CONFLICT,
            TASK_ERROR_CODE.TASK_NOT_CANCELLABLE,
            'Task state changed while cancelling. Refresh and try again.',
          );
        }

        await tx.taskReminder.updateMany({
          where: {
            taskId: task.id,
            status: TaskReminderStatus.PENDING,
          },
          data: { status: TaskReminderStatus.CANCELLED },
        });
        await tx.taskDistribution.updateMany({
          where: {
            taskId: task.id,
            status: TaskDistributionStatus.PENDING,
          },
          data: { status: TaskDistributionStatus.CANCELLED },
        });
        await tx.taskStatusHistory.create({
          data: {
            taskId: task.id,
            fromStatus: task.status,
            toStatus: TaskStatus.CANCELLED,
            changedById: viewer.userId,
            changedAt: cancelledAt,
            notes: note ? `Task cancelled: ${note}` : 'Task cancelled.',
          },
        });
        await writeActivity(tx, {
          actorId: viewer.userId,
          action: TASK_ACTIVITY.TASK_CANCELLED,
          entityType: 'TASK',
          entityId: task.id,
          ...(note ? { metadata: { note } } : {}),
        });

        const responsibleId = task.assignments[0]?.responsibleUserId;
        if (responsibleId && responsibleId !== viewer.userId) {
          await createNotification(tx, {
            receiverId: responsibleId,
            actorId: viewer.userId,
            type: TASK_NOTIFICATION.TASK_CANCELLED,
            title: 'Task cancelled',
            body: `"${task.title}" was cancelled.`,
            targetType: 'TASK',
            targetId: task.id,
          });
        }

        const updated = await tx.task.findUnique({
          where: { id: task.id },
          select: taskSelect,
        });
        if (!updated) throw this.taskNotFound();
        return updated;
      },
      { timeoutMs: TASK_ASSIGNMENT_TRANSACTION_TIMEOUT_MS },
    );

    await this.reconcileTeamRiskBestEffort(taskId);
    return mapTaskResponse(updatedTask, cancelledAt);
  }

  async moveTaskToDraft(
    viewer: OperixViewer,
    taskId: string,
    dto: DraftTaskDto,
  ): Promise<SafeTaskResponse> {
    const note = normalizeOptionalText(dto.note);
    const updated = await runSerializableTransaction(
      this.prisma,
      async (tx) => {
        const task = await tx.task.findFirst({
          where: { AND: [{ publicId: taskId }, buildTaskScopeWhere(viewer)] },
          select: {
            id: true,
            title: true,
            createdById: true,
            status: true,
            startedAt: true,
            recurrenceId: true,
            batchId: true,
            distribution: { select: { id: true } },
            assignments: {
              where: { unassignedAt: null },
              take: 1,
              select: { responsibleUserId: true },
            },
            _count: {
              select: {
                submissions: true,
                kpiObjectives: true,
              },
            },
          },
        });
        if (!task) throw this.taskNotFound();
        if (
          viewer.role !== UserRole.SUPER_ADMIN ||
          task.createdById !== viewer.userId
        ) {
          throw this.forbidden();
        }
        const eligible =
          (task.status === TaskStatus.PENDING ||
            task.status === TaskStatus.ASSIGNED) &&
          task.startedAt === null &&
          task._count.submissions === 0 &&
          task.recurrenceId === null &&
          task.batchId === null &&
          task._count.kpiObjectives === 0 &&
          task.distribution === null;
        if (!eligible) {
          throw new AppException(
            HttpStatus.CONFLICT,
            TASK_ERROR_CODE.TASK_NOT_DRAFTABLE,
            'Only an unstarted, non-recurring Task with no submissions, KPI links or distribution can be moved to Draft.',
          );
        }
        const now = new Date();
        await tx.taskAssignment.updateMany({
          where: { taskId: task.id, unassignedAt: null },
          data: { unassignedAt: now },
        });
        await tx.taskReminder.updateMany({
          where: { taskId: task.id, status: TaskReminderStatus.PENDING },
          data: { status: TaskReminderStatus.CANCELLED },
        });
        const saved = await tx.task.update({
          where: { id: task.id },
          data: { status: TaskStatus.DRAFT, allowSelfClaim: false },
          select: taskSelect,
        });
        await tx.taskStatusHistory.create({
          data: {
            taskId: task.id,
            fromStatus: task.status,
            toStatus: TaskStatus.DRAFT,
            changedById: viewer.userId,
            notes: note
              ? `Task moved to draft: ${note}`
              : 'Task moved to draft.',
          },
        });
        await writeActivity(tx, {
          actorId: viewer.userId,
          action: TASK_ACTIVITY.TASK_MOVED_TO_DRAFT,
          entityType: 'TASK',
          entityId: task.id,
          ...(note ? { metadata: { note } } : {}),
        });
        const responsibleId = task.assignments[0]?.responsibleUserId;
        if (responsibleId && responsibleId !== viewer.userId) {
          await createNotification(tx, {
            receiverId: responsibleId,
            actorId: viewer.userId,
            type: TASK_NOTIFICATION.TASK_MOVED_TO_DRAFT,
            title: 'Task withdrawn to draft',
            body: `"${task.title}" was withdrawn from your active work.`,
          });
        }
        return saved;
      },
    );
    await this.reconcileTeamRiskBestEffort(taskId);
    return mapTaskResponse(updated, new Date());
  }

  async publishDraftTask(
    viewer: OperixViewer,
    taskId: string,
  ): Promise<SafeTaskResponse> {
    const updated = await runSerializableTransaction(
      this.prisma,
      async (tx) => {
        const task = await tx.task.findFirst({
          where: { AND: [{ publicId: taskId }, buildTaskScopeWhere(viewer)] },
          select: {
            id: true,
            status: true,
            dueAt: true,
            reminder: {
              select: { status: true, scheduledAt: true, sentAt: true },
            },
            assignments: {
              where: { unassignedAt: null },
              take: 1,
              select: { id: true },
            },
          },
        });
        if (!task) throw this.taskNotFound();
        if (viewer.role !== UserRole.SUPER_ADMIN) throw this.forbidden();
        if (task.status !== TaskStatus.DRAFT || task.assignments.length > 0) {
          throw new AppException(
            HttpStatus.CONFLICT,
            TASK_ERROR_CODE.TASK_NOT_PUBLISHABLE,
            'Only an unassigned Draft Task can be published.',
          );
        }
        await this.restorePendingReminder(tx, task);
        const saved = await tx.task.update({
          where: { id: task.id },
          data: { status: TaskStatus.PENDING, allowSelfClaim: false },
          select: taskSelect,
        });
        await tx.taskStatusHistory.create({
          data: {
            taskId: task.id,
            fromStatus: TaskStatus.DRAFT,
            toStatus: TaskStatus.PENDING,
            changedById: viewer.userId,
            notes: 'Draft published.',
          },
        });
        await writeActivity(tx, {
          actorId: viewer.userId,
          action: TASK_ACTIVITY.TASK_PUBLISHED,
          entityType: 'TASK',
          entityId: task.id,
        });
        return saved;
      },
    );
    await this.reconcileTeamRiskBestEffort(taskId);
    return mapTaskResponse(updated, new Date());
  }

  async permanentlyDeleteDraftTask(
    viewer: OperixViewer,
    taskId: string,
  ): Promise<void> {
    await runSerializableTransaction(this.prisma, async (tx) => {
      const task = await tx.task.findFirst({
        where: { AND: [{ publicId: taskId }, buildTaskScopeWhere(viewer)] },
        select: {
          id: true,
          publicId: true,
          referenceCode: true,
          title: true,
          description: true,
          remarks: true,
          priority: true,
          status: true,
          scope: true,
          completionMode: true,
          dueAt: true,
          startedAt: true,
          completedAt: true,
          cancelledAt: true,
          createdAt: true,
          updatedAt: true,
          teamId: true,
          categoryId: true,
          createdById: true,
          reviewerUserId: true,
          recurrenceId: true,
          batchId: true,
          createdBy: { select: { name: true } },
          assignments: {
            orderBy: [{ assignedAt: 'asc' }, { id: 'asc' }],
            select: {
              assignedAt: true,
              unassignedAt: true,
              note: true,
              responsibleUser: { select: { publicId: true, name: true } },
              assignedBy: { select: { publicId: true, name: true } },
            },
          },
          statusHistory: {
            orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
            select: {
              fromStatus: true,
              toStatus: true,
              notes: true,
              changedAt: true,
              changedBy: { select: { publicId: true, name: true } },
            },
          },
          reminder: {
            select: { status: true, scheduledAt: true, sentAt: true },
          },
          distribution: {
            select: { status: true, scheduledAt: true, sentAt: true },
          },
          _count: {
            select: {
              submissions: true,
              attachments: true,
              kpiObjectives: true,
            },
          },
        },
      });

      if (!task) {
        const tombstone = await tx.taskDeletionAudit.findUnique({
          where: { taskPublicId: taskId },
          select: { createdById: true, deletedById: true },
        });
        if (
          tombstone?.createdById === viewer.userId &&
          tombstone.deletedById === viewer.userId
        ) {
          return;
        }
        throw this.taskNotFound();
      }
      if (
        viewer.role !== UserRole.SUPER_ADMIN ||
        task.createdById !== viewer.userId
      ) {
        throw this.forbidden();
      }
      if (task.status !== TaskStatus.DRAFT) {
        throw new AppException(
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_NOT_DELETABLE,
          'Only a Draft Task can be permanently deleted.',
        );
      }
      if (
        task._count.attachments > 0 ||
        task._count.submissions > 0 ||
        task._count.kpiObjectives > 0 ||
        task.recurrenceId !== null ||
        task.batchId !== null ||
        task.distribution !== null ||
        task.reminder?.status === TaskReminderStatus.SENT
      ) {
        const attachmentBlocked =
          task._count.attachments > 0 &&
          task._count.submissions === 0 &&
          task._count.kpiObjectives === 0 &&
          task.recurrenceId === null &&
          task.batchId === null &&
          task.distribution === null &&
          task.reminder?.status !== TaskReminderStatus.SENT;
        throw new AppException(
          HttpStatus.CONFLICT,
          attachmentBlocked
            ? TASK_ERROR_CODE.TASK_DELETION_BLOCKED_BY_ATTACHMENTS
            : TASK_ERROR_CODE.TASK_NOT_DELETABLE,
          attachmentBlocked
            ? 'Remove all Task attachments through the attachment workflow before permanently deleting the Draft.'
            : 'This Draft has protected history or dependencies and cannot be permanently deleted.',
        );
      }
      const activeAssignments = task.assignments.filter(
        (assignment) => assignment.unassignedAt === null,
      );
      if (activeAssignments.length > 0) {
        throw new AppException(
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_NOT_DELETABLE,
          'Withdraw the active assignment before deleting the Draft.',
        );
      }

      const actor = await tx.user.findUnique({
        where: { id: viewer.userId },
        select: { name: true },
      });
      const snapshot = JSON.parse(
        JSON.stringify({
          task: {
            publicId: task.publicId,
            referenceCode: task.referenceCode,
            title: task.title,
            description: task.description,
            remarks: task.remarks,
            priority: task.priority,
            status: task.status,
            scope: task.scope,
            completionMode: task.completionMode,
            dueAt: task.dueAt,
            startedAt: task.startedAt,
            completedAt: task.completedAt,
            cancelledAt: task.cancelledAt,
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
            teamId: task.teamId,
            categoryId: task.categoryId,
            reviewerUserId: task.reviewerUserId,
          },
          assignments: task.assignments,
          statusHistory: task.statusHistory,
          reminder: task.reminder,
          distribution: task.distribution,
        }),
      ) as Prisma.InputJsonValue;
      await tx.taskDeletionAudit.create({
        data: {
          taskPublicId: task.publicId,
          referenceCode: task.referenceCode,
          title: task.title,
          createdById: task.createdById,
          createdByName: task.createdBy?.name ?? null,
          deletedById: viewer.userId,
          deletedByName: actor?.name ?? null,
          snapshot,
        },
      });
      await writeActivity(tx, {
        actorId: viewer.userId,
        action: TASK_ACTIVITY.TASK_DELETED,
        entityType: 'TASK',
        entityId: task.id,
        metadata: { referenceCode: task.referenceCode, title: task.title },
      });
      await tx.notification.updateMany({
        where: {
          OR: [
            { targetType: 'TASK', targetId: task.id },
            { targetType: 'TASK', targetPublicId: task.publicId },
          ],
        },
        data: { targetType: null, targetId: null, targetPublicId: null },
      });
      const deleted = await tx.task.deleteMany({
        where: {
          id: task.id,
          createdById: viewer.userId,
          status: TaskStatus.DRAFT,
        },
      });
      if (deleted.count !== 1) {
        throw new AppException(
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_NOT_DELETABLE,
          'Task state changed while deleting. Refresh and try again.',
        );
      }
    });
    await this.reconcileTeamRiskBestEffort(taskId);
  }

  async getTaskHistory(
    viewer: OperixViewer,
    taskId: string,
    pagination: PaginationInput,
    visibility: TaskReadVisibility = 'NARROW',
  ): Promise<PaginatedTaskStatusHistoryResponse> {
    const scopeWhere = buildTaskReadScopeWhere(viewer, visibility);
    const task = await this.prisma.task.findFirst({
      where: {
        AND: [{ publicId: taskId }, scopeWhere],
      },
      select: { id: true, publicId: true },
    });
    if (!task) throw this.taskNotFound();
    const normalized = normalizePagination(pagination);
    const [data, total] = await Promise.all([
      this.prisma.taskStatusHistory.findMany({
        where: { taskId: task.id },
        select: {
          fromStatus: true,
          toStatus: true,
          changedBy: { select: { publicId: true, name: true } },
          notes: true,
          changedAt: true,
        },
        orderBy: [{ changedAt: 'desc' }, { id: 'desc' }],
        skip: normalized.skip,
        take: normalized.take,
      }),
      this.prisma.taskStatusHistory.count({ where: { taskId: task.id } }),
    ]);
    return {
      data: data.map((entry) => ({
        taskId: task.publicId,
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        changedBy: { id: entry.changedBy.publicId, name: entry.changedBy.name },
        notes: entry.notes,
        changedAt: entry.changedAt,
      })),
      meta: createPaginationMeta({ ...normalized, total }),
    };
  }

  async assignTask(
    viewer: OperixViewer,
    taskId: string,
    dto: AssignTaskDto,
  ): Promise<SafeTaskResponse> {
    let result: { task: SafeTaskResponse; mail: TaskAssignedEmailInput };
    try {
      result = await runSerializableTransaction(
        this.prisma,
        async (tx) => {
          const task = await resolveAssignableTask(tx, viewer, taskId);
          const responsible = await this.resolveResponsibleUser(
            tx,
            dto.responsibleUserId,
            task.completionMode,
            task.teamId,
          );
          const current = await this.findCurrentAssignment(tx, task.id);
          if (current?.responsibleUserId === responsible.id) {
            throw new AppException(
              HttpStatus.CONFLICT,
              TASK_ERROR_CODE.TASK_ALREADY_ASSIGNED,
              'This user is already responsible for the task.',
            );
          }
          if (current) {
            await tx.taskAssignment.update({
              where: { id: current.id },
              data: { unassignedAt: new Date() },
            });
          }
          await tx.taskAssignment.create({
            data: {
              taskId: task.id,
              responsibleUserId: responsible.id,
              assignedById: viewer.userId,
              note: normalizeOptionalText(dto.note),
            },
          });
          if (
            task.status === TaskStatus.DRAFT ||
            task.status === TaskStatus.PENDING
          ) {
            await tx.taskStatusHistory.create({
              data: {
                taskId: task.id,
                fromStatus: task.status,
                toStatus: TaskStatus.ASSIGNED,
                changedById: viewer.userId,
                notes: 'Task assigned.',
              },
            });
          }
          await writeActivity(tx, {
            actorId: viewer.userId,
            action: current
              ? TASK_ACTIVITY.TASK_RESPONSIBILITY_CHANGED
              : TASK_ACTIVITY.TASK_RESPONSIBILITY_ASSIGNED,
            entityType: 'TASK',
            entityId: task.id,
          });
          await this.restorePendingReminder(tx, task);
          const mail = await this.createAssignmentSideEffects(
            tx,
            task,
            responsible,
            viewer.userId,
            normalizeOptionalText(dto.note),
          );
          const updated = await tx.task.update({
            where: { id: task.id },
            data: { status: TaskStatus.ASSIGNED, allowSelfClaim: false },
            select: taskSelect,
          });
          return { task: mapTaskResponse(updated, new Date()), mail };
        },
        { timeoutMs: TASK_ASSIGNMENT_TRANSACTION_TIMEOUT_MS },
      );
    } catch (error) {
      throw mapAssignmentConflict(error);
    }
    await this.sendAssignmentBestEffort(result.mail);
    await this.reconcileTeamRiskBestEffort(taskId);
    return result.task;
  }

  async updateSelfClaim(
    viewer: OperixViewer,
    taskId: string,
    enabled: boolean,
  ): Promise<SafeTaskResponse> {
    return runSerializableTransaction(this.prisma, async (tx) => {
      const task = await tx.task.findFirst({
        where: { AND: [{ publicId: taskId }, buildTaskScopeWhere(viewer)] },
        select: {
          ...taskMutationAuthoritySelect,
          id: true,
          status: true,
          scope: true,
          recurrenceId: true,
          allowSelfClaim: true,
        },
      });
      if (!task) throw this.taskNotFound();
      if (!hasTaskMutationAuthority(viewer, task)) {
        throw this.forbidden();
      }
      if (task.recurrenceId) {
        throw new AppException(
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_SELF_CLAIM_NOT_ALLOWED_FOR_RECURRING_TASK,
          'Self claim is not available for recurring tasks.',
        );
      }
      if (task.status !== TaskStatus.PENDING) {
        throw new AppException(
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_INVALID_STATUS_TRANSITION,
          'Self claim settings can only be changed for a pending task.',
        );
      }
      if (await this.findCurrentAssignment(tx, task.id)) {
        throw new AppException(
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_CLAIM_CONFLICT,
          'The task is no longer available for self claim.',
        );
      }
      if (this.isCanonicalGlobalOpenSelfClaimTask(task) && !enabled) {
        throw new AppException(
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_INVALID_STATUS_TRANSITION,
          'Global unassigned one time tasks must remain open for self claim.',
        );
      }

      if (task.allowSelfClaim === enabled) {
        const unchanged = await tx.task.findUnique({
          where: { id: task.id },
          select: taskSelect,
        });
        if (!unchanged) throw this.taskNotFound();
        return mapTaskResponse(unchanged, new Date());
      }

      const updated = await tx.task.update({
        where: { id: task.id },
        data: { allowSelfClaim: enabled },
        select: taskSelect,
      });
      await writeActivity(tx, {
        actorId: viewer.userId,
        action: enabled
          ? TASK_ACTIVITY.TASK_SELF_CLAIM_ENABLED
          : TASK_ACTIVITY.TASK_SELF_CLAIM_DISABLED,
        entityType: 'TASK',
        entityId: task.id,
      });
      return mapTaskResponse(updated, new Date());
    });
  }

  async claimTask(
    viewer: OperixViewer,
    taskId: string,
  ): Promise<SafeTaskResponse> {
    if (
      viewer.status !== UserStatus.ACTIVE ||
      (viewer.role !== UserRole.MEMBER && viewer.role !== UserRole.ADMIN)
    ) {
      throw this.forbidden();
    }

    let result: { task: SafeTaskResponse; mail: TaskAssignedEmailInput };
    try {
      result = await runSerializableTransaction(
        this.prisma,
        async (tx) => {
          const claimedAt = new Date();
          // ADMIN is resolved visibility-first so an inaccessible private Task
          // and a nonexistent Task are indistinguishable: both never load a row
          // and both surface the same 404. MEMBER keeps its Stage A query and
          // its existing 403 contract.
          const task =
            viewer.role === UserRole.ADMIN
              ? await tx.task.findFirst({
                  where: {
                    AND: [
                      { publicId: taskId },
                      buildTaskReadScopeWhere(viewer, 'ORGANIZATION'),
                    ],
                  },
                  select: {
                    id: true,
                    publicId: true,
                    referenceCode: true,
                    title: true,
                    priority: true,
                    dueAt: true,
                    status: true,
                    scope: true,
                    allowSelfClaim: true,
                    recurrenceId: true,
                    teamId: true,
                    createdById: true,
                  },
                })
              : await tx.task.findFirst({
                  where: { publicId: taskId },
                  select: {
                    id: true,
                    publicId: true,
                    referenceCode: true,
                    title: true,
                    priority: true,
                    dueAt: true,
                    status: true,
                    scope: true,
                    allowSelfClaim: true,
                    recurrenceId: true,
                    teamId: true,
                    createdById: true,
                  },
                });
          if (!task) throw this.taskNotFound();
          if (!canRoleClaim(viewer.role, task.scope)) throw this.forbidden();
          if (task.recurrenceId) {
            throw new AppException(
              HttpStatus.CONFLICT,
              TASK_ERROR_CODE.TASK_SELF_CLAIM_NOT_ALLOWED_FOR_RECURRING_TASK,
              'Self claim is not available for recurring tasks.',
            );
          }
          if (task.status !== TaskStatus.PENDING) {
            throw new AppException(
              HttpStatus.CONFLICT,
              TASK_ERROR_CODE.TASK_INVALID_STATUS_TRANSITION,
              'Only a pending task may be claimed.',
            );
          }
          if (!task.allowSelfClaim) {
            throw new AppException(
              HttpStatus.CONFLICT,
              TASK_ERROR_CODE.TASK_SELF_CLAIM_DISABLED,
              'Self claim is not enabled for this task.',
            );
          }
          if (await this.findCurrentAssignment(tx, task.id)) {
            throw this.claimConflict();
          }

          const claimant = await tx.user.findFirst({
            where: buildClaimantWhere(viewer, task),
            select: { id: true, name: true, email: true },
          });
          if (!claimant) throw this.forbidden();

          await tx.taskAssignment.create({
            data: {
              taskId: task.id,
              responsibleUserId: claimant.id,
              assignedById: claimant.id,
              assignedAt: claimedAt,
              note: null,
            },
          });
          const transitioned = await tx.task.updateMany({
            where: { id: task.id, status: TaskStatus.PENDING },
            data: { status: TaskStatus.ASSIGNED },
          });
          if (transitioned.count !== 1) throw this.claimConflict();

          await tx.taskStatusHistory.create({
            data: {
              taskId: task.id,
              fromStatus: TaskStatus.PENDING,
              toStatus: TaskStatus.ASSIGNED,
              changedById: claimant.id,
              changedAt: claimedAt,
              notes: 'Task claimed.',
            },
          });
          await writeActivity(tx, {
            actorId: claimant.id,
            action: TASK_ACTIVITY.TASK_CLAIMED,
            entityType: 'TASK',
            entityId: task.id,
          });

          const mail = await this.createAssignmentSideEffects(
            tx,
            task,
            claimant,
            claimant.id,
            null,
          );
          if (task.createdById !== claimant.id) {
            await createNotification(tx, {
              receiverId: task.createdById,
              actorId: claimant.id,
              type: TASK_NOTIFICATION.TASK_CLAIMED,
              title: 'Task claimed',
              body: `"${task.title}" was claimed.`,
              targetType: 'TASK',
              targetId: task.id,
            });
          }

          const updated = await tx.task.findUnique({
            where: { id: task.id },
            select: taskSelect,
          });
          if (!updated) throw this.taskNotFound();
          return { task: mapTaskResponse(updated, claimedAt), mail };
        },
        { timeoutMs: TASK_ASSIGNMENT_TRANSACTION_TIMEOUT_MS },
      );
    } catch (error) {
      throw mapClaimConflict(error);
    }

    await this.sendAssignmentBestEffort(result.mail);
    await this.reconcileTeamRiskBestEffort(taskId);
    return result.task;
  }

  /**
   * Voluntary release of self-claimed work.
   *
   * Only the current responsible user may release, and only work they personally
   * claimed (`allowSelfClaim` is the provenance invariant — every administrative
   * assignment writer clears it). The whole operation runs in one serializable
   * transaction: an out-of-scope Task is a masked not-found, a readable Task held
   * by someone else is `TASK_NOT_RESPONSIBLE`, and any state that is not unstarted
   * self-claimed GLOBAL/TEAM work is `TASK_RELEASE_NOT_ALLOWED`.
   *
   * The response is built from inside the transaction because a narrow-scoped
   * Member loses read access to TEAM work the moment their assignment closes.
   */
  async releaseTask(
    viewer: OperixViewer,
    taskId: string,
  ): Promise<SafeTaskResponse> {
    const released = await runSerializableTransaction(
      this.prisma,
      async (tx) => {
        const releasedAt = new Date();

        // The request snapshot is never authority: re-read the actor.
        const actor = await tx.user.findFirst({
          where: { id: viewer.userId, status: UserStatus.ACTIVE },
          select: { id: true, role: true },
        });
        if (!actor) throw this.forbidden();

        // Resolve through the same organization read scope the detail endpoint
        // uses, so a Task the viewer may read but does not hold is a responsibility
        // error, while a foreign TEAM Task stays an indistinguishable 404.
        const task = await tx.task.findFirst({
          where: {
            AND: [
              { publicId: taskId },
              buildTaskReadScopeWhere(viewer, 'ORGANIZATION'),
            ],
          },
          select: {
            id: true,
            title: true,
            status: true,
            scope: true,
            startedAt: true,
            recurrenceId: true,
            allowSelfClaim: true,
            createdById: true,
          },
        });
        if (!task) throw this.taskNotFound();

        // Exactly one active assignment must exist and it must be the actor's.
        const activeAssignments = await tx.taskAssignment.findMany({
          where: { taskId: task.id, unassignedAt: null },
          select: { id: true, responsibleUserId: true, unassignedAt: true },
          take: 2,
        });
        const current = activeAssignments[0];
        if (
          activeAssignments.length !== 1 ||
          !current ||
          !isCurrentResponsibleActor(actor.id, current)
        ) {
          throw this.notResponsible();
        }

        const eligibility = evaluateTaskRelease(task);
        if (!eligibility.allowed) {
          throw this.releaseNotAllowed(eligibility.reason);
        }

        // Conditional close of the active assignment: the partial unique index
        // plus this guard make a second release of the same row a conflict, never
        // a duplicate event.
        const closed = await tx.taskAssignment.updateMany({
          where: { id: current.id, unassignedAt: null },
          data: { unassignedAt: releasedAt },
        });
        if (closed.count !== 1) throw this.releaseConflict();

        // Conditional status transition keeps the accepted state machine linear.
        const transitioned = await tx.task.updateMany({
          where: { id: task.id, status: TaskStatus.ASSIGNED },
          data: { status: TaskStatus.PENDING },
        });
        if (transitioned.count !== 1) throw this.releaseConflict();

        // Fixed, system-generated history. No user-provided text can ever reach
        // organization-visible history through this path.
        await tx.taskStatusHistory.create({
          data: {
            taskId: task.id,
            fromStatus: TaskStatus.ASSIGNED,
            toStatus: TaskStatus.PENDING,
            changedById: actor.id,
            changedAt: releasedAt,
            notes: 'Task released.',
          },
        });

        // The releaser's identity already lives on ActivityLog.actor, so no
        // internal identifier is serialized into metadata.
        await writeActivity(tx, {
          actorId: actor.id,
          action: TASK_ACTIVITY.TASK_RELEASED,
          entityType: 'TASK',
          entityId: task.id,
        });

        // Notify the owner, never the releaser. No release email is required.
        if (task.createdById !== actor.id) {
          await createNotification(tx, {
            receiverId: task.createdById,
            actorId: actor.id,
            type: TASK_NOTIFICATION.TASK_RELEASED,
            title: 'Task released',
            body: `"${task.title}" was released and is available again.`,
            targetType: 'TASK',
            targetId: task.id,
          });
        }

        const updated = await tx.task.findUnique({
          where: { id: task.id },
          select: taskSelect,
        });
        if (!updated) throw this.taskNotFound();
        return mapTaskResponse(updated, releasedAt);
      },
    );
    await this.reconcileTeamRiskBestEffort(taskId);
    return released;
  }

  async startTask(
    viewer: OperixViewer,
    taskId: string,
  ): Promise<SafeTaskResponse> {
    return runSerializableTransaction(this.prisma, async (tx) => {
      const task = await tx.task.findFirst({
        where: { publicId: taskId },
        select: { id: true, status: true },
      });
      if (!task) throw this.taskNotFound();
      const assignment = await this.findCurrentAssignment(tx, task.id);
      if (assignment?.responsibleUserId !== viewer.userId) {
        throw this.notResponsible();
      }
      if (task.status !== TaskStatus.ASSIGNED) {
        throw this.transitionConflict(
          'Task is not startable in its current status.',
        );
      }
      const updated = await tx.task.update({
        where: { id: task.id },
        data: { status: TaskStatus.IN_PROGRESS, startedAt: new Date() },
        select: taskSelect,
      });
      await tx.taskStatusHistory.create({
        data: {
          taskId: task.id,
          fromStatus: TaskStatus.ASSIGNED,
          toStatus: TaskStatus.IN_PROGRESS,
          changedById: viewer.userId,
          notes: 'Task started.',
        },
      });
      await writeActivity(tx, {
        actorId: viewer.userId,
        action: TASK_ACTIVITY.TASK_STARTED,
        entityType: 'TASK',
        entityId: task.id,
      });
      return mapTaskResponse(updated, new Date());
    });
  }

  async completeTask(
    viewer: OperixViewer,
    taskId: string,
    dto: CompleteTaskDto,
  ): Promise<SafeTaskResponse> {
    const result = await runSerializableTransaction(this.prisma, async (tx) => {
      const task = await tx.task.findFirst({
        where: { publicId: taskId },
        select: {
          id: true,
          status: true,
          scope: true,
          completionMode: true,
          recurrenceId: true,
          team: { select: { adminId: true } },
        },
      });
      if (!task) throw this.taskNotFound();
      const assignment = await this.findCurrentAssignment(tx, task.id);
      if (!assignment) {
        throw this.notResponsible();
      }
      const authority = this.assertCanDirectCompleteTask(
        viewer,
        task,
        assignment,
      );
      if (task.status === TaskStatus.COMPLETED) {
        throw new AppException(
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_ALREADY_COMPLETED,
          'Task is already completed.',
        );
      }
      if (task.completionMode !== TaskCompletionMode.DIRECT) {
        throw new AppException(
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_DIRECT_COMPLETION_NOT_ALLOWED,
          'This task requires the submission and review workflow.',
        );
      }
      if (task.status !== TaskStatus.IN_PROGRESS) {
        throw new AppException(
          HttpStatus.CONFLICT,
          TASK_ERROR_CODE.TASK_INVALID_STATUS_TRANSITION,
          'Task is not completable in its current status.',
        );
      }
      const completedAt = new Date();
      const updated = await tx.task.update({
        where: { id: task.id },
        data: {
          status: TaskStatus.COMPLETED,
          completedAt,
          completionNote: normalizeOptionalText(dto.completionNote),
        },
        select: taskSelect,
      });
      await tx.taskReminder.updateMany({
        where: { taskId: task.id, status: TaskReminderStatus.PENDING },
        data: { status: TaskReminderStatus.CANCELLED },
      });
      await tx.taskStatusHistory.create({
        data: {
          taskId: task.id,
          fromStatus: TaskStatus.IN_PROGRESS,
          toStatus: TaskStatus.COMPLETED,
          changedById: viewer.userId,
          notes:
            authority === DIRECT_COMPLETION_AUTHORITY.RESPONSIBLE
              ? 'Task completed directly.'
              : 'Task completed directly by administrative override.',
        },
      });
      await writeActivity(tx, {
        actorId: viewer.userId,
        action: TASK_ACTIVITY.TASK_COMPLETED_DIRECT,
        entityType: 'TASK',
        entityId: task.id,
      });
      return {
        task: mapTaskResponse(updated, completedAt),
        recurrenceId: task.recurrenceId,
      };
    });
    if (result.recurrenceId) {
      await this.recurrenceService
        ?.reconcileRecurrence(result.recurrenceId, new Date())
        .catch((error: unknown) => {
          this.logger.warn('Task recurrence reconciliation failed.', {
            eventId: taskId,
            errorName: getErrorName(error),
          });
        });
    }
    if (this.recognitionService) {
      await this.recognitionService
        .recordTaskCompletion({
          taskId,
          actorId: viewer.userId,
          source: 'DIRECT',
        })
        .catch((error: unknown) => {
          this.logger.warn('Task completion recognition failed.', {
            eventId: taskId,
            errorName: getErrorName(error),
          });
        });
    }
    await this.reconcileTeamRiskBestEffort(taskId);
    return result.task;
  }

  private async reconcileTeamRiskBestEffort(eventId: string) {
    if (!this.teamRiskService) return;
    try {
      await this.teamRiskService.reconcile();
    } catch (error: unknown) {
      this.logger.warn('Team risk reconciliation failed.', {
        eventId,
        errorName: getErrorName(error),
      });
    }
  }

  private buildRedactionContext(
    viewer: OperixViewer,
    visibility: TaskReadVisibility,
    discoveryOnly = false,
  ): TaskRedactionContext {
    return {
      visibility,
      viewerUserId: viewer.userId,
      viewerRole: viewer.role,
      ...(discoveryOnly ? { discoveryOnly: true } : {}),
    };
  }

  private resolveCompletionMode(dto: CreateTaskDto): TaskCompletionMode {
    if (dto.scope === TaskScope.GLOBAL) {
      if (dto.completionMode === TaskCompletionMode.REVIEW_REQUIRED) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          TASK_ERROR_CODE.INVALID_TASK_SCOPE,
          'Global tasks must use direct completion.',
        );
      }
      return TaskCompletionMode.DIRECT;
    }
    if (dto.recurrence) {
      if (dto.completionMode === TaskCompletionMode.REVIEW_REQUIRED) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          TASK_ERROR_CODE.INVALID_TASK_RECURRENCE,
          'Recurring tasks must use direct completion.',
        );
      }
      return TaskCompletionMode.DIRECT;
    }
    return dto.completionMode ?? TaskCompletionMode.REVIEW_REQUIRED;
  }

  private validateScopeInput(
    viewer: OperixViewer,
    dto: CreateTaskDto,
    scope: TaskScope,
    completionMode: TaskCompletionMode,
  ): void {
    const invalidTeam = scope === TaskScope.TEAM && !dto.teamId;
    const invalidGlobal = scope === TaskScope.GLOBAL && dto.teamId != null;
    const invalidIndividual = scope === TaskScope.INDIVIDUAL;
    const unauthorizedGlobal =
      scope === TaskScope.GLOBAL && viewer.role !== UserRole.SUPER_ADMIN;
    if (
      invalidTeam ||
      invalidGlobal ||
      invalidIndividual ||
      unauthorizedGlobal ||
      (scope === TaskScope.GLOBAL &&
        completionMode !== TaskCompletionMode.DIRECT)
    ) {
      throw new AppException(
        unauthorizedGlobal ? HttpStatus.FORBIDDEN : HttpStatus.BAD_REQUEST,
        unauthorizedGlobal
          ? APP_ERROR_CODE.FORBIDDEN
          : TASK_ERROR_CODE.INVALID_TASK_SCOPE,
        unauthorizedGlobal
          ? 'Only a Super Admin may create a global task.'
          : 'Task scope and Team selection are invalid.',
      );
    }
  }

  private validateDistributionInput(
    dto: CreateTaskDto,
    scope: TaskScope,
  ): void {
    if (!dto.distribution) return;
    const invalidScope = scope !== TaskScope.GLOBAL;
    const recurring = dto.recurrence !== undefined;
    const invalidRecurring =
      recurring &&
      (dto.distribution.leadMinutes === undefined ||
        dto.distribution.scheduledAt !== undefined);
    const invalidOneTime =
      !recurring && dto.distribution.leadMinutes !== undefined;
    if (invalidScope || invalidRecurring || invalidOneTime) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        TASK_ERROR_CODE.INVALID_TASK_DISTRIBUTION,
        'Task distribution timing is invalid.',
      );
    }
  }

  private validateListFilters(query: ListTaskQueryDto): void {
    if (query.scope === TaskScope.GLOBAL && query.teamId) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        'A global Task filter cannot include a Team.',
      );
    }
  }

  private validateRecurrenceInput(
    dto: CreateTaskDto,
    completionMode: TaskCompletionMode,
    now: Date,
  ): void {
    if (!dto.recurrence) return;
    if (
      !dto.dueAt ||
      dto.dueAt <= now ||
      !dto.responsibleUserId ||
      completionMode !== TaskCompletionMode.DIRECT
    ) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        TASK_ERROR_CODE.INVALID_TASK_RECURRENCE,
        'Recurrence requires a future due date, a responsible user, and direct completion.',
      );
    }
  }

  private validateSelfClaimInput(dto: CreateTaskDto, scope: TaskScope): void {
    if (scope === TaskScope.GLOBAL) return;
    if (
      dto.allowSelfClaim === true &&
      (dto.responsibleUserId !== undefined || dto.recurrence !== undefined)
    ) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        'Self claim requires a non recurring task without a responsible user.',
      );
    }
  }

  private validateAssignmentStrategyInput(dto: CreateTaskDto): void {
    const strategy = dto.assignmentStrategy;
    if (!strategy) return;

    const contradiction =
      strategy === TASK_ASSIGNMENT_STRATEGY.DIRECT_ASSIGN
        ? dto.responsibleUserId === undefined || dto.allowSelfClaim === true
        : dto.responsibleUserId !== undefined ||
          dto.recurrence !== undefined ||
          dto.allowSelfClaim === false;

    if (contradiction) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        TASK_ERROR_CODE.INVALID_TASK_ASSIGNMENT_STRATEGY,
        strategy === TASK_ASSIGNMENT_STRATEGY.DIRECT_ASSIGN
          ? 'Direct assignment requires a responsible user and cannot allow self claim.'
          : 'Open claim requires no responsible user, no recurrence, and must allow self claim.',
      );
    }
  }

  private resolveInitialSelfClaim(
    scope: TaskScope,
    dto: CreateTaskDto,
    hasResponsible: boolean,
  ): boolean {
    if (dto.assignmentStrategy === TASK_ASSIGNMENT_STRATEGY.OPEN_CLAIM) {
      return true;
    }
    if (dto.assignmentStrategy === TASK_ASSIGNMENT_STRATEGY.DIRECT_ASSIGN) {
      return false;
    }
    if (scope === TaskScope.GLOBAL) {
      return !dto.recurrence && !hasResponsible;
    }
    if (hasResponsible || dto.recurrence) {
      return false;
    }
    return dto.allowSelfClaim ?? false;
  }

  private isCanonicalGlobalOpenSelfClaimTask(task: {
    scope: TaskScope;
    status: TaskStatus;
    recurrenceId: string | null;
  }): boolean {
    return (
      task.scope === TaskScope.GLOBAL &&
      task.status === TaskStatus.PENDING &&
      task.recurrenceId === null
    );
  }

  private async resolveCreationTeamId(
    tx: PrismaTransactionClient,
    viewer: OperixViewer,
    teamPublicId: string,
  ): Promise<string> {
    const team = await tx.team.findFirst({
      where: {
        publicId: teamPublicId,
        ...(viewer.role === UserRole.ADMIN ? { adminId: viewer.userId } : {}),
      },
      select: { id: true },
    });
    if (!team) throw this.taskNotFound();
    return team.id;
  }

  private async resolveCategoryId(
    tx: PrismaTransactionClient,
    categoryId?: string,
  ): Promise<string | null> {
    if (!categoryId) return null;
    const category = await tx.taskCategory.findUnique({
      where: { publicId: categoryId },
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

  /**
   * Task definition mutation authority.
   *
   * A Team bound Task belongs to the Admin who currently administers its Team,
   * so a former Team Admin loses the right immediately and a newly appointed
   * Team Admin gains it. Historical `createdById` never grants it. A Teamless
   * Task keeps the creator rule. The caller resolves the row through the viewer
   * read scope first, so an out-of-scope Task is a masked not-found.
   */
  private assertCanEditTaskDefinition(
    viewer: OperixViewer,
    task: TaskMutationAuthoritySource & {
      status: TaskStatus;
      startedAt: Date | null;
      distribution: { status: TaskDistributionStatus } | null;
    },
  ): void {
    if (!hasTaskMutationAuthority(viewer, task)) throw this.forbidden();

    const superAdminDraft =
      viewer.role === UserRole.SUPER_ADMIN && task.status === TaskStatus.DRAFT;
    const creatorInProgress =
      viewer.role === UserRole.SUPER_ADMIN &&
      task.createdById === viewer.userId &&
      task.status === TaskStatus.IN_PROGRESS;
    const lifecycleEditable =
      superAdminDraft ||
      creatorInProgress ||
      task.status === TaskStatus.PENDING ||
      (task.status === TaskStatus.ASSIGNED && task.startedAt === null);
    if (
      !lifecycleEditable ||
      task.distribution?.status === TaskDistributionStatus.SENT
    ) {
      throw new AppException(
        HttpStatus.CONFLICT,
        TASK_ERROR_CODE.TASK_DEFINITION_NOT_EDITABLE,
        'Task definition can no longer be changed.',
      );
    }
  }

  private async updatePendingDeadlineSideEffects(
    tx: PrismaTransactionClient,
    task: {
      id: string;
      dueAt: Date | null;
      recurrenceId: string | null;
      reminder: { status: TaskReminderStatus; scheduledAt: Date } | null;
      distribution: {
        status: TaskDistributionStatus;
        scheduledAt: Date;
      } | null;
    },
    dueAt: Date | null,
  ): Promise<void> {
    if (
      task.reminder?.status === TaskReminderStatus.PENDING ||
      task.reminder?.status === TaskReminderStatus.CANCELLED
    ) {
      if (!dueAt) {
        await tx.taskReminder.update({
          where: { taskId: task.id },
          data: { status: TaskReminderStatus.CANCELLED },
        });
      } else if (task.dueAt) {
        const leadMs =
          task.dueAt.getTime() - task.reminder.scheduledAt.getTime();
        await tx.taskReminder.update({
          where: { taskId: task.id },
          data: {
            scheduledAt: new Date(dueAt.getTime() - leadMs),
            ...(task.reminder.status === TaskReminderStatus.CANCELLED
              ? { status: TaskReminderStatus.CANCELLED, sentAt: null }
              : {}),
          },
        });
      }
    }

    if (
      task.recurrenceId &&
      task.distribution?.status === TaskDistributionStatus.PENDING &&
      dueAt &&
      task.dueAt
    ) {
      const leadMs =
        task.dueAt.getTime() - task.distribution.scheduledAt.getTime();
      await tx.taskDistribution.update({
        where: { taskId: task.id },
        data: { scheduledAt: new Date(dueAt.getTime() - leadMs) },
      });
    }
  }

  private async restorePendingReminder(
    tx: PrismaTransactionClient,
    task: {
      id: string;
      dueAt: Date | null;
      reminder: {
        status: TaskReminderStatus;
        scheduledAt: Date;
        sentAt: Date | null;
      } | null;
    },
  ): Promise<void> {
    if (
      task.reminder?.status === TaskReminderStatus.CANCELLED &&
      task.reminder.sentAt === null &&
      task.dueAt !== null &&
      task.dueAt.getTime() > Date.now()
    ) {
      await tx.taskReminder.update({
        where: { taskId: task.id },
        data: { status: TaskReminderStatus.PENDING },
      });
    }
  }

  private async resolveTeamReviewerId(
    tx: PrismaTransactionClient,
    teamId: string | null,
  ): Promise<string> {
    if (!teamId) {
      throw new AppException(
        HttpStatus.CONFLICT,
        TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        'A review required task must have an eligible reviewer.',
      );
    }
    const team = await tx.team.findFirst({
      where: {
        id: teamId,
        admin: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
      },
      select: { adminId: true },
    });
    if (!team) {
      throw new AppException(
        HttpStatus.CONFLICT,
        TASK_ERROR_CODE.TASK_NOT_ASSIGNABLE,
        'A review required task must have an eligible reviewer.',
      );
    }
    return team.adminId;
  }

  private async resolveResponsibleUser(
    tx: PrismaTransactionClient,
    publicId: string,
    completionMode: TaskCompletionMode,
    teamId: string | null,
  ) {
    const user = await tx.user.findFirst({
      where: {
        publicId,
        status: UserStatus.ACTIVE,
        ...(teamId
          ? { role: UserRole.MEMBER, teamMembership: { teamId } }
          : completionMode === TaskCompletionMode.REVIEW_REQUIRED
            ? { role: UserRole.MEMBER }
            : {}),
      },
      select: { id: true, name: true, email: true },
    });
    if (!user) {
      throw new AppException(
        HttpStatus.CONFLICT,
        TASK_ERROR_CODE.RESPONSIBLE_USER_NOT_ELIGIBLE,
        'The selected user is not eligible for this task.',
      );
    }
    return user;
  }

  private async writeCreationHistory(
    tx: PrismaTransactionClient,
    taskId: string,
    actorId: string,
    finalStatus: TaskStatus,
  ): Promise<void> {
    await tx.taskStatusHistory.create({
      data: {
        taskId,
        fromStatus: null,
        toStatus: TaskStatus.PENDING,
        changedById: actorId,
        notes: 'Task created.',
      },
    });
    if (finalStatus === TaskStatus.ASSIGNED) {
      await tx.taskStatusHistory.create({
        data: {
          taskId,
          fromStatus: TaskStatus.PENDING,
          toStatus: TaskStatus.ASSIGNED,
          changedById: actorId,
          notes: 'Task assigned.',
        },
      });
    }
  }

  private async createAssignmentSideEffects(
    tx: PrismaTransactionClient,
    task: {
      id: string;
      publicId: string;
      referenceCode: string;
      title: string;
      priority: TaskPriority;
      dueAt: Date | null;
    },
    responsible: { id: string; name: string; email: string },
    actorId: string | null,
    assignmentNote: string | null,
  ): Promise<TaskAssignedEmailInput> {
    await createNotification(tx, {
      receiverId: responsible.id,
      actorId,
      type: TASK_NOTIFICATION.TASK_ASSIGNED,
      title: 'New task assigned',
      body: 'A new task has been assigned to you.',
      targetType: 'TASK',
      targetId: task.id,
    });
    return {
      responsibleUserId: responsible.id,
      responsibleName: responsible.name,
      responsibleEmail: responsible.email,
      taskId: task.publicId,
      referenceCode: task.referenceCode,
      title: task.title,
      priority: task.priority,
      dueAt: task.dueAt,
      assignmentNote,
    };
  }

  private async findCurrentAssignment(
    tx: PrismaTransactionClient,
    taskId: string,
  ) {
    return tx.taskAssignment.findFirst({
      where: { taskId, unassignedAt: null },
      select: { id: true, responsibleUserId: true },
    });
  }

  private assertCanDirectCompleteTask(
    viewer: OperixViewer,
    task: {
      scope: TaskScope;
      team: { adminId: string } | null;
    },
    assignment: { responsibleUserId: string },
  ): DirectCompletionAuthority {
    if (assignment.responsibleUserId === viewer.userId) {
      return DIRECT_COMPLETION_AUTHORITY.RESPONSIBLE;
    }

    if (viewer.role === UserRole.SUPER_ADMIN) {
      return DIRECT_COMPLETION_AUTHORITY.SUPER_ADMIN_OVERRIDE;
    }

    if (
      viewer.role === UserRole.ADMIN &&
      task.scope === TaskScope.TEAM &&
      task.team?.adminId === viewer.userId
    ) {
      return DIRECT_COMPLETION_AUTHORITY.TEAM_ADMIN_OVERRIDE;
    }

    if (viewer.role === UserRole.MEMBER) {
      throw this.notResponsible();
    }

    throw this.forbidden();
  }

  private async sendAssignmentBestEffort(
    mail: TaskAssignedEmailInput | null,
  ): Promise<void> {
    if (!mail) return;
    try {
      await this.mailService.sendTaskAssignedEmail(mail);
    } catch (error) {
      this.logger.warn('Task assignment email failed.', {
        eventId: mail.taskId,
        errorName: getErrorName(error),
      });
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

  private notResponsible(): AppException {
    return new AppException(
      HttpStatus.FORBIDDEN,
      TASK_ERROR_CODE.TASK_NOT_RESPONSIBLE,
      'Only the current responsible user may perform this action.',
    );
  }

  private releaseNotAllowed(reason: TaskReleaseBlockReason): AppException {
    return new AppException(
      HttpStatus.CONFLICT,
      TASK_ERROR_CODE.TASK_RELEASE_NOT_ALLOWED,
      'This Task can no longer be released.',
      { reason },
    );
  }

  private releaseConflict(): AppException {
    return new AppException(
      HttpStatus.CONFLICT,
      TASK_ERROR_CODE.TASK_RELEASE_CONFLICT,
      'The Task changed while it was being released. Please retry.',
    );
  }

  private forbidden(): AppException {
    return new AppException(
      HttpStatus.FORBIDDEN,
      APP_ERROR_CODE.FORBIDDEN,
      'You do not have access to this action.',
    );
  }

  private transitionConflict(message: string): AppException {
    return new AppException(
      HttpStatus.CONFLICT,
      TASK_ERROR_CODE.INVALID_TASK_TRANSITION,
      message,
    );
  }

  private claimConflict(): AppException {
    return new AppException(
      HttpStatus.CONFLICT,
      TASK_ERROR_CODE.TASK_CLAIM_CONFLICT,
      'The task is no longer available for claiming.',
    );
  }

  private taskNotFound(): AppException {
    return new AppException(
      HttpStatus.NOT_FOUND,
      TASK_ERROR_CODE.TASK_NOT_FOUND,
      'Task not found.',
    );
  }
}

function mapAssignmentConflict(error: unknown): Error {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === 'P2002' || error.code === 'P2034')
  ) {
    return new AppException(
      HttpStatus.CONFLICT,
      TASK_ERROR_CODE.TASK_ALREADY_ASSIGNED,
      'Task already has an active assignment.',
    );
  }
  return error instanceof Error ? error : new Error('Unexpected error.');
}

function mapClaimConflict(error: unknown): Error {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  ) {
    return new AppException(
      HttpStatus.CONFLICT,
      TASK_ERROR_CODE.TASK_CLAIM_CONFLICT,
      'The task is no longer available for claiming.',
    );
  }
  if (
    error instanceof AppException &&
    (error.getResponse() as { code?: string }).code ===
      APP_ERROR_CODE.CONCURRENT_MODIFICATION
  ) {
    return new AppException(
      HttpStatus.CONFLICT,
      TASK_ERROR_CODE.TASK_CLAIM_CONFLICT,
      'The task is no longer available for claiming.',
    );
  }
  return error instanceof Error ? error : new Error('Unexpected error.');
}

function getErrorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function normalizeOptionalText(
  value: string | null | undefined,
): string | null {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : null;
}

function sameDate(left: Date | null, right: Date | null): boolean {
  return left?.getTime() === right?.getTime();
}
