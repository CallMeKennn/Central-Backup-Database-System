import { workerConfig } from "../config/worker.config.js";
import { handleBackupJob } from "../handlers/backup-job.handler.js";

export async function startConsumer(connection, dbPool) {
  const channel = await connection.createChannel();

  const exchange =
    workerConfig.rabbitmq.exchange || "system_srm.backup";
  const queue = workerConfig.rabbitmq.queue;
  const routingKey = workerConfig.rabbitmq.routingKey;

  await channel.prefetch(
    Number(workerConfig.rabbitmq.prefetch || process.env.RABBITMQ_PREFETCH || 1),
  );

  await channel.assertExchange(exchange, "topic", {
    durable: true,
  });

  await channel.assertQueue(queue, {
    durable: true,
  });

  if (routingKey) {
    await channel.bindQueue(queue, exchange, routingKey);
  }

  console.log(
    `[Consumer] Waiting for messages on: ${queue} (exchange=${exchange}, binding=${routingKey || "none"})`,
  );

  await channel.consume(
    queue,
    async (message) => {
      if (!message) {
        console.log("[Consumer] Consumer cancelled by broker");
        return;
      }

      try {
        const content = message.content.toString("utf8");
        const payload = JSON.parse(content);

        console.log("\n=================================");
        console.log("[Consumer] Message received");
        console.log("=================================");
        console.log("Message ID:", payload.message_id);
        console.log("Job ID:", payload.job?.id);
        console.log("Routing Key:", message.fields?.routingKey);

        const result = await handleBackupJob(payload, dbPool, channel);

        if (result.acknowledged) {
          try {
            channel.ack(message);
            console.log(`[Consumer] Message ACK: ${payload.job?.id}`);
          } catch (ackError) {
            console.error("[Consumer] Cannot ACK message:", {
              jobId: payload.job?.id,
              message: ackError.message,
            });
          }
        }
      } catch (error) {
        console.error("[Consumer] Processing error:", error);

        // Không requeue message lỗi liên tục.
        channel.nack(message, false, false);
      }
    },
    {
      noAck: false,
    },
  );

  return channel;
}