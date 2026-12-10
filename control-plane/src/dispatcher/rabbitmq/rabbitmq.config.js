export const RABBITMQ_URL = process.env.RABBITMQ_URL;

if (!RABBITMQ_URL) {
  throw new Error("RABBITMQ_URL is required");
}

export const RABBITMQ_EXCHANGE = "system_srm.backup";

export const RABBITMQ_QUEUE = "system_srm.backup.jobs";

export const RABBITMQ_ROUTING_KEY = "backup.job.requested";