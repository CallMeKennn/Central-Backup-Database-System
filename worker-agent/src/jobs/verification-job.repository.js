import { randomUUID } from "node:crypto";
export async function createVerificationJob(
  dbPool,
  backupJobId,
  workerId,
  executionToken,
) {
  const id = randomUUID();

  const result = await dbPool.query(
    `
    INSERT INTO verification_jobs (
      id,
      backup_job_id,
      status,
      progress,
      current_step,
      worker_id,
      execution_token,
      lease_expires_at
    )
    SELECT
      $1,
      id,
      'RUNNING',
      0,
      'STARTED',
      $3::text,
      $4,
      lease_expires_at
    FROM backup_jobs
    WHERE id = $2
      AND status = 'RUNNING'
      AND worker_id = $3::text
      AND execution_token = $4
      AND lease_expires_at > NOW()
    ON CONFLICT (backup_job_id)
    DO UPDATE SET
      status = 'RUNNING',
      progress = 0,
      current_step = 'STARTED',
      worker_id = EXCLUDED.worker_id,
      execution_token = EXCLUDED.execution_token,
      lease_expires_at = EXCLUDED.lease_expires_at,
      started_at = NOW(),
      finished_at = NULL,
      error_message = NULL,
      updated_at = NOW()
    RETURNING *
    `,
    [id, backupJobId, workerId, executionToken],
  );

  if (!result.rows[0]) {
    throw new Error(
      `Cannot create Verification Job for Backup Job ${backupJobId}`,
    );
  }

  return result.rows[0];
}

export async function renewVerificationLease(
  dbPool,
  verificationJobId,
  workerId,
  executionToken,
) {
  const result = await dbPool.query(
    `
    UPDATE verification_jobs AS v
    SET
      lease_expires_at = b.lease_expires_at,
      updated_at = NOW()
    FROM backup_jobs AS b
    WHERE v.id = $1
      AND v.backup_job_id = b.id
      AND v.worker_id = $2
      AND v.execution_token = $3
      AND v.status = 'RUNNING'
      AND b.worker_id = $2
      AND b.execution_token = $3
      AND b.status = 'RUNNING'
      AND b.lease_expires_at > NOW()
    RETURNING v.id
    `,
    [verificationJobId, workerId, executionToken],
  );

  return result.rowCount === 1;
}

export async function updateVerificationStep(
  dbPool,
  verificationJobId,
  workerId,
  executionToken,
  currentStep,
  progress,
) {
  const result = await dbPool.query(
    `
    UPDATE verification_jobs
    SET
      current_step = $4,
      progress = $5,
      updated_at = NOW()
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [verificationJobId, workerId, executionToken, currentStep, progress],
  );

  return result.rowCount === 1;
}

export async function completeVerificationJob(
  dbPool,
  verificationJobId,
  workerId,
  executionToken,
) {
  const result = await dbPool.query(
    `
    UPDATE verification_jobs
    SET
      status = 'SUCCESS',
      progress = 100,
      current_step = 'COMPLETED',
      finished_at = NOW(),
      worker_id = NULL,
      execution_token = NULL,
      lease_expires_at = NULL,
      error_message = NULL,
      updated_at = NOW()
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [verificationJobId, workerId, executionToken],
  );

  return result.rowCount === 1;
}

export async function failVerificationJob(
  dbPool,
  verificationJobId,
  workerId,
  executionToken,
  errorMessage,
  status = "FAILED",
) {
  const step = status === "VERIFY_ERROR" ? "VERIFY_ERROR" : "FAILED";
  const result = await dbPool.query(
    `
    UPDATE verification_jobs
    SET
      status = $5::text,
      current_step = $6::text,
      error_message = $4,
      finished_at = NOW(),
      worker_id = NULL,
      execution_token = NULL,
      lease_expires_at = NULL,
      updated_at = NOW()
    WHERE id = $1
      AND worker_id = $2
      AND execution_token = $3
      AND status = 'RUNNING'
      AND lease_expires_at > NOW()
    RETURNING id
    `,
    [verificationJobId, workerId, executionToken, errorMessage, status, step],
  );

  return result.rowCount === 1;
}
