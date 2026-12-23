import type { Prisma } from '../../../generated/prisma/client';
import { sanitizeActivityMetadata } from '../../../src/shared/activity/activity-metadata.helper';
import { writeActivity } from '../../../src/shared/activity/activity-write';
import type { PrismaTransactionClient } from '../../../src/shared/database/transaction-client.type';
import { createNotification } from '../../../src/shared/notification/notification-write';

const jestApi = import.meta.jest;

describe('sanitizeActivityMetadata', () => {
  it('returns a sanitized copy without mutating the original metadata', () => {
    const metadata = {
      nested: {
        accessToken: 'secret-token',
        keep: 'value',
      },
      list: [
        {
          PASSWORD: 'secret-password',
          safe: true,
        },
      ],
      public: 'ok',
    } satisfies Prisma.InputJsonObject;

    const sanitized = sanitizeActivityMetadata(metadata);

    expect(sanitized).toEqual({
      nested: {
        keep: 'value',
      },
      list: [
        {
          safe: true,
        },
      ],
      public: 'ok',
    });
    expect(metadata.nested.accessToken).toBe('secret-token');
    expect(metadata.list[0]?.PASSWORD).toBe('secret-password');
  });

  it('matches sensitive keys case-insensitively', () => {
    expect(
      sanitizeActivityMetadata({
        Authorization: 'bearer token',
        databaseUrl: 'postgresql://secret',
        ResetToken: 'reset',
        safe: 'value',
      }),
    ).toEqual({
      safe: 'value',
    });
  });

  it('registers TASK_RELEASED with no permitted metadata fields', () => {
    expect(
      sanitizeActivityMetadata('TASK_RELEASED', {
        taskId: 'internal-task-cuid',
        responsibleUserId: 'internal-user-cuid',
        reason: 'Free text release reason',
      }),
    ).toEqual({});
  });

  it('fails closed for an unregistered action', () => {
    expect(
      sanitizeActivityMetadata('TASK_NOT_REGISTERED', {
        taskId: 'internal-task-cuid',
      }),
    ).toBeNull();
  });
});

describe('writeActivity', () => {
  it('uses the supplied transaction client to create an activity row', async () => {
    const create = jestApi.fn().mockResolvedValue({
      id: 'activity-a',
    });
    const tx = {
      activityLog: {
        create,
      },
    } as unknown as PrismaTransactionClient;

    await writeActivity(tx, {
      actorId: 'user-a',
      action: 'MEMBER_CREATED',
      entityType: 'USER',
      entityId: 'member-a',
      metadata: {
        password: 'secret',
        safe: 'value',
      },
      ipAddress: '127.0.0.1',
      userAgent: 'test',
      requestId: 'request-a',
    });

    expect(create).toHaveBeenCalledWith({
      data: {
        actorId: 'user-a',
        action: 'MEMBER_CREATED',
        entityType: 'USER',
        entityId: 'member-a',
        metadata: undefined,
        ipAddress: '127.0.0.1',
        userAgent: 'test',
        requestId: 'request-a',
      },
    });
  });
});

describe('createNotification', () => {
  it('uses the supplied transaction client to create a notification row', async () => {
    const create = jestApi.fn().mockResolvedValue({
      id: 'notification-a',
    });
    const tx = {
      notification: {
        create,
      },
    } as unknown as PrismaTransactionClient;

    await createNotification(tx, {
      receiverId: 'member-a',
      actorId: 'admin-a',
      type: 'MEMBER_ASSIGNED_TO_TEAM',
      title: 'Team assignment updated',
      body: 'You have been assigned to a team.',
      targetType: 'TEAM',
      targetId: 'team-a',
    });

    expect(create).toHaveBeenCalledWith({
      data: {
        receiverId: 'member-a',
        actorId: 'admin-a',
        type: 'MEMBER_ASSIGNED_TO_TEAM',
        title: 'Team assignment updated',
        body: 'You have been assigned to a team.',
        targetType: 'TEAM',
        targetId: 'team-a',
      },
    });
  });

  it('uses a unique dedupeKey with createMany skipDuplicates for idempotent notifications', async () => {
    const createMany = jestApi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      notification: { createMany },
    } as unknown as PrismaTransactionClient;

    const created = await createNotification(tx, {
      receiverId: 'member-a',
      actorId: null,
      type: 'TEAM_AT_RISK',
      title: 'Team at risk: overdue tasks',
      body: 'Team A has 1 overdue Task.',
      targetType: 'TEAM_RISK',
      targetId: 'team-a',
      dedupeKey: 'team-risk:episode-1:admin-a',
    });

    expect(created).toBe(true);
    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          receiverId: 'member-a',
          type: 'TEAM_AT_RISK',
          dedupeKey: 'team-risk:episode-1:admin-a',
        }),
      ],
      skipDuplicates: true,
    });
  });
});
