import { randomUUID } from "node:crypto";

const LEASE_DURATION_SECONDS = 60;

export async function claimJob(dbPool, jobId, workerId) {
  const executionToken = randomUUID();

  const result = await dbPool.query(
    `
    UPDATE backup_jobs
    SET
      status = 'RUNNING',
      worker_id = $2,
      execution_token = $3,
      lease_expires_at = NOW() + ($4 * INTERVAL '1 second'),
      attempt_count = attempt_count + 1,
      started_at = COALESCE(started_at, NOW()),
      current_step = 'CLAIMED',
      progress = 0
    WHERE id = $1
      AND (
        status = 'QUEUED'
        OR (
          status = 'RUNNING'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at <= NOW()
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM backup_jobs AS running_job
        WHERE running_job.connection_id = (
          SELECT target.connection_id
          FROM backup_jobs AS target
          WHERE target.id = $1
        )
          AND running_job.status = 'RUNNING'
          AND running_job.id <> $1
      )
    RETURNING *
    `,
    [jobId, workerId, executionToken, LEASE_DURATION_SECONDS],
  );

  if (result.rowCount > 0) {
    return {
      claimed: true,
      job: result.rows[0],
      executionToken,
    };
  }

  const existing = await dbPool.query(
    `
    SELECT id, status, worker_id, lease_expires_at
    FROM backup_jobs
    WHERE id = $1
    `,
    [jobId],
  );

  if (existing.rowCount === 0) {
    return { claimed: false, reason: "NOT_FOUND" };
  }

  const job = existing.rows[0];

  if (job.status === "RUNNING") {
    return { claimed: false, reason: "ALREADY_RUNNING" };
  }

  return { claimed: false, reason: "NOT_ELIGIBLE" };
}

export async function renewLease(dbPool, jobId, workerId, executionToken) {
  const result = await dbPool.query(
    `
    UPDATE backup_jobs
    SET lease_expires_at =
      NOW() + ($4 * INTERVAL '1 second')
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [jobId, workerId, executionToken, LEASE_DURATION_SECONDS],
  );

  return result.rowCount === 1;
}

export async function updateJobProgress(
  dbPool,
  jobId,
  workerId,
  executionToken,
  progress,
  currentStep,
) {
  const result = await dbPool.query(
    `
    UPDATE backup_jobs
    SET
      progress = $4,
      current_step = $5
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [jobId, workerId, executionToken, progress, currentStep],
  );

  return result.rowCount === 1;
}

export async function completeJob(
  dbPool,
  jobId,
  workerId,
  executionToken,
  result,
  metrics = {},
) {
  const queryResult = await dbPool.query(
    `
    UPDATE backup_jobs
    SET
      status = 'SUCCESS',
      verification_status = 'PASSED'::verification_status,
      progress = 100,
      current_step = 'COMPLETED',
      file_path = $4,
      file_size_bytes = $5,
      checksum = $6,
      source_size_bytes = COALESCE($7::bigint, source_size_bytes),
      dump_ms = COALESCE($8::integer, dump_ms),
      checksum_ms = COALESCE($9::integer, checksum_ms),
      verify_ms = COALESCE($10::integer, verify_ms),
      upload_ms = COALESCE($11::integer, upload_ms),
      total_duration_ms = COALESCE($12::integer, total_duration_ms),
      checksum_in_dump = COALESCE($13::boolean, checksum_in_dump),
      compression_config = COALESCE($14::text, compression_config),
      parallelism_config = COALESCE($15::text, parallelism_config),
      config_signature = COALESCE($16::text, config_signature),
      local_file_retained = COALESCE($17::boolean, false),
      retry_stage = NULL,
      executed_by_worker_id = $2,
      finished_at = NOW(),
      error_message = NULL,
      worker_id = NULL,
      execution_token = NULL,
      lease_expires_at = NULL
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [
      jobId,
      workerId,
      executionToken,
      result.filePath,
      result.fileSizeBytes,
      result.checksum,
      metrics.sourceSizeBytes ?? null,
      metrics.dumpMs ?? null,
      metrics.checksumMs ?? null,
      metrics.verifyMs ?? null,
      metrics.uploadMs ?? null,
      metrics.totalDurationMs ?? null,
      metrics.checksumInDump ?? null,
      metrics.compressionConfig ?? null,
      metrics.parallelismConfig ?? null,
      metrics.configSignature ?? null,
      metrics.localFileRetained ?? false,
    ],
  );

  return queryResult.rowCount === 1;
}

export async function failJob(
  dbPool,
  jobId,
  workerId,
  executionToken,
  errorMessage,
  options = {},
) {
  const result = await dbPool.query(
    `
    UPDATE backup_jobs
    SET
      status = 'FAILED',
      verification_status = COALESCE($5::verification_status, verification_status),
      current_step = COALESCE($6::text, 'FAILED'),
      error_message = $4,
      source_size_bytes = COALESCE($7::bigint, source_size_bytes),
      dump_ms = COALESCE($8::integer, dump_ms),
      checksum_ms = COALESCE($9::integer, checksum_ms),
      verify_ms = COALESCE($10::integer, verify_ms),
      upload_ms = COALESCE($11::integer, upload_ms),
      total_duration_ms = COALESCE($12::integer, total_duration_ms),
      local_file_retained = COALESCE($13::boolean, false),
      retry_stage = $14::text,
      executed_by_worker_id = $2,
      finished_at = NOW(),
      worker_id = NULL,
      execution_token = NULL,
      lease_expires_at = NULL
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [
      jobId,
      workerId,
      executionToken,
      errorMessage,
      options.verificationStatus ?? null,
      options.currentStep ?? "FAILED",
      options.sourceSizeBytes ?? null,
      options.dumpMs ?? null,
      options.checksumMs ?? null,
      options.verifyMs ?? null,
      options.uploadMs ?? null,
      options.totalDurationMs ?? null,
      options.localFileRetained ?? false,
      options.retryStage ?? null,
    ],
  );

  return result.rowCount === 1;
}

export async function requeueJobForRetry(
  dbPool,
  jobId,
  workerId,
  executionToken,
  errorMessage,
  options = {},
) {
  const result = await dbPool.query(
    `
    UPDATE backup_jobs
    SET
      status = 'QUEUED',
      verification_status = COALESCE($5::verification_status, verification_status),
      current_step = COALESCE($6::text, 'RETRY_SCHEDULED'),
      error_message = $4,
      source_size_bytes = COALESCE($7::bigint, source_size_bytes),
      dump_ms = COALESCE($8::integer, dump_ms),
      checksum_ms = COALESCE($9::integer, checksum_ms),
      verify_ms = COALESCE($10::integer, verify_ms),
      upload_ms = COALESCE($11::integer, upload_ms),
      local_file_retained = COALESCE($12::boolean, true),
      retry_stage = $13::text,
      executed_by_worker_id = $2,
      worker_id = NULL,
      execution_token = NULL,
      lease_expires_at = NULL
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [
      jobId,
      workerId,
      executionToken,
      errorMessage,
      options.verificationStatus ?? null,
      options.currentStep ?? "RETRY_SCHEDULED",
      options.sourceSizeBytes ?? null,
      options.dumpMs ?? null,
      options.checksumMs ?? null,
      options.verifyMs ?? null,
      options.uploadMs ?? null,
      options.localFileRetained ?? true,
      options.retryStage ?? null,
    ],
  );

  return result.rowCount === 1;
}

export async function saveBackupArtifact(
  dbPool,
  jobId,
  workerId,
  executionToken,
  backupResult,
  metrics = {},
) {
  const result = await dbPool.query(
    `
    UPDATE backup_jobs
    SET
      file_path = $4,
      file_size_bytes = $5,
      checksum = $6,
      source_size_bytes = COALESCE($7::bigint, source_size_bytes),
      dump_ms = COALESCE($8::integer, dump_ms),
      checksum_ms = COALESCE($9::integer, checksum_ms),
      checksum_in_dump = COALESCE($10::boolean, checksum_in_dump),
      compression_config = COALESCE($11::text, compression_config),
      parallelism_config = COALESCE($12::text, parallelism_config),
      config_signature = COALESCE($13::text, config_signature),
      local_file_retained = TRUE,
      current_step = 'BACKUP_COMPLETED',
      progress = 35
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [
      jobId,
      workerId,
      executionToken,
      backupResult.filePath,
      backupResult.fileSizeBytes,
      backupResult.checksum,
      metrics.sourceSizeBytes ?? null,
      backupResult.dumpMs ?? null,
      backupResult.checksumMs ?? null,
      backupResult.checksumInDump ?? false,
      backupResult.compressionConfig ?? null,
      backupResult.parallelismConfig ?? null,
      metrics.configSignature ?? null,
    ],
  );

  return result.rowCount === 1;
}

export async function saveJobMetrics(
  dbPool,
  jobId,
  workerId,
  executionToken,
  metrics = {},
) {
  const result = await dbPool.query(
    `
    UPDATE backup_jobs
    SET
      source_size_bytes = COALESCE($4::bigint, source_size_bytes),
      dump_ms = COALESCE($5::integer, dump_ms),
      checksum_ms = COALESCE($6::integer, checksum_ms),
      verify_ms = COALESCE($7::integer, verify_ms),
      upload_ms = COALESCE($8::integer, upload_ms),
      total_duration_ms = COALESCE($9::integer, total_duration_ms)
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [
      jobId,
      workerId,
      executionToken,
      metrics.sourceSizeBytes ?? null,
      metrics.dumpMs ?? null,
      metrics.checksumMs ?? null,
      metrics.verifyMs ?? null,
      metrics.uploadMs ?? null,
      metrics.totalDurationMs ?? null,
    ],
  );

  return result.rowCount === 1;
}

export async function updateBackupStep(
  dbPool,
  jobId,
  workerId,
  executionToken,
  currentStep,
  progress,
) {
  const result = await dbPool.query(
    `
    UPDATE backup_jobs
    SET
      current_step = $4,
      progress = $5
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [jobId, workerId, executionToken, currentStep, progress],
  );

  return result.rowCount === 1;
}

export async function updateStorageStatus(
  dbPool,
  jobId,
  workerId,
  executionToken,
  {
    status,
    storageTargetId = null,
    bucket = null,
    objectKey = null,
    sizeBytes = null,
    error = null,
  },
) {
  const result = await dbPool.query(
    `
    UPDATE backup_jobs
    SET
      storage_status = $4::varchar,
      storage_bucket = $5,
      storage_object_key = $6,
      storage_target_id = COALESCE($8, storage_target_id),
      storage_size_bytes = COALESCE($9, storage_size_bytes),
      uploaded_at = CASE
        WHEN $4::varchar = 'SUCCESS' THEN NOW()
        ELSE uploaded_at
      END,
      storage_error = $7,
      current_step = CASE
        WHEN $4::varchar = 'UPLOADING' THEN 'UPLOADING'
        WHEN $4::varchar = 'SUCCESS' THEN 'UPLOAD_COMPLETED'
        WHEN $4::varchar = 'FAILED' THEN 'UPLOAD_FAILED'
        ELSE 'UPLOAD_FAILED'
      END,
      progress = CASE
        WHEN $4::varchar = 'SUCCESS' THEN 95
        ELSE progress
      END
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [
      jobId,
      workerId,
      executionToken,
      status,
      bucket,
      objectKey,
      error,
      storageTargetId,
      sizeBytes,
    ],
  );

  return result.rowCount === 1;
}
