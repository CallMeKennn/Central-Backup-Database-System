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