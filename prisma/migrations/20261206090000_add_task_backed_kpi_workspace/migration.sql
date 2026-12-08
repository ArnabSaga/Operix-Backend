CREATE TYPE "KpiTargetMetric" AS ENUM ('COMPLETED_TASKS', 'ON_TIME_COMPLETION_RATE');

CREATE TABLE "kpi_objective" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "title" VARCHAR(120) NOT NULL CHECK (length(btrim("title")) BETWEEN 1 AND 120),
  "teamId" TEXT,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "kpi_objective_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "kpi_objective_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "team"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "kpi_objective_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "kpi_objective_public_id_key" ON "kpi_objective"("public_id");
CREATE INDEX "kpi_objective_teamId_createdAt_idx" ON "kpi_objective"("teamId", "createdAt");

CREATE TABLE "kpi_objective_task" (
  "objectiveId" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  CONSTRAINT "kpi_objective_task_pkey" PRIMARY KEY ("objectiveId", "taskId"),
  CONSTRAINT "kpi_objective_task_objectiveId_fkey" FOREIGN KEY ("objectiveId") REFERENCES "kpi_objective"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "kpi_objective_task_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "task"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "kpi_objective_task_taskId_idx" ON "kpi_objective_task"("taskId");

CREATE TABLE "kpi_target" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "teamId" TEXT,
  "scopeKey" TEXT NOT NULL,
  "period" VARCHAR(7) NOT NULL CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  "metric" "KpiTargetMetric" NOT NULL,
  "target" DECIMAL(12,2) NOT NULL CHECK (
    ("metric" = 'COMPLETED_TASKS' AND "target" BETWEEN 1 AND 1000000 AND trunc("target") = "target")
    OR ("metric" = 'ON_TIME_COMPLETION_RATE' AND "target" > 0 AND "target" <= 100)
  ),
  "editedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "kpi_target_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "kpi_target_scope_check" CHECK (
    ("teamId" IS NULL AND "scopeKey" = 'ORG') OR
    ("teamId" IS NOT NULL AND "scopeKey" = 'TEAM:' || "teamId")
  ),
  CONSTRAINT "kpi_target_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "team"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "kpi_target_editedById_fkey" FOREIGN KEY ("editedById") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "kpi_target_public_id_key" ON "kpi_target"("public_id");
CREATE UNIQUE INDEX "kpi_target_scopeKey_period_metric_key" ON "kpi_target"("scopeKey", "period", "metric");
CREATE INDEX "kpi_target_teamId_period_idx" ON "kpi_target"("teamId", "period");
