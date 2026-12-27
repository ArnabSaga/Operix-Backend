-- TASK-MANAGEMENT-LIFECYCLE-F1 additive migration.
-- Existing PENDING, ASSIGNED and historical records are not rewritten.

ALTER TYPE "TaskStatus" ADD VALUE IF NOT EXISTS 'DRAFT';

CREATE TABLE "task_deletion_audit" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "task_public_id" UUID NOT NULL,
  "reference_code" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "created_by_id" TEXT NOT NULL,
  "created_by_name" TEXT,
  "deleted_by_id" TEXT NOT NULL,
  "deleted_by_name" TEXT,
  "snapshot" JSONB NOT NULL,
  "deleted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "task_deletion_audit_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "task_deletion_audit_public_id_key" ON "task_deletion_audit"("public_id");
CREATE UNIQUE INDEX "task_deletion_audit_task_public_id_key" ON "task_deletion_audit"("task_public_id");
CREATE INDEX "task_deletion_audit_created_by_id_deleted_at_idx" ON "task_deletion_audit"("created_by_id", "deleted_at");
CREATE INDEX "task_deletion_audit_deleted_by_id_deleted_at_idx" ON "task_deletion_audit"("deleted_by_id", "deleted_at");
