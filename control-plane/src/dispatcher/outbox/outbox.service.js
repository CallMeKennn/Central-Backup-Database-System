import {
  ensureOutboxDirectories,
  findOutboxMessage,
  writePendingMessage,
} from "./outbox.repository.js";

/**
 * Chuyển Backup Job thành Outbox Message.
 */
function buildBackupJobMessage(job) {
  if (!job?.id) {
    throw new Error("Backup Job is missing id");
  }

  if (!job.connection_id) {
    throw new Error(
      `Backup Job ${job.id} is missing connection_id`,
    );
  }

  return {
    message_id: `backup-job-${job.id}`,
    message_type: "BACKUP_JOB_REQUESTED",
    schema_version: 1,

    job: {
      id: job.id,
      connection_id: job.connection_id,
      plan_id: job.plan_id ?? null,
      batch_id: job.batch_id ?? null,
      run_date: job.run_date
        ? new Date(job.run_date).toISOString().slice(0, 10)
        : null,
      window_start: job.window_start
        ? new Date(job.window_start).toISOString()
        : null,
      window_end: job.window_end
        ? new Date(job.window_end).toISOString()
        : null,
      backup_type: job.backup_type ?? "FULL",
      trigger_type: job.trigger_type,
      scheduled_at: job.scheduled_at
        ? new Date(job.scheduled_at).toISOString()
        : null,
    },

    created_at: new Date().toISOString(),
  };
}

/**
 * Khởi tạo Outbox.
 */
export async function initializeOutbox() {
  await ensureOutboxDirectories();

  console.log("[Outbox] Directories initialized");
}

/**
 * Lưu Backup Job vào File Outbox.
 */
export async function createBackupJobOutbox(job) {
  const existing = await findOutboxMessage(job.id);

  if (existing.exists) {
    console.log("[Outbox] Message already exists", {
      jobId: job.id,
      state: existing.state,
    });

    return {
      created: false,
      jobId: job.id,
      state: existing.state,
      filePath: existing.filePath,
    };
  }

  const message = buildBackupJobMessage(job);

  const result = await writePendingMessage(
    job.id,
    message,
  );

  if (result.created) {
    console.log("[Outbox] Message created", {
      jobId: job.id,
      filePath: result.filePath,
    });
  }

  return result;
}