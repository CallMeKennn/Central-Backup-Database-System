import "dotenv/config";
import path from "node:path";
import os from "node:os";

function required(name) {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }

  return value;
}

function positiveInteger(name, defaultValue) {
  const value = Number(process.env[name] ?? defaultValue);

  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid environment variable: ${name}`);
  }

  return value;
}

function nonNegativeInteger(name, defaultValue) {
  const value = Number(process.env[name] ?? defaultValue);

  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid environment variable: ${name}`);
  }

  return value;
}

const queue = required("RABBITMQ_QUEUE");
const backupOutputDir =
  process.env.BACKUP_OUTPUT_DIR || path.join(os.tmpdir(), "system-srm-backups");
const maxConcurrency = positiveInteger("WORKER_MAX_CONCURRENCY", 1);

export const workerConfig = {
  id: required("WORKER_ID"),
  name: required("WORKER_NAME"),

  backup: {
    outputDir: backupOutputDir,
    maxConcurrency,
  },

  performance: {
    maxConcurrency,
    // PostgreSQL: 'auto' detects pg_dump/pg_restore >= 16 + zstd build support, else falls back to '1'.
    pgCompress: process.env.PG_COMPRESS || "auto",
    pgRestoreJobs: positiveInteger("PG_RESTORE_JOBS", 2),
    // MongoDB: parallelism tuning for mongodump / mongorestore
    mongoParallelCollections: positiveInteger("MONGO_PARALLEL_COLLECTIONS", 4),
    mongoInsertionWorkers: positiveInteger("MONGO_INSERTION_WORKERS", 2),
    // MinIO multipart upload tuning (minimum part size per S3 spec is 5 MiB)
    minioPartSizeBytes: Math.max(5, positiveInteger("MINIO_PART_SIZE_MB", 16)) * 1024 * 1024,
    minioQueueSize: positiveInteger("MINIO_QUEUE_SIZE", 4),
    // In-process retry policy for MinIO upload failures before falling back to RabbitMQ retry queue
    uploadRetryCount: nonNegativeInteger("UPLOAD_RETRY_COUNT", 3),
    uploadRetryDelayMs: positiveInteger("UPLOAD_RETRY_DELAY_MS", 5_000),
  },

  // Optional separate verify server URIs (currently unset by default: worker uses source server for verify)
  verifyConnections: {
    POSTGRESQL: process.env.VERIFY_POSTGRES_URI || null,
    MYSQL: process.env.VERIFY_MYSQL_URI || null,
    MONGODB: process.env.VERIFY_MONGODB_URI || null,
  },

  rabbitmq: {
    host: required("RABBITMQ_HOST"),
    port: positiveInteger("RABBITMQ_PORT", 5672),
    username: required("RABBITMQ_USERNAME"),
    password: required("RABBITMQ_PASSWORD"),
    vhost: required("RABBITMQ_VHOST"),

    // Main Queue
    exchange: process.env.RABBITMQ_EXCHANGE || "system_srm.backup",
    routingKey: process.env.RABBITMQ_ROUTING_KEY || "backup.job.requested",
    queue,
    // At most 1 job runs concurrently per worker by default (user requirement #6).
    prefetch: Math.min(positiveInteger("RABBITMQ_PREFETCH", 1), maxConcurrency),

    // Retry Queue
    retryQueue: process.env.RABBITMQ_RETRY_QUEUE || `${queue}.retry`,
    retryDelayMs: positiveInteger("RABBITMQ_RETRY_DELAY_MS", 60_000),
    maxRetries: positiveInteger("RABBITMQ_MAX_RETRIES", 3),

    // Dead Letter Queue
    dlqQueue: process.env.RABBITMQ_DLQ_QUEUE || `${queue}.dlq`,
    backup: {
      outputDir: backupOutputDir,
    },
  },

  database: {
    host: required("DATABASE_HOST"),
    port: positiveInteger("DATABASE_PORT", 5432),
    database: required("DATABASE_NAME"),
    user: required("DATABASE_USER"),
    password: required("DATABASE_PASSWORD"),
  },
};

export function buildConfigSignature(engine) {
  const normalized = String(engine || "").trim().toUpperCase();
  const perf = workerConfig.performance;
  if (normalized === "POSTGRESQL") {
    return `pg:compress=${perf.pgCompress}:jobs=${perf.pgRestoreJobs}`;
  }
  if (normalized === "MONGODB") {
    return `mongo:par=${perf.mongoParallelCollections}:ins=${perf.mongoInsertionWorkers}`;
  }
  if (normalized === "MYSQL") {
    return `mysql:inline_hash=1:stream_filter=1`;
  }
  return `default`;
}
