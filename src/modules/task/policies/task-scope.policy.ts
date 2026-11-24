import type { Prisma } from '../../../../generated/prisma/client.js';
import { UserRole } from '../../../../generated/prisma/enums.js';
import { TaskScope } from '../../../../generated/prisma/enums.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';

export function buildTaskScopeWhere(
  viewer: OperixViewer,
): Prisma.TaskWhereInput {
  if (viewer.role === UserRole.SUPER_ADMIN) {
    return {};
  }

  if (viewer.role === UserRole.ADMIN) {
    return {
      OR: [
        {
          teamId: {
            in: viewer.scope.type === 'ADMIN' ? viewer.scope.teamIds : [],
          },
        },
        {
          assignments: {
            some: {
              responsibleUserId: viewer.userId,
              unassignedAt: null,
            },
          },
        },
        // A named reviewer keeps Task access only for a Teamless Task. A Task
        // that belongs to a Team stays readable through the current Team scope
        // above, so a former Team Admin cannot keep reading it (or its history
        // and attachments) through the historical reviewer attribution.
        { reviewerUserId: viewer.userId, teamId: null },
      ],
    };
  }

  return {
    assignments: {
      some: {
        responsibleUserId: viewer.userId,
        unassignedAt: null,
      },
    },
  };
}

export function buildTaskArtifactScopeWhere(
  viewer: OperixViewer,
): Prisma.TaskWhereInput {
  if (viewer.role === UserRole.SUPER_ADMIN) return {};
  return {
    OR: [
      { scope: TaskScope.GLOBAL },
      {
        scope: TaskScope.TEAM,
        AND: [buildTaskScopeWhere(viewer)],
      },
      {
        scope: TaskScope.INDIVIDUAL,
        AND: [buildTaskScopeWhere(viewer)],
      },
    ],
  };
}

/**
 * Read scope for a recurrence series.
 *
 * A Team bound series is readable only through the viewer's *current* Team
 * relationship, resolved on every request:
 *  - ADMIN  -> currently administers that Team (`Team.adminId`)
 *  - MEMBER -> currently in that Team and still the series default responsible
 *
 * A GLOBAL series is readable only by its current default responsible.
 * `broadcastAll` deliberately does not widen this: organization visible
 * recurrence metadata is a Stage B contract, not a Stage A one.
 *
 * `createdById` never grants access, so a former Team Admin loses the series
 * together with the Team. `defaultResponsibleUserId` is never sufficient on
 * its own for a Team bound series: it is always combined with live membership,
 * so a Member who left the Team or was replaced is denied.
 */
export function buildRecurrenceScopeWhere(
  viewer: OperixViewer,
): Prisma.TaskRecurrenceWhereInput {
  if (viewer.role === UserRole.SUPER_ADMIN) {
    return {};
  }

  const globalSeries: Prisma.TaskRecurrenceWhereInput = {
    scope: TaskScope.GLOBAL,
    defaultResponsibleUserId: viewer.userId,
  };

  if (viewer.role === UserRole.ADMIN) {
    return {
      OR: [
        {
          scope: TaskScope.TEAM,
          team: { adminId: viewer.userId },
        },
        globalSeries,
      ],
    };
  }

  return {
    OR: [
      {
        scope: TaskScope.TEAM,
        team: { members: { some: { memberId: viewer.userId } } },
        defaultResponsibleUserId: viewer.userId,
      },
      globalSeries,
    ],
  };
}
