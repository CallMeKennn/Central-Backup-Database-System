ALTER TYPE "backup_status" ADD VALUE IF NOT EXISTS 'PENDING';

ALTER TABLE "schedule_policies"
  ADD COLUMN IF NOT EXISTS "same_day_execution" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "backup_batches"
  ADD COLUMN IF NOT EXISTS "plan_date" DATE;

UPDATE "backup_batches"
SET "plan_date" = "run_date"
WHERE "plan_date" IS NULL;

CREATE INDEX IF NOT EXISTS "backup_batches_plan_date_idx"
  ON "backup_batches"("plan_date", "environment", "status");
