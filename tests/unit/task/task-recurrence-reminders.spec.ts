import type { ConfigService } from '@nestjs/config';
import {
  TaskReminderStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import type { ApplicationConfiguration } from '../../../src/config/configuration';
import type { PrismaService } from '../../../src/database/prisma.service';
import { TaskRecurrenceService } from '../../../src/modules/task/task-recurrence.service';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

const jestApi = import.meta.jest;
const recurrencePublicId = '44444444-4444-4444-8444-444444444444';
const viewer: OperixViewer = {
  userId: 'chief-a',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'GLOBAL' },
};

function configService(): ConfigService<ApplicationConfiguration, true> {
  return {
    get: jestApi.fn().mockReturnValue('Asia/Dhaka'),
  } as unknown as ConfigService<ApplicationConfiguration, true>;
}

function recurrenceResponse(reminderLeadMinutes: number | null) {
  return {
    id: 'recurrence-db',
    publicId: recurrencePublicId,
    frequency: 'WEEKLY',
    scope: 'GLOBAL',
    title: 'Weekly check',
    description: null,
    remarks: null,
    priority: 'MEDIUM',
    anchorDueAt: new Date('2026-12-01T10:00:00.000Z'),
    anchorLocalDay: null,
    anchorLocalWeekday: 2,
    anchorLocalTime: '10:00:00',
    nextOccurrenceAt: new Date('2026-12-08T10:00:00.000Z'),
    reminderLeadMinutes,
    isActive: true,
    broadcastAll: false,
    distributionLeadMinutes: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    createdBy: {
      publicId: '11111111-1111-4111-8111-111111111111',
      name: 'Chief',
      role: UserRole.SUPER_ADMIN,
      employeeId: null,
      designation: null,
    },
    defaultResponsibleUser: {
      publicId: '22222222-2222-4222-8222-222222222222',
      name: 'Member',
      role: UserRole.MEMBER,
      employeeId: null,
      designation: null,
    },
    team: null,
    category: null,
  };
}

function createService(
  existingReminderLeadMinutes: number | null,
  tasks: {
    id: string;
    dueAt: Date;
    reminder: { id: string; status: TaskReminderStatus } | null;
  }[],
  updateResponse: unknown[],
) {
  const tx = {
    taskRecurrence: {
      findFirst: jestApi.fn().mockResolvedValue({
        id: 'recurrence-db',
        createdById: 'chief-a',
        isActive: true,
        frequency: 'WEEKLY',
        reminderLeadMinutes: existingReminderLeadMinutes,
        anchorDueAt: new Date('2026-12-01T10:00:00.000Z'),
        anchorLocalDay: null,
        anchorLocalWeekday: 2,
        anchorLocalTime: '10:00:00',
        nextOccurrenceAt: new Date('2026-12-08T10:00:00.000Z'),
        scope: 'GLOBAL',
        teamId: null,
        team: null,
      }),
      update: jestApi.fn().mockResolvedValue(updateResponse[0]),
    },
    task: { findMany: jestApi.fn().mockResolvedValue(tasks) },
    taskReminder: {
      update: jestApi.fn().mockResolvedValue({}),
      create: jestApi.fn().mockResolvedValue({}),
    },
    activityLog: {
      create: jestApi.fn().mockResolvedValue({ id: 'activity-db' }),
    },
  };
  const prisma = {
    $transaction: jestApi.fn(
      (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    ),
  } as unknown as PrismaService;
  return {
    service: new TaskRecurrenceService(prisma, {} as never, configService()),
    tx,
  };
}

describe('TaskRecurrenceService reminder settings', () => {
  it('explicitly persists null reminders and cancels pending occurrence reminders', async () => {
    const response = recurrenceResponse(null);
    const { service, tx } = createService(
      1_440,
      [
        {
          id: 'task-open',
          dueAt: new Date('2099-12-08T10:00:00.000Z'),
          reminder: { id: 'reminder-1', status: TaskReminderStatus.PENDING },
        },
        {
          id: 'task-sent',
          dueAt: new Date('2099-12-01T10:00:00.000Z'),
          reminder: { id: 'reminder-2', status: TaskReminderStatus.SENT },
        },
      ],
      [response],
    );

    const result = await service.updateRecurrence(viewer, recurrencePublicId, {
      reminderLeadMinutes: null,
    });

    expect(tx.taskRecurrence.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reminderLeadMinutes: null,
        }) as Record<string, unknown>,
      }),
    );
    expect(tx.taskReminder.update).toHaveBeenCalledWith({
      where: { taskId: 'task-open' },
      data: { status: TaskReminderStatus.CANCELLED },
    });
    expect(tx.taskReminder.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { taskId: 'task-sent' } }),
    );
    expect(result.reminderLeadMinutes).toBeNull();
  });

  it('updates pending reminders and creates missing ones when reminders are enabled', async () => {
    const response = recurrenceResponse(720);
    const dueAt = new Date('2099-12-08T10:00:00.000Z');
    const { service, tx } = createService(
      null,
      [
        {
          id: 'task-pending',
          dueAt,
          reminder: { id: 'reminder-1', status: TaskReminderStatus.PENDING },
        },
        {
          id: 'task-missing',
          dueAt,
          reminder: null,
        },
        {
          id: 'task-cancelled-future',
          dueAt,
          reminder: { id: 'reminder-3', status: TaskReminderStatus.CANCELLED },
        },
      ],
      [response],
    );

    await service.updateRecurrence(viewer, recurrencePublicId, {
      reminderLeadMinutes: 720,
    });

    expect(tx.taskReminder.update).toHaveBeenCalledWith({
      where: { taskId: 'task-pending' },
      data: { scheduledAt: new Date(dueAt.getTime() - 720 * 60_000) },
    });
    expect(tx.taskReminder.create).toHaveBeenCalledWith({
      data: {
        taskId: 'task-missing',
        scheduledAt: new Date(dueAt.getTime() - 720 * 60_000),
      },
    });
    expect(tx.taskReminder.update).toHaveBeenCalledWith({
      where: { taskId: 'task-cancelled-future' },
      data: {
        scheduledAt: new Date(dueAt.getTime() - 720 * 60_000),
        status: TaskReminderStatus.PENDING,
      },
    });
  });
});
