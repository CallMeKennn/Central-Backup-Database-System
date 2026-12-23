-- Additive-only migration for Task 7:
-- Keeps all manually-created DBeaver columns/tables intact (verification_jobs,
-- backup_jobs.storage_status, storage_error, uploaded_at, etc.).

ALTER TYPE "verification_status" ADD VALUE IF NOT EXISTS 'VERIFY_ERROR';

ALTER TABLE "backup_jobs"
  ADD COLUMN IF NOT EXISTS "source_size_bytes" BIGINT,
  ADD COLUMN IF NOT EXISTS "dump_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "checksum_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "verify_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "upload_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "total_duration_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "checksum_in_dump" BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS "compression_config" TEXT,
  ADD COLUMN IF NOT EXISTS "parallelism_config" TEXT,
  ADD COLUMN IF NOT EXISTS "config_signature" TEXT,
  ADD COLUMN IF NOT EXISTS "estimated_dump_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_checksum_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_verify_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_upload_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_total_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_min_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_max_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimate_confidence" TEXT,
  ADD COLUMN IF NOT EXISTS "estimate_source" TEXT,
  ADD COLUMN IF NOT EXISTS "local_file_retained" BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS "retry_stage" TEXT,
  ADD COLUMN IF NOT EXISTS "executed_by_worker_id" TEXT;

CREATE INDEX IF NOT EXISTS "backup_jobs_estimator_lookup_idx"
  ON "backup_jobs" ("connection_id", "backup_type", "status", "config_signature", "finished_at" DESC);
CREATE INDEX IF NOT EXISTS "backup_jobs_estimator_worker_idx"
  ON "backup_jobs" ("executed_by_worker_id", "status", "config_signature", "finished_at" DESC);

ALTER TABLE "backup_duration_estimates"
  ADD COLUMN IF NOT EXISTS "estimated_dump_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_checksum_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_verify_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_upload_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_total_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_min_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_max_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "confidence" TEXT DEFAULT 'LOW',
  ADD COLUMN IF NOT EXISTS "sample_count" INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "config_signature" TEXT;

ALTER TABLE "backup_batch_items"
  ADD COLUMN IF NOT EXISTS "estimated_dump_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_checksum_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_upload_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_total_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_min_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_max_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimate_confidence" TEXT,
  ADD COLUMN IF NOT EXISTS "estimate_source" TEXT;
