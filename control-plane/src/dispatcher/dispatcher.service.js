import {
  getPendingMessages,
  claimMessage,
  markAsPublished,
  returnToPending,
  moveToFailed,
} from "./dispatcher.repository.js";

import {
  initializeRabbitMQ,
  getRabbitMQChannel,
} from "./rabbitmq/rabbitmq.client.js";

import {
  RABBITMQ_EXCHANGE,
  RABBITMQ_ROUTING_KEY_PREFIX,
  RABBITMQ_DEFAULT_ENV,
} from "./rabbitmq/rabbitmq.config.js";

const DEFAULT_ENV =
  typeof RABBITMQ_DEFAULT_ENV !== "undefined" && RABBITMQ_DEFAULT_ENV
    ? RABBITMQ_DEFAULT_ENV
    : process.env.RABBITMQ_DEFAULT_ENV || "uat";

const ROUTING_KEY_PREFIX =
  typeof RABBITMQ_ROUTING_KEY_PREFIX !== "undefined" &&
  RABBITMQ_ROUTING_KEY_PREFIX
    ? RABBITMQ_ROUTING_KEY_PREFIX
    : process.env.RABBITMQ_ROUTING_KEY_PREFIX || "backup.job.requested";

/**
 * Xác định routing key theo môi trường của message.
 */
function resolveRoutingKey(message) {
  const rawEnv =
    message?.environment ??
    message?.job?.environment ??
    message?.target?.environment ??
    DEFAULT_ENV;

  const normalizedEnv = String(rawEnv || DEFAULT_ENV)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");

  return `${ROUTING_KEY_PREFIX}.${normalizedEnv || String(DEFAULT_ENV).toLowerCase()}`;
}

/**
 * Publish một message và chờ RabbitMQ Confirm.
 */
async function publishMessage(message) {
  const channel = getRabbitMQChannel();
  const routingKey = resolveRoutingKey(message);
  const resolvedEnv =
    message?.environment ??
    message?.job?.environment ??
    message?.target?.environment ??
    DEFAULT_ENV;

  const payload = Buffer.from(JSON.stringify(message), "utf8");

  return new Promise((resolve, reject) => {
    let returned = false;

    const onReturn = (returnedMessage) => {
      if (returnedMessage.properties.messageId === message.message_id) {
        returned = true;
      }
    };

    channel.on("return", onReturn);

    channel.publish(
      RABBITMQ_EXCHANGE,
      routingKey,
      payload,
      {
        persistent: true,
        mandatory: true,
        contentType: "application/json",
        messageId: message.message_id,
        timestamp: Math.floor(Date.now() / 1000),
        type: message.message_type,
        headers: {
          schema_version: message.schema_version,
          environment: resolvedEnv,
        },
      },
      (error) => {
        channel.off("return", onReturn);

        if (error) {
          reject(error);
          return;
        }

        if (returned) {
          reject(
            new Error(
              `Message was returned by RabbitMQ (no queue bound for routingKey=${routingKey}): ${message.message_id}`,
            ),
          );
          return;
        }

        resolve();
      },
    );
  });
}

/**
 * Xử lý một message.
 */
async function dispatchMessage(jobId) {
  const claimResult = await claimMessage(jobId);

  if (!claimResult.claimed) {
    console.log("[Dispatcher] Message not claimed", {
      jobId,
      reason: claimResult.reason,
    });

    return {
      jobId,
      status: "SKIPPED",
    };
  }

  // JSON sai cấu trúc hoặc message không hợp lệ.
  if (claimResult.valid === false) {
    await moveToFailed(jobId);

    console.error("[Dispatcher] Invalid message", {
      jobId,
      error: claimResult.error,
    });

    return {
      jobId,
      status: "FAILED",
      reason: claimResult.error,
    };
  }

  try {
    await publishMessage(claimResult.message);

    const result = await markAsPublished(jobId);

    if (!result.moved) {
      throw new Error(`Cannot mark message as published: ${result.reason}`);
    }

    console.log("[Dispatcher] Message published", {
      jobId,
      messageId: claimResult.message.message_id,
    });

    return {
      jobId,
      status: "PUBLISHED",
    };
  } catch (error) {
    console.error("[Dispatcher] Publish failed", {
      jobId,
      message: error.message,
    });

    // Lỗi tạm thời: trả message về pending.
    const recoveryResult = await returnToPending(jobId);

    if (!recoveryResult.moved) {
      console.error("[Dispatcher] Cannot return message to pending", {
        jobId,
        reason: recoveryResult.reason,
      });
    }

    return {
      jobId,
      status: "RETRY",
      error: error.message,
    };
  }
}

/**
 * Chạy một lượt Dispatcher.
 */
export async function dispatchPendingMessages({ batchSize = 10 } = {}) {
  // Không có kết nối RabbitMQ thì không claim message.
  await initializeRabbitMQ();

  const pendingMessages = await getPendingMessages(batchSize);

  const result = {
    total: pendingMessages.length,
    publishedCount: 0,
    retryCount: 0,
    skippedCount: 0,
    failedCount: 0,
  };

  for (const pending of pendingMessages) {
    const dispatchResult = await dispatchMessage(pending.jobId);

    switch (dispatchResult.status) {
      case "PUBLISHED":
        result.publishedCount++;
        break;

      case "RETRY":
        result.retryCount++;
        break;

      case "FAILED":
        result.failedCount++;
        break;

      default:
        result.skippedCount++;
    }
  }

  console.log("[Dispatcher] Tick completed", result);

  return result;
}