// export const RABBITMQ_URL = process.env.RABBITMQ_URL;

// if (!RABBITMQ_URL) {
//   throw new Error("RABBITMQ_URL is required");
// }

// export const RABBITMQ_EXCHANGE = "system_srm.backup";

// export const RABBITMQ_QUEUE = "system_srm.backup.jobs";

// export const RABBITMQ_ROUTING_KEY = "backup.job.requested";

export const RABBITMQ_URL = process.env.RABBITMQ_URL;

if (!RABBITMQ_URL) {
  throw new Error("RABBITMQ_URL is required");
}

export const RABBITMQ_EXCHANGE =
  process.env.RABBITMQ_EXCHANGE || "system_srm.backup";

export const RABBITMQ_EXCHANGE_TYPE = "topic";

// Tiền tố routing key; khi publish sẽ nối thêm .<env> (vd: backup.job.requested.uat)
export const RABBITMQ_ROUTING_KEY_PREFIX =
  process.env.RABBITMQ_ROUTING_KEY_PREFIX ||
  process.env.RABBITMQ_ROUTING_KEY ||
  "backup.job.requested";

export const RABBITMQ_DEFAULT_ENV = process.env.RABBITMQ_DEFAULT_ENV || "uat";

// Tùy chọn: danh sách cặp queue:routingKey cách nhau bởi dấu phẩy,
// vd: "system_srm.backup.jobs.uat:backup.job.requested.uat,system_srm.backup.jobs.prod:backup.job.requested.prod"
export const RABBITMQ_WORKER_BINDINGS = (
  process.env.RABBITMQ_WORKER_BINDINGS || ""
)
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean)
  .map((pair) => {
    const [queue, bindingKey] = pair.split(":").map((s) => s.trim());
    return { queue, bindingKey };
  })
  .filter((b) => b.queue && b.bindingKey);
