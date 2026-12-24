import { withDueQueuedJobs } from "./scheduler.repository.js";
import { createBackupJobOutbox } from "../dispatcher/outbox/outbox.service.js";
import { metadataPool } from "../metadata/db.js";

async function ensureDueBatchJobs() {
  await metadataPool.query(
    `
    UPDATE backup_jobs jobs
    SET status = 'QUEUED', updated_at = NOW(), scheduled_at = COALESCE(jobs.scheduled_at, batches.window_start)
    FROM backup_batches batches
    WHERE jobs.batch_id = batches.id
      AND jobs.status = 'PENDING'
      AND batches.status IN ('READY', 'RUNNING')
      AND batches.window_start <= NOW()
      AND batches.window_end >= NOW()
    `,
  );

  const result = await metadataPool.query(
    `
    WITH due_batches AS (
      SELECT id
      FROM backup_batches
      WHERE status IN ('READY', 'RUNNING')
        AND window_start <= NOW()
        AND window_end >= NOW()
    ),
    due_items AS (
      SELECT
        items.id AS item_id,
        items.batch_id,
        items.database_id,
        items.backup_type,
        items.estimated_dump_ms,
        items.estimated_checksum_ms,
        items.estimated_verify_ms,
        items.estimated_upload_ms,
        items.estimated_total_ms,
        items.estimated_min_ms,
        items.estimated_max_ms,
        items.estimate_confidence,
        items.estimate_source,
        batch.run_date,
        batch.window_start,
        batch.window_end
      FROM backup_batch_items items
      JOIN backup_batches batch ON batch.id = items.batch_id
      JOIN due_batches due ON due.id = batch.id
      WHERE items.status = 'QUEUED'
    )
    INSERT INTO backup_jobs (
      id, connection_id, batch_id, run_date, window_start, window_end,
      status, backup_type, verification_status, trigger_type,
      estimated_dump_ms, estimated_checksum_ms, estimated_verify_ms,
      estimated_upload_ms, estimated_total_ms, estimated_min_ms,
      estimated_max_ms, estimate_confidence, estimate_source,
      scheduled_at, progress, created_at
    )
    SELECT
      'batch-' || item_id,
      database_id,
      batch_id,
      run_date,
      window_start,
      window_end,
      'QUEUED',
      backup_type,
      'PENDING',
      'SCHEDULED',
      estimated_dump_ms,
      estimated_checksum_ms,
      estimated_verify_ms,
      estimated_upload_ms,
      estimated_total_ms,
      estimated_min_ms,
      estimated_max_ms,
      estimate_confidence,
      estimate_source,
      window_start,
      0,
      NOW()
    FROM due_items
    ON CONFLICT (batch_id, connection_id) WHERE batch_id IS NOT NULL
    DO NOTHING
    `,
  );

  await metadataPool.query(
    `
    UPDATE backup_batches
    SET status = 'RUNNING', updated_at = NOW()
    WHERE status = 'READY'
      AND window_start <= NOW()
      AND window_end >= NOW()
    `,
  );

  return result.rowCount;
}

export async function runSchedulerOnce() {
  const batchJobsCreated = await ensureDueBatchJobs();
  const result = await withDueQueuedJobs(async (jobs) => {
    let createdCount = 0;
    let existingCount = 0;
    let failedCount = 0;

    for (const job of jobs) {
      try {
        const result = await createBackupJobOutbox(job);

        if (result.created) {
          createdCount++;
        } else {
          existingCount++;
        }
      } catch (error) {
        failedCount++;

        console.error("[Scheduler] Failed to create Outbox", {
          jobId: job.id,
          error: error.message,
        });

        // Không nuốt lỗi: transaction phải rollback
        // nếu có Job không thể tạo Outbox.
        throw error;
      }
    }

    return {
      totalJobs: jobs.length,
      createdCount,
      existingCount,
      failedCount,
    };
  });

  console.log("[Scheduler] Cycle completed", {
    batchJobsCreated,
    ...result,
  });

  return result;
}
