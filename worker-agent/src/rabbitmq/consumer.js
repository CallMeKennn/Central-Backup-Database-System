import { workerConfig } from "../config/worker.config.js";
import { handleBackupJob } from "../handlers/backup-job.handler.js";

export async function startConsumer(connection, dbPool) {
  const channel = await connection.createChannel();

  const queue = workerConfig.rabbitmq.queue;

  await channel.prefetch(1);

  await channel.assertQueue(queue, {
    durable: true,
  });

  console.log(`[Consumer] Waiting for messages on: ${queue}`);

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

        const result = await handleBackupJob(payload, dbPool);

        if (result.acknowledged) {
          channel.ack(message);

          console.log(
            `[Consumer] Message ACK: ${payload.job?.id}`
          );
        }
      } catch (error) {
        console.error("[Consumer] Processing error:", error);

        // Không requeue message lỗi liên tục.
        channel.nack(message, false, false);
      }
    },
    {
      noAck: false,
    }
  );

  return channel;
}