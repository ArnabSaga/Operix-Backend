import type { Prisma } from '../../../generated/prisma/client.js';
import type { SafeAdminPromotionRequestResponse } from './admin-promotion.interface.js';
import { adminPromotionRequestSelect } from './admin-promotion.select.js';

export type SelectedAdminPromotionRequest =
  Prisma.AdminPromotionRequestGetPayload<{
    select: typeof adminPromotionRequestSelect;
  }>;

export function mapAdminPromotionRequest(
  request: SelectedAdminPromotionRequest,
): SafeAdminPromotionRequestResponse {
  const team = request.requester.teamMembership?.team;
  return {
    id: request.publicId,
    requestedRole: request.requestedRole,
    reason: request.reason,
    status: request.status,
    requester: {
      id: request.requester.publicId,
      name: request.requester.name,
      email: request.requester.email,
      employeeId: request.requester.employeeId,
      designation: request.requester.designation,
      role: request.requester.role,
      status: request.requester.status,
      team: team ? { id: team.publicId, name: team.name } : null,
    },
    reviewer: request.reviewer
      ? { id: request.reviewer.publicId, name: request.reviewer.name }
      : null,
    reviewReason: request.reviewReason,
    decisionAt: request.decisionAt,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
  };
}
