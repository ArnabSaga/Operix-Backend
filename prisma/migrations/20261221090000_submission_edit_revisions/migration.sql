-- TASK-WORKFLOW-F1: persistent submission edit revision history.
-- Submission "version" remains the attempt/resubmission number. Edits to a
-- submission's text increment the separate editRevision counter and store an
-- immutable snapshot per revision.

ALTER TABLE "task_submission"
  ADD COLUMN "editRevision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "task_submission_revision" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "submissionId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "submissionText" TEXT,
  "authorId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "task_submission_revision_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "task_submission_revision_public_id_key"
  ON "task_submission_revision"("public_id");
CREATE UNIQUE INDEX "task_submission_revision_submissionId_revision_key"
  ON "task_submission_revision"("submissionId", "revision");
CREATE INDEX "task_submission_revision_submissionId_revision_idx"
  ON "task_submission_revision"("submissionId", "revision");
CREATE INDEX "task_submission_revision_authorId_idx"
  ON "task_submission_revision"("authorId");

ALTER TABLE "task_submission_revision"
  ADD CONSTRAINT "task_submission_revision_submissionId_fkey"
  FOREIGN KEY ("submissionId") REFERENCES "task_submission"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "task_submission_revision"
  ADD CONSTRAINT "task_submission_revision_authorId_fkey"
  FOREIGN KEY ("authorId") REFERENCES "user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill revision 0 only for the currently stored text. Pre-migration edit
-- history was never persisted and is deliberately not invented.
INSERT INTO "task_submission_revision" (
  "id",
  "public_id",
  "submissionId",
  "revision",
  "submissionText",
  "authorId",
  "createdAt"
)
SELECT
  gen_random_uuid()::text,
  gen_random_uuid(),
  "id",
  0,
  "submissionText",
  "submittedById",
  "submittedAt"
FROM "task_submission";
