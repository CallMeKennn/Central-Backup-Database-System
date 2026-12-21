
import { metadataPool } from "../metadata/db.js";
// Lock key cố định dành riêng cho Scheduler của System-SRM.
// Tất cả Control Plane instance phải sử dụng cùng key.
const SCHEDULER_LOCK_NAMESPACE = 20261210;
const SCHEDULER_LOCK_ID = 1;

/**
 * Thực hiện một chu kỳ xử lý các Backup Job đến hạn.
 *
 * Transaction được giữ trong suốt thời gian handler chạy.
 * Điều này giúp tránh instance khác lấy lại các Job
 * trong lúc đang tạo File Outbox.
 *
 * @param {Function} handler
 * @param {Object} options
 */
export async function withDueQueuedJobs(
  handler,
  { limit = 100 } = {},
) {
  const client = await metadataPool.connect();

  let transactionStarted = false;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    // Chỉ một Scheduler được xử lý tại một thời điểm.
    const lockResult = await client.query(
      `
      SELECT pg_try_advisory_xact_lock($1, $2) AS acquired
      `,
      [SCHEDULER_LOCK_NAMESPACE, SCHEDULER_LOCK_ID],
    );

    const acquired = lockResult.rows[0].acquired;

    if (!acquired) {
      await client.query("COMMIT");
      transactionStarted = false;

      return {
        locked: false,
        total: 0,
        result: null,
      };
    }

    // Lấy các Job đang QUEUED và đủ điều kiện dispatch.
    const jobsResult = await client.query(
      `
      SELECT
        backup_jobs.id,
        backup_jobs.connection_id,
        backup_jobs.plan_id,
        backup_jobs.batch_id,
        backup_jobs.run_date,
        backup_jobs.window_start,
        backup_jobs.window_end,
        backup_jobs.status,
        backup_jobs.backup_type,
        backup_jobs.scheduled_at,
        backup_jobs.trigger_type,
        backup_jobs.created_at,
        db_connections.environment
      FROM backup_jobs
      JOIN db_connections
        ON db_connections.id = backup_jobs.connection_id
      WHERE backup_jobs.status = 'QUEUED'
        AND NOT EXISTS (
          SELECT 1
          FROM backup_jobs AS running_job
          WHERE running_job.connection_id = backup_jobs.connection_id
            AND running_job.status = 'RUNNING'
        )
        AND (
          backup_jobs.trigger_type = 'MANUAL'
          OR (
            backup_jobs.trigger_type = 'SCHEDULED'
            AND backup_jobs.scheduled_at IS NOT NULL
            AND backup_jobs.scheduled_at <= NOW()
            AND (
              backup_jobs.batch_id IS NULL
              OR (
                backup_jobs.window_start <= NOW()
                AND backup_jobs.window_end >= NOW()
              )
            )
          )
        )
      ORDER BY
        CASE
          WHEN backup_jobs.trigger_type = 'MANUAL' THEN backup_jobs.created_at
          ELSE backup_jobs.scheduled_at
        END ASC
      LIMIT $1
      FOR UPDATE SKIP LOCKED
      `,
      [limit],
    );

    const jobs = jobsResult.rows;

    // Handler sẽ tạo File Outbox ở bước tiếp theo.
    // Transaction vẫn được giữ trong lúc handler chạy.
    const result = await handler(jobs);

    await client.query("COMMIT");
    transactionStarted = false;

    return {
      locked: true,
      total: jobs.length,
      result,
    };
  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK");
    }

    throw error;
  } finally {
    client.release();
  }
}
