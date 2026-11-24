import { HttpStatus } from '@nestjs/common';
import {
  TaskCompletionMode,
  TaskPriority,
  TaskScope,
  TaskStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import { resolveAssignableTask } from '../../../src/modules/task/policies/task-assignment.policy';
import { buildTaskScopeWhere } from '../../../src/modules/task/policies/task-scope.policy';
import { TASK_ERROR_CODE } from '../../../src/modules/task/task.constant';
import { APP_ERROR_CODE } from '../../../src/shared/errors/app-error-code.constant';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

const jestApi = import.meta.jest;

function viewer(role: UserRole, userId = 'admin-a'): OperixViewer {
  const scope: OperixViewer['scope'] =
    role === UserRole.SUPER_ADMIN
      ? { type: 'GLOBAL' }
      : role === UserRole.ADMIN
        ? { type: 'ADMIN', teamIds: ['team-a'] }
        : { type: 'MEMBER', teamId: 'team-a' };

  return { userId, role, status: UserStatus.ACTIVE, scope };
}

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task-db',
    publicId: '10000000-0000-4000-8000-000000000001',
    referenceCode: 'TASK-1',
    title: 'Task',
    description: null,
    remarks: null,
    priority: TaskPriority.MEDIUM,
    dueAt: null,
    status: TaskStatus.PENDING,
    scope: TaskScope.TEAM,
    teamId: 'team-a',
    createdById: 'admin-a',
    completionMode: TaskCompletionMode.REVIEW_REQUIRED,
    team: { name: 'Quality', adminId: 'admin-a' },
    category: null,
    assignments: [],
    ...overrides,
  };
}

function client(result: unknown) {
  const findFirst = jestApi.fn().mockResolvedValue(result);
  return { task: { findFirst } } as never;
}

function clientArgs(clientValue: never): {
  where: { AND?: unknown[] };
} {
  const calls = (
    clientValue as unknown as {
      task: { findFirst: { mock: { calls: unknown[][] } } };
    }
  ).task.findFirst.mock.calls;
  return (calls[0]?.[0] ?? { where: {} }) as { where: { AND?: unknown[] } };
}

describe('resolveAssignableTask', () => {
  it('allows Super Admin and the current Team Admin', async () => {
    await expect(
      resolveAssignableTask(client(task()), viewer(UserRole.SUPER_ADMIN), 'id'),
    ).resolves.toMatchObject({ id: 'task-db' });
    await expect(
      resolveAssignableTask(
        client(task()),
        viewer(UserRole.ADMIN, 'admin-a'),
        'id',
      ),
    ).resolves.toMatchObject({ id: 'task-db' });
  });

  it('allows a newly appointed Team Admin over the predecessor record', async () => {
    const clientValue = client(
      task({
        createdById: 'admin-a',
        team: { name: 'Quality', adminId: 'admin-b' },
      }),
    );

    await expect(
      resolveAssignableTask(
        clientValue,
        viewer(UserRole.ADMIN, 'admin-b'),
        'id',
      ),
    ).resolves.toMatchObject({ id: 'task-db' });
  });

  it('masks an out-of-scope Task as not found', async () => {
    const clientValue = client(null);

    await expect(
      resolveAssignableTask(
        clientValue,
        viewer(UserRole.ADMIN, 'admin-c'),
        'id',
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      response: { code: TASK_ERROR_CODE.TASK_NOT_FOUND },
    });
    expect(clientArgs(clientValue).where.AND).toEqual([
      { publicId: 'id' },
      buildTaskScopeWhere(viewer(UserRole.ADMIN, 'admin-c')),
    ]);
  });

  it('returns 403 for a readable Task the Admin does not currently administer', async () => {
    // A reviewer stays inside the read scope after a Team transfer, so the Task
    // is visible but no longer manageable.
    await expect(
      resolveAssignableTask(
        client(
          task({
            createdById: 'admin-a',
            reviewerUserId: 'admin-a',
            team: { name: 'Quality', adminId: 'admin-b' },
          }),
        ),
        viewer(UserRole.ADMIN, 'admin-a'),
        'id',
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      response: { code: APP_ERROR_CODE.FORBIDDEN },
    });
  });

  it('keeps the not-found, authority and status error order', async () => {
    await expect(
      resolveAssignableTask(
        client(null),
        viewer(UserRole.ADMIN, 'admin-c'),
        'id',
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      response: { code: TASK_ERROR_CODE.TASK_NOT_FOUND },
    });
    await expect(
      resolveAssignableTask(
        client(
          task({
            status: TaskStatus.IN_PROGRESS,
            createdById: 'admin-a',
            reviewerUserId: 'admin-a',
            team: { name: 'Quality', adminId: 'admin-b' },
          }),
        ),
        viewer(UserRole.ADMIN, 'admin-a'),
        'id',
      ),
    ).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
    await expect(
      resolveAssignableTask(
        client(task({ status: TaskStatus.IN_PROGRESS })),
        viewer(UserRole.ADMIN, 'admin-a'),
        'id',
      ),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: { code: TASK_ERROR_CODE.INVALID_TASK_TRANSITION },
    });
  });
});
