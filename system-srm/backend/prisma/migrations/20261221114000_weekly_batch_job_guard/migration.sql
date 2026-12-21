CREATE UNIQUE INDEX IF NOT EXISTS "backup_jobs_batch_database_unique"
  ON "backup_jobs"("batch_id", "connection_id")
  WHERE "batch_id" IS NOT NULL;
