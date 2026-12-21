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

const queue = required("RABBITMQ_QUEUE");

export const workerConfig = {
  id: required("WORKER_ID"),
  name: required("WORKER_NAME"),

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
    prefetch: positiveInteger("RABBITMQ_PREFETCH", 1),

    // Retry Queue
    retryQueue: process.env.RABBITMQ_RETRY_QUEUE || `${queue}.retry`,
    retryDelayMs: positiveInteger("RABBITMQ_RETRY_DELAY_MS", 60_000),
    maxRetries: positiveInteger("RABBITMQ_MAX_RETRIES", 3),

    // Dead Letter Queue
    dlqQueue: process.env.RABBITMQ_DLQ_QUEUE || `${queue}.dlq`,
    backup: {
      outputDir:
        process.env.BACKUP_OUTPUT_DIR ||
        path.join(os.tmpdir(), "system-srm-backups"),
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
