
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
        id,
        connection_id,
        plan_id,
        status,
        backup_type,
        scheduled_at,
        trigger_type,
        created_at
      FROM backup_jobs
      WHERE status = 'QUEUED'
        AND (
          trigger_type = 'MANUAL'
          OR (
            trigger_type = 'SCHEDULED'
            AND scheduled_at IS NOT NULL
            AND scheduled_at <= NOW()
          )
        )
      ORDER BY
        CASE
          WHEN trigger_type = 'MANUAL' THEN created_at
          ELSE scheduled_at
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
