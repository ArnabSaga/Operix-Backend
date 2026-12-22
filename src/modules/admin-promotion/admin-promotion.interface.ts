import type {
  AdminPromotionRequestStatus,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import type { PaginationMeta } from '../../shared/pagination/pagination.interface.js';

export interface AdminPromotionRequesterSummary {
  id: string;
  name: string;
  email: string;
  employeeId: string | null;
  designation: string | null;
  role: UserRole;
  status: UserStatus;
  team: { id: string; name: string } | null;
}

export interface SafeAdminPromotionRequestResponse {
  id: string;
  requestedRole: UserRole;
  reason: string;
  status: AdminPromotionRequestStatus;
  requester: AdminPromotionRequesterSummary;
  reviewer: { id: string; name: string } | null;
  reviewReason: string | null;
  decisionAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminPromotionMyStatusResponse {
  canRequest: boolean;
  latestRequest: SafeAdminPromotionRequestResponse | null;
  requests: SafeAdminPromotionRequestResponse[];
}

export interface PaginatedAdminPromotionRequestResponse {
  data: SafeAdminPromotionRequestResponse[];
  meta: PaginationMeta;
}
