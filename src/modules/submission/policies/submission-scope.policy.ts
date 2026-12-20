import type { Prisma } from '../../../../generated/prisma/client.js';
import { UserRole } from '../../../../generated/prisma/enums.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';

export function buildSubmissionScopeWhere(
  viewer: OperixViewer,
): Prisma.TaskSubmissionWhereInput {
  if (viewer.role === UserRole.SUPER_ADMIN) {
    return {};
  }

  if (viewer.role === UserRole.ADMIN) {
    return {
      OR: [
        { submittedById: viewer.userId },
        // A named reviewer keeps read access only for a Teamless Task. A Task
        // that belongs to a Team is readable through the current Team scope
        // below, so a former Team Admin cannot keep reading it through the
        // historical reviewer attribution.
        { task: { teamId: null, reviewerUserId: viewer.userId } },
        {
          task: {
            teamId: {
              in: viewer.scope.type === 'ADMIN' ? viewer.scope.teamIds : [],
            },
          },
        },
      ],
    };
  }

  return {
    submittedById: viewer.userId,
  };
}
