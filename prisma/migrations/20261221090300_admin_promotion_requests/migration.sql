-- TASK-WORKFLOW-F1: Member-to-Admin promotion requests.
-- Additive table separate from RegistrationRequest (new-account requests).

CREATE TYPE "AdminPromotionRequestStatus" AS ENUM (
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED'
);

CREATE TABLE "admin_promotion_request" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "requesterId" TEXT NOT NULL,
  "requestedRole" "UserRole" NOT NULL DEFAULT 'ADMIN',
  "reason" TEXT NOT NULL,
  "status" "AdminPromotionRequestStatus" NOT NULL DEFAULT 'PENDING',
  "reviewerId" TEXT,
  "reviewReason" TEXT,
  "decisionAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "admin_promotion_request_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "admin_promotion_request_public_id_key"
  ON "admin_promotion_request"("public_id");
CREATE INDEX "admin_promotion_request_requesterId_status_idx"
  ON "admin_promotion_request"("requesterId", "status");
CREATE INDEX "admin_promotion_request_status_createdAt_idx"
  ON "admin_promotion_request"("status", "createdAt");
CREATE INDEX "admin_promotion_request_reviewerId_idx"
  ON "admin_promotion_request"("reviewerId");

-- At most one pending request per requester. The service also checks this, so
-- concurrent create races resolve to a safe conflict.
CREATE UNIQUE INDEX "admin_promotion_request_one_pending_per_requester"
  ON "admin_promotion_request"("requesterId")
  WHERE "status" = 'PENDING';

ALTER TABLE "admin_promotion_request"
  ADD CONSTRAINT "admin_promotion_request_requesterId_fkey"
  FOREIGN KEY ("requesterId") REFERENCES "user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "admin_promotion_request"
  ADD CONSTRAINT "admin_promotion_request_reviewerId_fkey"
  FOREIGN KEY ("reviewerId") REFERENCES "user"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
