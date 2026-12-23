import crypto from "node:crypto";

const EXCHANGE_NAME = process.env.RABBITMQ_EXCHANGE || "system_srm.backup";
const ROUTING_KEY_PREFIX =
  process.env.NOTIFICATION_ROUTING_KEY_PREFIX || "backup.job.verified";
const DEFAULT_ENV = (process.env.WORKER_ENV || "uat").trim().toLowerCase();

function normalizeEnv(env) {
  const cleaned = String(env || DEFAULT_ENV)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
  return cleaned || DEFAULT_ENV;
}

/**
 * Publish event kết quả verify (PASS hoặc FAIL) lên RabbitMQ.
 * Không làm gãy luồng chính của worker nếu publish event gặp lỗi.
 */
export async function publishBackupVerifiedEvent({
  channel,
  job,
  connection = null,
  backupResult = null,
  storageResult = null,
  verifyResult,
}) {
  const env = normalizeEnv(
    job?.environment || connection?.environment || DEFAULT_ENV,
  );
  const routingKey = `${ROUTING_KEY_PREFIX}.${env}`;
  const isPassed = Boolean(verifyResult?.passed);
  const rawVerifyStatus = String(
    verifyResult?.overallStatus || (isPassed ? "PASSED" : "FAILED"),
  ).toUpperCase();
  const verifyStatus = isPassed
    ? "PASS"
    : rawVerifyStatus === "VERIFY_ERROR"
      ? "VERIFY_ERROR"
      : "FAIL";
  const jobStatus = isPassed
    ? "SUCCESS"
    : rawVerifyStatus === "VERIFY_ERROR"
      ? "VERIFY_ERROR"
      : "FAILED";

  const jobId = job?.id ?? job?.job_id ?? job?.jobId ?? null;

  const dbName =
    connection?.databaseName ??
    connection?.database_name ??
    connection?.dbName ??
    connection?.name ??
    job?.database?.name ??
    job?.dbName ??
    "unknown";

  const dbType =
    connection?.engine ??
    connection?.dbType ??
    connection?.type ??
    backupResult?.engine ??
    job?.database?.type ??
    job?.dbType ??
    "unknown";

  const dbHost =
    connection?.host ?? connection?.dbHost ?? job?.database?.host ?? null;

  const artifactKey =
    verifyResult?.artifactKey ??
    storageResult?.objectKey ??
    backupResult?.objectKey ??
    backupResult?.artifactKey ??
    job?.artifactKey ??
    null;

  const sizeBytes =
    verifyResult?.sizeBytes ??
    backupResult?.sizeBytes ??
    backupResult?.size ??
    storageResult?.sizeBytes ??
    null;

  const checksum =
    backupResult?.checksum ?? verifyResult?.checksum ?? null;

  const eventPayload = {
    event_id: `evt_${crypto.randomUUID()}`,
    event_type: "backup.job.verified",
    verify_status: verifyStatus,
    job_status: jobStatus,
    environment: env,
    worker_id: process.env.WORKER_ID || "unknown-worker",
    job_id: jobId,
    database: {
      name: dbName,
      type: dbType,
      host: dbHost,
    },
    backup: {
      artifact_key: artifactKey,
      size_bytes: sizeBytes,
      source_size_bytes: verifyResult?.sourceSizeBytes ?? null,
      checksum,
      duration_ms: verifyResult?.durationMs ?? null,
      dump_ms: verifyResult?.dumpMs ?? null,
      checksum_ms: verifyResult?.checksumMs ?? null,
      verify_ms: verifyResult?.verifyMs ?? null,
      upload_ms: verifyResult?.uploadMs ?? null,
      total_duration_ms: verifyResult?.totalDurationMs ?? null,
      verify_message:
        verifyResult?.message ?? (isPassed ? "Verified OK" : "Verify failed"),
      error_message: isPassed
        ? null
        : verifyResult?.error ||
          verifyResult?.message ||
          "Unknown verify error",
    },
    storage_snapshot: {
      storage_target_id: storageResult?.storageTargetId ?? null,
      bucket: storageResult?.bucket ?? null,
      object_key: artifactKey,
      size_bytes: sizeBytes,
      checksum,
    },
    verified_at: new Date().toISOString(),
  };

  if (!channel) {
    console.warn(
      "[Notification Publisher] RabbitMQ channel unavailable, skip event",
      {
        jobId: eventPayload.job_id,
        verifyStatus: eventPayload.verify_status,
      },
    );
    return;
  }

  const body = Buffer.from(JSON.stringify(eventPayload), "utf8");

  return new Promise((resolve) => {
    const published = channel.publish(
      EXCHANGE_NAME,
      routingKey,
      body,
      {
        persistent: true,
        contentType: "application/json",
        messageId: eventPayload.event_id,
        type: eventPayload.event_type,
        headers: {
          environment: env,
          verify_status: eventPayload.verify_status,
        },
      },
    );

    if (!published) {
      console.warn("[Notification Publisher] RabbitMQ channel backpressure", {
        jobId: eventPayload.job_id,
        routingKey,
      });
    } else {
      console.log("[Notification Publisher] Published verify event", {
        eventId: eventPayload.event_id,
        jobId: eventPayload.job_id,
        routingKey,
        verifyStatus: eventPayload.verify_status,
      });
    }

    resolve();
  });
}
