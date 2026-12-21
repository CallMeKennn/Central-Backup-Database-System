ALTER TABLE "schedule_policies"
  ADD COLUMN IF NOT EXISTS "name" TEXT NOT NULL DEFAULT 'Chính sách mặc định',
  ADD COLUMN IF NOT EXISTS "monday_skip_incremental" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "plan_start_time" TEXT NOT NULL DEFAULT '08:30',
  ADD COLUMN IF NOT EXISTS "plan_end_time" TEXT NOT NULL DEFAULT '15:00',
  ADD COLUMN IF NOT EXISTS "report_time" TEXT NOT NULL DEFAULT '16:00',
  ADD COLUMN IF NOT EXISTS "reminder_time" TEXT NOT NULL DEFAULT '23:00',
  ADD COLUMN IF NOT EXISTS "saturday_plan_end_time" TEXT NOT NULL DEFAULT '10:00',
  ADD COLUMN IF NOT EXISTS "saturday_report_time" TEXT NOT NULL DEFAULT '11:00',
  ADD COLUMN IF NOT EXISTS "weekday_execution_end" TEXT NOT NULL DEFAULT '07:00',
  ADD COLUMN IF NOT EXISTS "sunday_execution_end" TEXT NOT NULL DEFAULT '23:59',
  ADD COLUMN IF NOT EXISTS "sunday_full_backup" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "sunday_full_day_window" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "reminder_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "daily_summary_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "worker_count_override" INTEGER;

ALTER TABLE "schedule_policies"
  ALTER COLUMN "active_days" SET DEFAULT ARRAY[]::TEXT[];

CREATE TABLE IF NOT EXISTS "schedule_policy_databases" (
  "policy_id" TEXT NOT NULL,
  "database_id" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "schedule_policy_databases_pkey" PRIMARY KEY ("policy_id", "database_id"),
  CONSTRAINT "schedule_policy_databases_policy_id_fkey"
    FOREIGN KEY ("policy_id") REFERENCES "schedule_policies"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "schedule_policy_databases_database_id_fkey"
    FOREIGN KEY ("database_id") REFERENCES "db_connections"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "schedule_policy_databases_database_id_idx"
  ON "schedule_policy_databases"("database_id");

ALTER TABLE "backup_batches"
  ADD COLUMN IF NOT EXISTS "policy_id" TEXT;

ALTER TABLE "backup_batches"
  DROP CONSTRAINT IF EXISTS "backup_batches_policy_id_fkey";

ALTER TABLE "backup_batches"
  ADD CONSTRAINT "backup_batches_policy_id_fkey"
  FOREIGN KEY ("policy_id") REFERENCES "schedule_policies"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "backup_batches"
  DROP CONSTRAINT IF EXISTS "backup_batches_environment_run_date_backup_type_key";

CREATE UNIQUE INDEX IF NOT EXISTS "backup_batches_policy_run_date_type_unique"
  ON "backup_batches"("policy_id", "run_date", "backup_type")
  WHERE "policy_id" IS NOT NULL;

ALTER TABLE "schedule_policies"
  DROP CONSTRAINT IF EXISTS "schedule_policies_component_key";

UPDATE "schedule_policies"
SET "name" = CASE
  WHEN "name" = 'Chính sách mặc định'
  THEN 'Chính sách ' || "environment" || ' - ' || "component_type"::text || ' - ' || "component_ref"
  ELSE "name"
END;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'schedule_policies_name_environment_key'
  ) THEN
    ALTER TABLE "schedule_policies"
      ADD CONSTRAINT "schedule_policies_name_environment_key"
      UNIQUE ("name", "environment");
  END IF;
END $$;

INSERT INTO "schedule_policy_databases" ("policy_id", "database_id")
SELECT policy.id, db.id
FROM "schedule_policies" policy
CROSS JOIN "db_connections" db
WHERE policy."environment"::text = db."environment"::text
  AND db."environment"::text IN ('UAT', 'PROD')
ON CONFLICT ("policy_id", "database_id") DO NOTHING;

UPDATE "backup_batches" batch
SET "policy_id" = policy.id
FROM "schedule_policies" policy
WHERE batch."policy_id" IS NULL
  AND batch."environment" = policy."environment"
  AND policy."is_enabled" = true;
