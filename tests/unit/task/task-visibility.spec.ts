import {
  TaskCompletionMode,
  TaskDistributionStatus,
  TaskPriority,
  TaskReminderStatus,
  TaskScope,
  TaskStatus,
  UserRole,
} from '../../../generated/prisma/enums.js';
import type {
  TaskRedactionContext,
  TaskResponseSource,
} from '../../../src/modules/task/task.mapper.js';
import {
  mapTaskResponse,
  shouldRedactTask,
} from '../../../src/modules/task/task.mapper.js';

const NOW = new Date('2026-10-05T09:00:00.000Z');
const OWNER_ID = 'internal-owner-cuid';
const RESPONSIBLE_ID = 'internal-responsible-cuid';
const VIEWER_ID = 'internal-viewer-cuid';
const TEAM_ADMIN_ID = 'internal-team-admin-cuid';

type Viewer = Pick<TaskRedactionContext, 'viewerUserId' | 'viewerRole'>;

function createSource(
  overrides: Partial<TaskResponseSource> = {},
): TaskResponseSource {
  return {
    id: 'internal-task-cuid',
    publicId: '11111111-1111-4111-8111-111111111111',
    referenceCode: 'TASK-20261005-ABC123',
    title: 'Submit Bank Balance',
    description: 'Visible Global description.',
    remarks: 'Visible Global remarks.',
    priority: TaskPriority.HIGH,
    status: TaskStatus.PENDING,
    scope: TaskScope.GLOBAL,
    dueAt: new Date('2026-10-10T09:00:00.000Z'),
    startedAt: null,
    completedAt: null,
    cancelledAt: null,
    completionMode: TaskCompletionMode.DIRECT,
    completionNote: 'Confidential completion note',
    allowSelfClaim: true,
    scheduledStartAt: new Date('2026-10-06T09:00:00.000Z'),
    occurrenceKey: null,
    createdById: OWNER_ID,
    team: null,
    category: { publicId: '22222222-2222-4222-8222-222222222222' },
    reviewer: null,
    batch: null,
    createdBy: {
      publicId: '33333333-3333-4333-8333-333333333333',
      name: 'Owner',
      role: UserRole.SUPER_ADMIN,
      employeeId: 'EMP-OWNER',
      designation: 'Chief Pharmacist',
    },
    assignments: [],
    recurrence: null,
    reminder: {
      status: TaskReminderStatus.PENDING,
      scheduledAt: new Date('2026-10-09T09:00:00.000Z'),
      sentAt: null,
    },
    distribution: {
      status: TaskDistributionStatus.SENT,
      scheduledAt: new Date('2026-10-05T09:30:00.000Z'),
      sentAt: new Date('2026-10-05T09:30:00.000Z'),
    },
    createdAt: new Date('2026-10-01T09:00:00.000Z'),
    updatedAt: new Date('2026-10-01T09:00:00.000Z'),
    ...overrides,
  };
}

function assignResponsible(
  source: TaskResponseSource,
  responsibleUserId: string,
): TaskResponseSource {
  return {
    ...source,
    assignments: [
      {
        responsibleUserId,
        responsibleUser: {
          publicId: '44444444-4444-4444-8444-444444444444',
          name: 'Responsible',
          role: UserRole.MEMBER,
          employeeId: 'EMP-RESPONSIBLE',
          designation: 'Pharmacist',
        },
      },
    ],
  };
}

const unrelatedViewer: Viewer = {
  viewerUserId: VIEWER_ID,
  viewerRole: UserRole.MEMBER,
};
const ownerViewer: Viewer = {
  viewerUserId: OWNER_ID,
  viewerRole: UserRole.SUPER_ADMIN,
};

describe('shouldRedactTask', () => {
  it('never redacts a NARROW read', () => {
    const source = createSource();
    expect(
      shouldRedactTask(source, { ...unrelatedViewer, visibility: 'NARROW' }),
    ).toBe(false);
  });

  it('never redacts TEAM Tasks under ORGANIZATION', () => {
    const source = createSource({ scope: TaskScope.TEAM });
    expect(
      shouldRedactTask(source, {
        ...unrelatedViewer,
        visibility: 'ORGANIZATION',
      }),
    ).toBe(false);
  });

  it('never redacts INDIVIDUAL Tasks under ORGANIZATION', () => {
    const source = createSource({ scope: TaskScope.INDIVIDUAL });
    expect(
      shouldRedactTask(source, {
        ...unrelatedViewer,
        visibility: 'ORGANIZATION',
      }),
    ).toBe(false);
  });

  it('never redacts a SUPER_ADMIN Global read', () => {
    expect(
      shouldRedactTask(createSource(), {
        viewerUserId: VIEWER_ID,
        viewerRole: UserRole.SUPER_ADMIN,
        visibility: 'ORGANIZATION',
      }),
    ).toBe(false);
  });

  it('never redacts the Global Task owner', () => {
    expect(
      shouldRedactTask(createSource(), {
        ...ownerViewer,
        visibility: 'ORGANIZATION',
      }),
    ).toBe(false);
  });

  it('never redacts the current responsible user', () => {
    const source = assignResponsible(createSource(), VIEWER_ID);
    expect(
      shouldRedactTask(source, {
        ...unrelatedViewer,
        visibility: 'ORGANIZATION',
      }),
    ).toBe(false);
  });

  it('never redacts a current Team Admin', () => {
    const source = createSource({
      scope: TaskScope.TEAM,
      team: {
        publicId: '55555555-5555-4555-8555-555555555555',
        name: 'Pharmacy',
        adminId: VIEWER_ID,
      },
    });
    expect(
      shouldRedactTask(source, {
        ...unrelatedViewer,
        visibility: 'ORGANIZATION',
      }),
    ).toBe(false);
  });

  it('redacts an unrelated viewer of an organization-wide Global Task', () => {
    expect(
      shouldRedactTask(createSource(), {
        ...unrelatedViewer,
        visibility: 'ORGANIZATION',
      }),
    ).toBe(true);
  });

  it('redacts an ADMIN who is neither owner nor responsible', () => {
    expect(
      shouldRedactTask(createSource(), {
        viewerUserId: TEAM_ADMIN_ID,
        viewerRole: UserRole.ADMIN,
        visibility: 'ORGANIZATION',
      }),
    ).toBe(true);
  });

  it('redacts an assigned-to-someone-else Global Task', () => {
    const source = assignResponsible(createSource(), RESPONSIBLE_ID);
    expect(
      shouldRedactTask(source, {
        ...unrelatedViewer,
        visibility: 'ORGANIZATION',
      }),
    ).toBe(true);
  });
});

describe('Open Claim discovery-only redaction', () => {
  const discoveryContext: TaskRedactionContext = {
    ...unrelatedViewer,
    visibility: 'ORGANIZATION',
    discoveryOnly: true,
  };

  const teamSource = createSource({
    scope: TaskScope.TEAM,
    team: {
      publicId: '55555555-5555-4555-8555-555555555555',
      name: 'Pharmacy',
      adminId: TEAM_ADMIN_ID,
    },
    reviewer: {
      publicId: '66666666-6666-4666-8666-666666666666',
      name: 'Reviewer',
      role: UserRole.ADMIN,
      employeeId: 'EMP-REVIEWER',
      designation: 'Team Admin',
    },
  });

  it('redacts a TEAM Task the viewer can only discover', () => {
    expect(shouldRedactTask(teamSource, discoveryContext)).toBe(true);

    const response = mapTaskResponse(teamSource, NOW, discoveryContext);

    expect(response.completionNote).toBeNull();
    expect(response.reminder).toBeNull();
    expect(response.owner.employeeId).toBeNull();
    expect(response.reviewer?.employeeId).toBeNull();
  });

  it('keeps the facts needed to decide whether to claim', () => {
    const response = mapTaskResponse(teamSource, NOW, discoveryContext);

    expect(response.title).toBe(teamSource.title);
    expect(response.description).toBe(teamSource.description);
    expect(response.remarks).toBe(teamSource.remarks);
    expect(response.priority).toBe(teamSource.priority);
    expect(response.status).toBe(TaskStatus.PENDING);
    expect(response.allowSelfClaim).toBe(true);
    expect(response.dueAt).toEqual(teamSource.dueAt);
    expect(response.team).toEqual({
      id: '55555555-5555-4555-8555-555555555555',
      name: 'Pharmacy',
    });
    expect(response.owner.designation).toBe('Chief Pharmacist');
    expect(response.reviewer?.name).toBe('Reviewer');
    expect(response.reviewer?.designation).toBe('Team Admin');
  });

  it('keeps the Stage B1 Global redaction shape without discovery mode', () => {
    // A normal organization read keeps reviewer employee ids, which proves
    // discovery-only redaction is an explicit opt-in, not a Global side effect.
    const response = mapTaskResponse(teamSource, NOW, {
      ...unrelatedViewer,
      visibility: 'ORGANIZATION',
    });

    expect(response.reviewer?.employeeId).toBe('EMP-REVIEWER');
    expect(response.owner.employeeId).toBe('EMP-OWNER');
  });
});

describe('mapTaskResponse redaction', () => {
  const redactedContext: TaskRedactionContext = {
    ...unrelatedViewer,
    visibility: 'ORGANIZATION',
  };

  it('nulls exactly the approved organization-only fields', () => {
    const source = assignResponsible(createSource(), RESPONSIBLE_ID);
    const response = mapTaskResponse(source, NOW, redactedContext);

    expect(response.completionNote).toBeNull();
    expect(response.reminder).toBeNull();
    expect(response.owner.employeeId).toBeNull();
    expect(response.responsible?.employeeId).toBeNull();
  });

  it('keeps description, remarks, designation and scheduling facts', () => {
    const source = assignResponsible(createSource(), RESPONSIBLE_ID);
    const response = mapTaskResponse(source, NOW, redactedContext);

    expect(response.description).toBe('Visible Global description.');
    expect(response.remarks).toBe('Visible Global remarks.');
    expect(response.scheduledStartAt).toEqual(
      new Date('2026-10-06T09:00:00.000Z'),
    );
    expect(response.owner.designation).toBe('Chief Pharmacist');
    expect(response.responsible?.designation).toBe('Pharmacist');
    expect(response.owner.name).toBe('Owner');
    expect(response.responsible?.name).toBe('Responsible');
    expect(response.distribution).toEqual(source.distribution);
    expect(response.allowSelfClaim).toBe(true);
    expect(response.scope).toBe(TaskScope.GLOBAL);
  });

  it('preserves the full detail an authorized viewer already had', () => {
    const source = assignResponsible(createSource(), VIEWER_ID);
    const response = mapTaskResponse(source, NOW, {
      ...unrelatedViewer,
      visibility: 'ORGANIZATION',
    });

    expect(response.completionNote).toBe('Confidential completion note');
    expect(response.reminder).toEqual(source.reminder);
    expect(response.owner.employeeId).toBe('EMP-OWNER');
    expect(response.responsible?.employeeId).toBe('EMP-RESPONSIBLE');
  });

  it('leaves the two-argument (mutation) mapping unredacted', () => {
    const response = mapTaskResponse(createSource(), NOW);

    expect(response.completionNote).toBe('Confidential completion note');
    expect(response.reminder).toEqual(createSource().reminder);
    expect(response.owner.employeeId).toBe('EMP-OWNER');
  });

  it('never leaks an internal database identifier', () => {
    const source = assignResponsible(createSource(), RESPONSIBLE_ID);
    const response = mapTaskResponse(source, NOW, redactedContext);
    const serialized = JSON.stringify(response);

    expect(serialized).not.toContain('internal-task-cuid');
    expect(serialized).not.toContain(OWNER_ID);
    expect(serialized).not.toContain(RESPONSIBLE_ID);
    expect(serialized).not.toContain(VIEWER_ID);
    expect(response.id).toBe('11111111-1111-4111-8111-111111111111');
    expect(response.owner.id).toBe('33333333-3333-4333-8333-333333333333');
    expect(response.responsible?.id).toBe(
      '44444444-4444-4444-8444-444444444444',
    );
    expect(response.team).toBeNull();
  });

  it('does not emit the internal classification fields', () => {
    const response = mapTaskResponse(createSource(), NOW, redactedContext);

    expect(response).not.toHaveProperty('createdById');
    expect(response).not.toHaveProperty('assignments');
    expect(Object.keys(response).sort()).toEqual(
      [
        'allowSelfClaim',
        'batchId',
        'cancelledAt',
        'categoryId',
        'completedAt',
        'completionMode',
        'completionNote',
        'createdAt',
        'description',
        'distribution',
        'dueAt',
        'id',
        'isOverdue',
        'occurrenceKey',
        'owner',
        'priority',
        'recurrence',
        'referenceCode',
        'remarks',
        'reminder',
        'responsible',
        'reviewer',
        'scheduledStartAt',
        'scope',
        'startedAt',
        'status',
        'team',
        'title',
        'updatedAt',
      ].sort(),
    );
  });
});
