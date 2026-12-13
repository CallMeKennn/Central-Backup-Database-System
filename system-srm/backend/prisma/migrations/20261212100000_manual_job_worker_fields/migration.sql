ALTER TABLE "backup_jobs"
ADD COLUMN "scheduled_at" TIMESTAMPTZ(6),
ADD COLUMN "trigger_type" TEXT NOT NULL DEFAULT 'MANUAL',
ADD COLUMN "worker_id" TEXT,
ADD COLUMN "execution_token" TEXT,
ADD COLUMN "lease_expires_at" TIMESTAMPTZ(6),
ADD COLUMN "attempt_count" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "backup_jobs_plan_scheduled_at_unique"
ON "backup_jobs" ("plan_id", "scheduled_at")
WHERE "trigger_type" = 'SCHEDULED'
  AND "plan_id" IS NOT NULL
  AND "scheduled_at" IS NOT NULL;
