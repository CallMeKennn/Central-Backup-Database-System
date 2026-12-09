-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "db_engine" AS ENUM ('POSTGRESQL', 'MYSQL', 'MONGODB');

-- CreateEnum
CREATE TYPE "environment" AS ENUM ('PROD', 'UAT', 'STAGING', 'DEV');

-- CreateEnum
CREATE TYPE "runtime_type" AS ENUM ('SYSTEMD', 'CONTAINER');

-- CreateEnum
CREATE TYPE "db_status" AS ENUM ('UP', 'DOWN', 'WARNING', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "backup_status" AS ENUM ('QUEUED', 'RUNNING', 'SUCCESS', 'FAILED', 'CANCELED');

-- CreateEnum
CREATE TYPE "backup_type" AS ENUM ('FULL', 'INCREMENTAL', 'DIFFERENTIAL');

-- CreateTable
CREATE TABLE "db_connections" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "project" TEXT NOT NULL,
    "environment" "environment" NOT NULL,
    "engine" "db_engine" NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "database_name" TEXT NOT NULL,
    "runtime_type" "runtime_type" NOT NULL,
    "status" "db_status" NOT NULL DEFAULT 'UNKNOWN',
    "secret_ref" TEXT,
    "credential_ref" TEXT,
    "last_tested_at" TIMESTAMPTZ(6),
    "last_test_result" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "db_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "database_credentials" (
    "id" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "database_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "backup_jobs" (
    "id" TEXT NOT NULL,
    "connection_id" TEXT NOT NULL,
    "plan_id" TEXT,
    "status" "backup_status" NOT NULL DEFAULT 'QUEUED',
    "backup_type" "backup_type" NOT NULL DEFAULT 'FULL',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "current_step" TEXT,
    "file_path" TEXT,
    "file_size_bytes" BIGINT,
    "checksum" TEXT,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "backup_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "backup_plans" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "connection_id" TEXT NOT NULL,
    "schedule_cron" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "backup_type" "backup_type" NOT NULL DEFAULT 'FULL',
    "retention_days" INTEGER NOT NULL DEFAULT 30,
    "storage_target" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "backup_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verification_reports" (
    "id" TEXT NOT NULL,
    "backup_job_id" TEXT NOT NULL,
    "file_exists" BOOLEAN NOT NULL DEFAULT false,
    "file_size_valid" BOOLEAN NOT NULL DEFAULT false,
    "checksum_valid" BOOLEAN NOT NULL DEFAULT false,
    "restore_test" BOOLEAN NOT NULL DEFAULT false,
    "table_count_check" BOOLEAN,
    "record_count_check" BOOLEAN,
    "random_record_check" BOOLEAN,
    "details" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "db_connections_credential_ref_key" ON "db_connections"("credential_ref");

-- CreateIndex
CREATE INDEX "db_connections_environment_project_idx" ON "db_connections"("environment", "project");

-- CreateIndex
CREATE INDEX "backup_jobs_status_created_at_idx" ON "backup_jobs"("status", "created_at");

-- CreateIndex
CREATE INDEX "backup_plans_connection_id_enabled_idx" ON "backup_plans"("connection_id", "enabled");

-- CreateIndex
CREATE INDEX "verification_reports_backup_job_id_idx" ON "verification_reports"("backup_job_id");

-- AddForeignKey
ALTER TABLE "db_connections" ADD CONSTRAINT "db_connections_credential_ref_fkey" FOREIGN KEY ("credential_ref") REFERENCES "database_credentials"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backup_jobs" ADD CONSTRAINT "backup_jobs_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "db_connections"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backup_jobs" ADD CONSTRAINT "backup_jobs_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "backup_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backup_plans" ADD CONSTRAINT "backup_plans_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "db_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "verification_reports" ADD CONSTRAINT "verification_reports_backup_job_id_fkey" FOREIGN KEY ("backup_job_id") REFERENCES "backup_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Copy data created by the previous Prisma db-push schema when present.
DO $migration$
BEGIN
    IF to_regclass('public."DatabaseInstance"') IS NOT NULL THEN
        EXECUTE $sql$
            INSERT INTO "database_credentials" ("id", "ciphertext", "created_at")
            SELECT "id", "connectionStringEncrypted", "createdAt"
            FROM public."DatabaseInstance"
            WHERE "connectionStringEncrypted" IS NOT NULL;
        $sql$;
        EXECUTE $sql$
            INSERT INTO "db_connections" (
                "id", "name", "project", "environment", "engine", "host", "port",
                "database_name", "runtime_type", "status", "secret_ref",
                "credential_ref", "last_tested_at", "last_test_result",
                "created_at", "updated_at"
            )
            SELECT
                "id", "name", "project",
                "environment"::text::"environment",
                "engine"::text::"db_engine",
                "host", "port", "databaseName",
                "runtime"::text::"runtime_type",
                (CASE "status"::text
                    WHEN 'CONNECTED' THEN 'UP'
                    ELSE "status"::text
                END)::"db_status",
                "secretRef",
                CASE WHEN "connectionStringEncrypted" IS NULL THEN NULL ELSE "id" END,
                NULL, NULL, "createdAt", "updatedAt"
            FROM public."DatabaseInstance";
        $sql$;
    END IF;

    IF to_regclass('public."BackupSchedule"') IS NOT NULL THEN
        EXECUTE $sql$
            INSERT INTO "backup_plans" (
                "id", "name", "connection_id", "schedule_cron", "timezone",
                "backup_type", "retention_days", "storage_target", "enabled",
                "created_at", "updated_at"
            )
            SELECT
                "id", "name", "databaseId", "cron", 'UTC',
                "backupType"::text::"backup_type", 30, NULL, "enabled",
                "createdAt", "updatedAt"
            FROM public."BackupSchedule";
        $sql$;
    END IF;

    IF to_regclass('public."BackupJob"') IS NOT NULL THEN
        EXECUTE $sql$
            INSERT INTO "backup_jobs" (
                "id", "connection_id", "plan_id", "status", "backup_type",
                "progress", "current_step", "file_path", "file_size_bytes",
                "checksum", "started_at", "finished_at", "error_message",
                "created_at"
            )
            SELECT
                "id", "databaseId", NULL,
                "status"::text::"backup_status",
                "backupType"::text::"backup_type",
                "progress", "currentStep", "filePath", "fileSizeBytes",
                "checksum", "startedAt", "finishedAt", "errorMessage",
                "createdAt"
            FROM public."BackupJob";
        $sql$;
    END IF;

    IF to_regclass('public."VerificationReport"') IS NOT NULL THEN
        EXECUTE $sql$
            INSERT INTO "verification_reports" (
                "id", "backup_job_id", "file_exists", "file_size_valid",
                "checksum_valid", "restore_test", "table_count_check",
                "record_count_check", "random_record_check", "details",
                "created_at"
            )
            SELECT
                "id", "backupJobId", "fileExists", "fileSizeValid",
                "checksumValid", "restoreTest", "tableCountCheck",
                "recordCountCheck", "randomRecordCheck", "details",
                "createdAt"
            FROM public."VerificationReport";
        $sql$;
    END IF;
END
$migration$;
