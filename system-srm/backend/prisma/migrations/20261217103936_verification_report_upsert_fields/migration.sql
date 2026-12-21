ALTER TABLE "verification_reports"
ADD COLUMN IF NOT EXISTS "verification_job_id" TEXT,
ADD COLUMN IF NOT EXISTS "status" TEXT,
ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

DELETE FROM "verification_reports" AS older
USING "verification_reports" AS newer
WHERE older."backup_job_id" = newer."backup_job_id"
  AND (
    older."created_at" < newer."created_at"
    OR (older."created_at" = newer."created_at" AND older."id" < newer."id")
  );

CREATE UNIQUE INDEX IF NOT EXISTS "verification_reports_backup_job_id_key"
ON "verification_reports" ("backup_job_id");
