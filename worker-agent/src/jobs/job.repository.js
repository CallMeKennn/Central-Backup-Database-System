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
    RETURNING *
    `,
    [jobId, workerId, executionToken, LEASE_DURATION_SECONDS]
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
    [jobId]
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

export async function renewLease(
  dbPool,
  jobId,
  workerId,
  executionToken
) {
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
    [jobId, workerId, executionToken, LEASE_DURATION_SECONDS]
  );

  return result.rowCount === 1;
}

export async function updateJobProgress(
  dbPool,
  jobId,
  workerId,
  executionToken,
  progress,
  currentStep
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
    [
      jobId,
      workerId,
      executionToken,
      progress,
      currentStep,
    ]
  );

  return result.rowCount === 1;
}

export async function completeJob(
  dbPool,
  jobId,
  workerId,
  executionToken,
  result
) {
  const queryResult = await dbPool.query(
    `
    UPDATE backup_jobs
    SET
      status = 'SUCCESS',
      progress = 100,
      current_step = 'COMPLETED',
      file_path = $4,
      file_size_bytes = $5,
      checksum = $6,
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
    ]
  );

  return queryResult.rowCount === 1;
}

export async function failJob(
  dbPool,
  jobId,
  workerId,
  executionToken,
  errorMessage
) {
  const result = await dbPool.query(
    `
    UPDATE backup_jobs
    SET
      status = 'FAILED',
      current_step = 'FAILED',
      error_message = $4,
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
    ]
  );

  return result.rowCount === 1;
}