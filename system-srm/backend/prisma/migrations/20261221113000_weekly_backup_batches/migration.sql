ALTER TYPE "backup_status" ADD VALUE IF NOT EXISTS 'SKIPPED';

CREATE TYPE "backup_batch_status" AS ENUM (
  'PLANNED',
  'READY',
  'RUNNING',
  'COMPLETED',
  'SKIPPED',
  'FAILED'
);

CREATE TYPE "telegram_notification_type" AS ENUM (
  'PLAN_REPORT',
  'REMINDER',
  'DAILY_SUMMARY'
);

CREATE TYPE "verification_status" AS ENUM (
  'PENDING',
  'PASSED',
  'FAILED',
  'SKIPPED'
);

ALTER TABLE "backup_jobs"
  ADD COLUMN IF NOT EXISTS "batch_id" TEXT,
  ADD COLUMN IF NOT EXISTS "run_date" DATE,
  ADD COLUMN IF NOT EXISTS "window_start" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "window_end" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "verification_status" "verification_status"
    NOT NULL DEFAULT 'PENDING';

CREATE TABLE "weekly_backup_policies" (
  "id" TEXT NOT NULL,
  "environment" "config_environment" NOT NULL,
  "timezone" TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  "monday_skip_incremental" BOOLEAN NOT NULL DEFAULT true,
  "plan_start_time" TEXT NOT NULL DEFAULT '08:30',
  "plan_end_time" TEXT NOT NULL DEFAULT '15:00',
  "report_time" TEXT NOT NULL DEFAULT '16:00',
  "reminder_time" TEXT NOT NULL DEFAULT '23:00',
  "saturday_plan_end_time" TEXT NOT NULL DEFAULT '10:00',
  "saturday_report_time" TEXT NOT NULL DEFAULT '11:00',
  "execution_start_time" TEXT NOT NULL DEFAULT '00:00',
  "weekday_execution_end" TEXT NOT NULL DEFAULT '07:00',
  "sunday_execution_end" TEXT NOT NULL DEFAULT '23:59',
  "reminder_enabled" BOOLEAN NOT NULL DEFAULT true,
  "daily_summary_enabled" BOOLEAN NOT NULL DEFAULT true,
  "worker_count_override" INTEGER,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "weekly_backup_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "weekly_backup_policies_environment_key" UNIQUE ("environment")
);

CREATE TABLE "backup_duration_estimates" (
  "id" TEXT NOT NULL,
  "database_id" TEXT NOT NULL,
  "backup_type" "backup_type" NOT NULL,
  "backup_duration_ms" INTEGER NOT NULL,
  "verify_duration_ms" INTEGER NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'HISTORY',
  "is_override" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "backup_duration_estimates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "backup_duration_estimates_database_id_fkey"
    FOREIGN KEY ("database_id") REFERENCES "db_connections"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "backup_duration_estimates_database_id_backup_type_key"
    UNIQUE ("database_id", "backup_type")
);

CREATE INDEX "backup_duration_estimates_backup_type_idx"
  ON "backup_duration_estimates"("backup_type");

CREATE TABLE "backup_batches" (
  "id" TEXT NOT NULL,
  "environment" "config_environment" NOT NULL,
  "run_date" DATE NOT NULL,
  "backup_type" "backup_type" NOT NULL,
  "status" "backup_batch_status" NOT NULL DEFAULT 'PLANNED',
  "window_start" TIMESTAMPTZ(6) NOT NULL,
  "window_end" TIMESTAMPTZ(6) NOT NULL,
  "is_override" BOOLEAN NOT NULL DEFAULT false,
  "override_reason" TEXT,
  "plan_sent_at" TIMESTAMPTZ(6),
  "reminder_sent_at" TIMESTAMPTZ(6),
  "summary_sent_at" TIMESTAMPTZ(6),
  "created_by" TEXT NOT NULL DEFAULT 'planner',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "backup_batches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "backup_batches_environment_run_date_backup_type_key"
    UNIQUE ("environment", "run_date", "backup_type")
);

CREATE INDEX "backup_batches_run_date_backup_type_status_idx"
  ON "backup_batches"("run_date", "backup_type", "status");

CREATE TABLE "backup_batch_items" (
  "id" TEXT NOT NULL,
  "batch_id" TEXT NOT NULL,
  "database_id" TEXT NOT NULL,
  "backup_type" "backup_type" NOT NULL,
  "storage_target_id" TEXT,
  "storage_bucket" TEXT,
  "status" "backup_status" NOT NULL DEFAULT 'QUEUED',
  "estimated_backup_ms" INTEGER NOT NULL DEFAULT 0,
  "estimated_verify_ms" INTEGER NOT NULL DEFAULT 0,
  "actual_duration_ms" INTEGER,
  "verification_status" "verification_status" NOT NULL DEFAULT 'PENDING',
  "skip_reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "backup_batch_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "backup_batch_items_batch_id_database_id_key"
    UNIQUE ("batch_id", "database_id"),
  CONSTRAINT "backup_batch_items_batch_id_fkey"
    FOREIGN KEY ("batch_id") REFERENCES "backup_batches"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "backup_batch_items_database_id_fkey"
    FOREIGN KEY ("database_id") REFERENCES "db_connections"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "backup_batch_items_database_id_status_idx"
  ON "backup_batch_items"("database_id", "status");

ALTER TABLE "backup_jobs"
  ADD CONSTRAINT "backup_jobs_batch_id_fkey"
  FOREIGN KEY ("batch_id") REFERENCES "backup_batches"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "backup_jobs_run_date_batch_id_idx"
  ON "backup_jobs"("run_date", "batch_id");

CREATE TABLE "telegram_notifications" (
  "id" TEXT NOT NULL,
  "environment" "config_environment" NOT NULL,
  "notification_type" "telegram_notification_type" NOT NULL,
  "run_date" DATE NOT NULL,
  "payload_hash" TEXT NOT NULL,
  "telegram_message_id" TEXT,
  "sent_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "telegram_notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "telegram_notifications_environment_notification_type_run_date_payload_hash_key"
    UNIQUE ("environment", "notification_type", "run_date", "payload_hash")
);

CREATE INDEX "telegram_notifications_environment_notification_type_run_date_idx"
  ON "telegram_notifications"("environment", "notification_type", "run_date");

INSERT INTO "weekly_backup_policies"
  ("id", "environment", "timezone", "monday_skip_incremental",
   "plan_start_time", "plan_end_time", "report_time", "reminder_time",
   "saturday_plan_end_time", "saturday_report_time",
   "execution_start_time", "weekday_execution_end", "sunday_execution_end",
   "reminder_enabled", "daily_summary_enabled")
VALUES
  ('seed-weekly-policy-uat', 'UAT', 'Asia/Ho_Chi_Minh', true,
   '08:30', '15:00', '16:00', '23:00',
   '10:00', '11:00',
   '00:00', '07:00', '23:59',
   true, true),
  ('seed-weekly-policy-prod', 'PROD', 'Asia/Ho_Chi_Minh', true,
   '08:30', '15:00', '16:00', '23:00',
   '10:00', '11:00',
   '00:00', '07:00', '23:59',
   true, true)
ON CONFLICT ("environment") DO NOTHING;

