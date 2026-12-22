-- TASK-WORKFLOW-F1: flexible bulk recipient targeting and idempotent bulk
-- creation. Existing batches were created with the Everyone audience.

CREATE TYPE "TaskBatchRecipientMode" AS ENUM (
  'EVERYONE',
  'TEAM_MEMBERS_ONLY',
  'TEAM_ADMINS_ONLY',
  'SELECTED_INDIVIDUALS'
);

ALTER TABLE "task_batch"
  ADD COLUMN "recipientMode" "TaskBatchRecipientMode" NOT NULL DEFAULT 'EVERYONE',
  ADD COLUMN "idempotencyKey" TEXT;

ALTER TABLE "task_batch_recurrence"
  ADD COLUMN "recipientMode" "TaskBatchRecipientMode" NOT NULL DEFAULT 'EVERYONE';

CREATE UNIQUE INDEX "task_batch_createdById_idempotencyKey_key"
  ON "task_batch"("createdById", "idempotencyKey");

CREATE TABLE "task_batch_recurrence_recipient" (
  "id" TEXT NOT NULL,
  "recurrenceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "task_batch_recurrence_recipient_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "task_batch_recurrence_recipient_recurrenceId_userId_key"
  ON "task_batch_recurrence_recipient"("recurrenceId", "userId");
CREATE INDEX "task_batch_recurrence_recipient_userId_idx"
  ON "task_batch_recurrence_recipient"("userId");

ALTER TABLE "task_batch_recurrence_recipient"
  ADD CONSTRAINT "task_batch_recurrence_recipient_recurrenceId_fkey"
  FOREIGN KEY ("recurrenceId") REFERENCES "task_batch_recurrence"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "task_batch_recurrence_recipient"
  ADD CONSTRAINT "task_batch_recurrence_recipient_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
