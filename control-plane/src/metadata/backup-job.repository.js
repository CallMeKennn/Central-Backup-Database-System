import { metadataPool } from "./db.js";

export async function createManualBackupJob({
  jobId,
  connectionId,
  backupType,
}) {
  const running = await metadataPool.query(
    `SELECT 1 FROM backup_jobs WHERE connection_id = $1 AND status = 'RUNNING' LIMIT 1`,
    [connectionId],
  );
  if (running.rowCount > 0) {
    const error = new Error(
      `A backup job is already RUNNING for database ${connectionId}.`,
    );
    error.code = "BACKUP_JOB_CONFLICT";
    throw error;
  }
  const insertResult = await metadataPool.query(
    `
    INSERT INTO backup_jobs (
      id,
      connection_id,
      status,
      backup_type,
      trigger_type,
      scheduled_at,
      progress,
      created_at
    )
    VALUES (
      $1,
      $2,
      'QUEUED',
      $3::backup_type,
      'MANUAL',
      NULL,
      0,
      NOW()
    )
    ON CONFLICT (id) DO NOTHING
    RETURNING
      id,
      connection_id,
      plan_id,
      status,
      backup_type,
      trigger_type,
      scheduled_at,
      progress,
      created_at
    `,
    [jobId, connectionId, backupType],
  );

  if (insertResult.rowCount === 1) {
    return {
      created: true,
      job: insertResult.rows[0],
    };
  }

  const existingResult = await metadataPool.query(
    `
    SELECT
      id,
      connection_id,
      plan_id,
      status,
      backup_type,
      trigger_type,
      scheduled_at,
      progress,
      created_at
    FROM backup_jobs
    WHERE id = $1
    `,
    [jobId],
  );

  const existing = existingResult.rows[0];

  if (!existing) {
    throw new Error(`Backup job was not created: ${jobId}`);
  }

  if (
    existing.connection_id !== connectionId ||
    existing.backup_type !== backupType
  ) {
    const error = new Error(
      `Backup job ${jobId} already exists with different data`,
    );
    error.code = "BACKUP_JOB_CONFLICT";
    throw error;
  }

  return {
    created: false,
    job: existing,
  };
}
