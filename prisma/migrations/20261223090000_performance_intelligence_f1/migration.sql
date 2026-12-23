-- PERFORMANCE-INTELLIGENCE-F1 additive migration.
-- Preserves all existing KPI, notification and Team data.

CREATE TYPE "KpiTargetCadence" AS ENUM ('MONTHLY', 'WEEKLY');

ALTER TABLE "kpi_objective"
  ADD COLUMN "description" TEXT;

ALTER TABLE "kpi_target"
  ALTER COLUMN "period" TYPE VARCHAR(8);

ALTER TABLE "kpi_target"
  ADD COLUMN "cadence" "KpiTargetCadence" NOT NULL DEFAULT 'MONTHLY';

ALTER TABLE "kpi_target"
  DROP CONSTRAINT "kpi_target_period_check";

ALTER TABLE "kpi_target"
  ADD CONSTRAINT "kpi_target_period_cadence_check" CHECK (
    ("cadence" = 'MONTHLY' AND "period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
    OR ("cadence" = 'WEEKLY' AND "period" ~ '^[0-9]{4}-W(0[1-9]|[1-4][0-9]|5[0-3])$')
  );

DROP INDEX "kpi_target_scopeKey_period_metric_key";

CREATE UNIQUE INDEX "kpi_target_scopeKey_cadence_period_metric_key"
  ON "kpi_target"("scopeKey", "cadence", "period", "metric");

ALTER TABLE "notification"
  ADD COLUMN "dedupe_key" TEXT;

CREATE UNIQUE INDEX "notification_dedupe_key_key" ON "notification"("dedupe_key");

CREATE TABLE "team_risk_episode" (
  "id" TEXT NOT NULL,
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "teamId" TEXT NOT NULL,
  "active_episode_key" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastEvaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastOverdueTasks" INTEGER NOT NULL DEFAULT 0,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "resolvedAt" TIMESTAMP(3),

  CONSTRAINT "team_risk_episode_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "team_risk_episode_lastOverdueTasks_check" CHECK ("lastOverdueTasks" >= 0),
  CONSTRAINT "team_risk_episode_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "team"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "team_risk_episode_public_id_key" ON "team_risk_episode"("public_id");
CREATE UNIQUE INDEX "team_risk_episode_active_episode_key_key" ON "team_risk_episode"("active_episode_key");
CREATE INDEX "team_risk_episode_teamId_active_idx" ON "team_risk_episode"("teamId", "active");
CREATE INDEX "team_risk_episode_active_lastEvaluatedAt_idx" ON "team_risk_episode"("active", "lastEvaluatedAt");
