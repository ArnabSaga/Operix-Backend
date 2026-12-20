import { TaskScope, TaskStatus } from '../../../generated/prisma/enums';
import {
  RELEASABLE_TASK_SCOPES,
  evaluateTaskRelease,
  isCurrentResponsibleActor,
} from '../../../src/modules/task/policies/task-release.policy';

function releaseFacts(
  overrides: Partial<Parameters<typeof evaluateTaskRelease>[0]> = {},
) {
  return {
    status: TaskStatus.ASSIGNED,
    scope: TaskScope.GLOBAL,
    startedAt: null,
    recurrenceId: null,
    allowSelfClaim: true,
    ...overrides,
  };
}

describe('evaluateTaskRelease', () => {
  it('allows unstarted self-claimed GLOBAL work', () => {
    expect(evaluateTaskRelease(releaseFacts())).toEqual({ allowed: true });
  });

  it('allows unstarted self-claimed TEAM work', () => {
    expect(
      evaluateTaskRelease(releaseFacts({ scope: TaskScope.TEAM })),
    ).toEqual({ allowed: true });
  });

  it('never allows INDIVIDUAL Assign Everyone children', () => {
    expect(
      evaluateTaskRelease(releaseFacts({ scope: TaskScope.INDIVIDUAL })),
    ).toEqual({ allowed: false, reason: 'SCOPE_NOT_RELEASABLE' });
    expect(RELEASABLE_TASK_SCOPES).toEqual([TaskScope.GLOBAL, TaskScope.TEAM]);
  });

  it('requires the ASSIGNED status', () => {
    for (const status of [
      TaskStatus.PENDING,
      TaskStatus.IN_PROGRESS,
      TaskStatus.SUBMITTED,
      TaskStatus.UNDER_REVIEW,
      TaskStatus.COMPLETED,
      TaskStatus.CANCELLED,
    ]) {
      expect(evaluateTaskRelease(releaseFacts({ status }))).toEqual({
        allowed: false,
        reason: 'TASK_NOT_ASSIGNED',
      });
    }
  });

  it('never releases started work', () => {
    expect(
      evaluateTaskRelease(releaseFacts({ startedAt: new Date() })),
    ).toEqual({ allowed: false, reason: 'WORK_ALREADY_STARTED' });
  });

  it('never releases a recurring occurrence', () => {
    expect(
      evaluateTaskRelease(releaseFacts({ recurrenceId: 'recurrence-a' })),
    ).toEqual({ allowed: false, reason: 'RECURRING_TASK' });
  });

  it('never releases administrative assignments', () => {
    expect(
      evaluateTaskRelease(releaseFacts({ allowSelfClaim: false })),
    ).toEqual({ allowed: false, reason: 'SELF_CLAIM_NOT_ENABLED' });
  });

  it('reports the first blocking rule in a stable order', () => {
    expect(
      evaluateTaskRelease(
        releaseFacts({
          status: TaskStatus.IN_PROGRESS,
          scope: TaskScope.INDIVIDUAL,
          startedAt: new Date(),
          recurrenceId: 'recurrence-a',
          allowSelfClaim: false,
        }),
      ),
    ).toEqual({ allowed: false, reason: 'TASK_NOT_ASSIGNED' });

    expect(
      evaluateTaskRelease(
        releaseFacts({
          scope: TaskScope.INDIVIDUAL,
          startedAt: new Date(),
          recurrenceId: 'recurrence-a',
          allowSelfClaim: false,
        }),
      ),
    ).toEqual({ allowed: false, reason: 'WORK_ALREADY_STARTED' });
  });
});

describe('isCurrentResponsibleActor', () => {
  const assignment = {
    id: 'assignment-a',
    responsibleUserId: 'member-a',
    unassignedAt: null,
  };

  it('accepts the current responsible user', () => {
    expect(isCurrentResponsibleActor('member-a', assignment)).toBe(true);
  });

  it('rejects another user', () => {
    expect(isCurrentResponsibleActor('member-b', assignment)).toBe(false);
  });

  it('rejects a closed assignment even for the same user', () => {
    expect(
      isCurrentResponsibleActor('member-a', {
        ...assignment,
        unassignedAt: new Date(),
      }),
    ).toBe(false);
  });
});
