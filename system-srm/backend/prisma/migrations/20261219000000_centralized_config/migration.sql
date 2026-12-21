CREATE TYPE "config_environment" AS ENUM ('UAT', 'PROD');
CREATE TYPE "component_type" AS ENUM ('PLANNER', 'WORKER');
CREATE TYPE "config_action" AS ENUM ('CREATE', 'UPDATE', 'DELETE');

CREATE TABLE "storage_targets" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "environment" "config_environment" NOT NULL,
    "endpoint" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "use_ssl" BOOLEAN NOT NULL DEFAULT true,
    "bucket" TEXT NOT NULL,
    "region" TEXT NOT NULL DEFAULT 'us-east-1',
    "access_key_enc" TEXT NOT NULL,
    "secret_key_enc" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "storage_targets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "storage_targets_code_key" UNIQUE ("code")
);

CREATE TABLE "worker_agents" (
    "id" TEXT NOT NULL,
    "worker_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "environment" "config_environment" NOT NULL,
    "storage_target_id" TEXT NOT NULL,
    "queue_name" TEXT NOT NULL,
    "routing_key" TEXT NOT NULL,
    "prefetch" INTEGER NOT NULL DEFAULT 1,
    "config_version" INTEGER NOT NULL DEFAULT 1,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "worker_agents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "worker_agents_worker_id_key" UNIQUE ("worker_id"),
    CONSTRAINT "worker_agents_storage_target_id_fkey"
      FOREIGN KEY ("storage_target_id") REFERENCES "storage_targets"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "schedule_policies" (
    "id" TEXT NOT NULL,
    "component_type" "component_type" NOT NULL,
    "component_ref" TEXT NOT NULL,
    "environment" "config_environment" NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    "active_days" TEXT[] NOT NULL,
    "start_time" TEXT NOT NULL,
    "end_time" TEXT NOT NULL,
    "cron_expr" TEXT,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "schedule_policies_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "schedule_policies_component_key"
      UNIQUE ("component_type", "component_ref", "environment")
);

CREATE TABLE "config_audit_logs" (
    "id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" "config_action" NOT NULL,
    "changed_by" TEXT NOT NULL,
    "old_value_json" JSONB,
    "new_value_json" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "config_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "config_audit_logs_entity_type_entity_id_created_at_idx"
  ON "config_audit_logs" ("entity_type", "entity_id", "created_at");

ALTER TABLE "backup_jobs"
  ADD COLUMN IF NOT EXISTS "storage_target_id" TEXT,
  ADD COLUMN IF NOT EXISTS "storage_bucket" TEXT,
  ADD COLUMN IF NOT EXISTS "storage_object_key" TEXT,
  ADD COLUMN IF NOT EXISTS "storage_size_bytes" BIGINT;

ALTER TABLE "backup_jobs"
  ADD CONSTRAINT "backup_jobs_storage_target_id_fkey"
  FOREIGN KEY ("storage_target_id") REFERENCES "storage_targets"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

WITH ranked AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY connection_id
           ORDER BY started_at DESC NULLS LAST, created_at DESC
         ) AS rn
  FROM "backup_jobs"
  WHERE status = 'RUNNING'
)
UPDATE "backup_jobs" AS jobs
SET status = 'CANCELED',
    error_message = COALESCE(error_message, 'Canceled during centralized config migration: duplicate running job')
FROM ranked
WHERE jobs.id = ranked.id
  AND ranked.rn > 1;

CREATE UNIQUE INDEX "backup_jobs_one_running_per_database"
  ON "backup_jobs" ("connection_id")
  WHERE "status" = 'RUNNING';

INSERT INTO "schedule_policies"
  ("id", "component_type", "component_ref", "environment", "timezone",
   "active_days", "start_time", "end_time", "cron_expr", "is_enabled")
VALUES
  ('seed-planner-uat-global', 'PLANNER', 'global', 'UAT', 'Asia/Ho_Chi_Minh',
   ARRAY['MON','TUE','WED','THU','FRI','SAT'], '08:00', '17:30', NULL, true),
  ('seed-planner-prod-global', 'PLANNER', 'global', 'PROD', 'Asia/Ho_Chi_Minh',
   ARRAY['MON','TUE','WED','THU','FRI','SAT'], '08:00', '17:30', NULL, true),
  ('seed-worker-uat-global', 'WORKER', 'global', 'UAT', 'Asia/Ho_Chi_Minh',
   ARRAY['MON','TUE','WED','THU','FRI','SAT'], '08:00', '17:30', NULL, true),
  ('seed-worker-prod-global', 'WORKER', 'global', 'PROD', 'Asia/Ho_Chi_Minh',
   ARRAY['MON','TUE','WED','THU','FRI','SAT'], '08:00', '17:30', NULL, true)
ON CONFLICT ("component_type", "component_ref", "environment") DO NOTHING;
