import { workerConfig } from "../config/worker.config.js";
import { handleBackupJob } from "../handlers/backup-job.handler.js";

async function ensureRetryAndDlqQueues(channel, { exchange, routingKey, retryQueue, retryDelayMs, dlqQueue }) {
  try {
    await channel.assertQueue(retryQueue, {
      durable: true,
      arguments: {
        "x-queue-type": "classic",
        "x-message-ttl": retryDelayMs,
        "x-dead-letter-exchange": exchange,
        "x-dead-letter-routing-key": routingKey,
      },
    });
  } catch (error) {
    console.warn("[Consumer] Could not assert retry queue (may already exist with different args):", error.message);
  }

  try {
    await channel.assertQueue(dlqQueue, {
      durable: true,
      arguments: {
        "x-queue-type": "classic",
      },
    });
  } catch (error) {
    console.warn("[Consumer] Could not assert DLQ queue:", error.message);
  }
}

export async function startConsumer(connection, dbPool) {
  const channel = await connection.createChannel();

  const exchange = workerConfig.rabbitmq.exchange || "system_srm.backup";
  const queue = workerConfig.rabbitmq.queue;
  const routingKey = workerConfig.rabbitmq.routingKey;
  const retryQueue = workerConfig.rabbitmq.retryQueue || `${queue}.retry`;
  const retryDelayMs = Number(workerConfig.rabbitmq.retryDelayMs || 60_000);
  const maxRetries = Number(workerConfig.rabbitmq.maxRetries || 3);
  const dlqQueue = workerConfig.rabbitmq.dlqQueue || `${queue}.dlq`;
  const maxConcurrency = Math.max(
    1,
    Number(workerConfig.performance?.maxConcurrency || 1),
  );
  const effectivePrefetch = Math.min(
    Number(workerConfig.rabbitmq.prefetch || 1),
    maxConcurrency,
  );

  // Enforce strict concurrency limit per worker (default = 1 job at a time).
  await channel.prefetch(effectivePrefetch);

  await channel.assertExchange(exchange, "topic", {
    durable: true,
  });

  await channel.assertQueue(queue, {
    durable: true,
  });

  if (routingKey) {
    await channel.bindQueue(queue, exchange, routingKey);
  }

  await ensureRetryAndDlqQueues(channel, {
    exchange,
    routingKey,
    retryQueue,
    retryDelayMs,
    dlqQueue,
  });

  console.log(
    `[Consumer] Waiting for messages on: ${queue} (exchange=${exchange}, binding=${routingKey || "none"}, maxConcurrency=${maxConcurrency}, prefetch=${effectivePrefetch}, retryQueue=${retryQueue})`,
  );

  let activeJobs = 0;

  await channel.consume(
    queue,
    async (message) => {
      if (!message) {
        console.log("[Consumer] Consumer cancelled by broker");
        return;
      }

      if (activeJobs >= maxConcurrency) {
        // Safety guard beyond RabbitMQ prefetch: requeue immediately if over capacity.
        channel.nack(message, false, true);
        return;
      }

      activeJobs++;

      try {
        const content = message.content.toString("utf8");
        const payload = JSON.parse(content);
        const retryCount = Number(
          message.properties?.headers?.["x-retry-count"] ??
            payload?.retry_count ??
            0,
        );
        payload.retry_count = retryCount;
        payload.retry_stage =
          message.properties?.headers?.["x-retry-stage"] ??
          payload?.retry_stage ??
          null;

        console.log("\n=================================");
        console.log("[Consumer] Message received");
        console.log("=================================");
        console.log("Message ID:", payload.message_id);
        console.log("Job ID:", payload.job?.id);
        console.log("Routing Key:", message.fields?.routingKey);
        if (retryCount > 0) {
          console.log(`Retry: #${retryCount}/${maxRetries} (stage=${payload.retry_stage || "FULL"})`);
        }

        const result = await handleBackupJob(payload, dbPool, channel);

        if (result?.retryRequested) {
          const nextRetryCount = retryCount + 1;
          const retryPayload = {
            ...payload,
            retry_count: nextRetryCount,
            retry_stage: result.retryStage || null,
            last_error: result.error || null,
          };
          const targetQueue = nextRetryCount <= maxRetries ? retryQueue : dlqQueue;

          channel.sendToQueue(
            targetQueue,
            Buffer.from(JSON.stringify(retryPayload), "utf8"),
            {
              persistent: true,
              contentType: "application/json",
              messageId: payload.message_id,
              headers: {
                ...(message.properties?.headers || {}),
                "x-retry-count": nextRetryCount,
                "x-retry-stage": result.retryStage || "FULL",
                "x-last-error": String(result.error || "").slice(0, 500),
              },
            },
          );
          console.log(
            `[Consumer] Sent job ${payload.job?.id} to ${targetQueue} (retry ${nextRetryCount}/${maxRetries}, stage=${result.retryStage || "FULL"})`,
          );
        }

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
      } finally {
        activeJobs--;
      }
    },
    {
      noAck: false,
    },
  );

  return channel;
}
