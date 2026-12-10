
import amqp from "amqplib";

import {
  RABBITMQ_URL,
  RABBITMQ_EXCHANGE,
  RABBITMQ_QUEUE,
  RABBITMQ_ROUTING_KEY,
} from "./rabbitmq.config.js";

let connection = null;
let channel = null;

// Ngăn nhiều lần initialize cùng lúc.
let connectingPromise = null;

/**
 * Khởi tạo Exchange, Queue và Binding.
 */
async function setupRabbitMQChannel(currentConnection) {
  const currentChannel =
    await currentConnection.createConfirmChannel();

  currentChannel.on("error", (error) => {
    console.error("[RabbitMQ] Channel error", {
      message: error.message,
    });
  });

  currentChannel.on("close", () => {
    console.warn("[RabbitMQ] Channel closed");

    // Không xóa channel mới nếu channel cũ đóng muộn.
    if (channel === currentChannel) {
      channel = null;
    }
  });

  await currentChannel.assertExchange(
    RABBITMQ_EXCHANGE,
    "direct",
    {
      durable: true,
    },
  );

  await currentChannel.assertQueue(
    RABBITMQ_QUEUE,
    {
      durable: true,
    },
  );

  await currentChannel.bindQueue(
    RABBITMQ_QUEUE,
    RABBITMQ_EXCHANGE,
    RABBITMQ_ROUTING_KEY,
  );

  return currentChannel;
}

/**
 * Khởi tạo kết nối RabbitMQ.
 */
export async function initializeRabbitMQ() {
  // Đã có kết nối và Channel.
  if (connection && channel) {
    return channel;
  }

  // Đang có một lần kết nối khác.
  if (connectingPromise) {
    return connectingPromise;
  }

  const promise = (async () => {
    let currentConnection = null;
    let currentChannel = null;

    try {
      console.log("[RabbitMQ] Connecting...");

      currentConnection = await amqp.connect(
        RABBITMQ_URL,
      );

      connection = currentConnection;

      currentConnection.on("error", (error) => {
        console.error("[RabbitMQ] Connection error", {
          message: error.message,
        });
      });

      currentConnection.on("close", () => {
        console.warn("[RabbitMQ] Connection closed");

        // Chỉ xóa đúng connection đã đóng.
        if (connection === currentConnection) {
          connection = null;
          channel = null;
        }
      });

      currentConnection.on("blocked", (reason) => {
        console.warn("[RabbitMQ] Connection blocked", {
          reason,
        });
      });

      currentConnection.on("unblocked", () => {
        console.log("[RabbitMQ] Connection unblocked");
      });

      currentChannel = await setupRabbitMQChannel(
        currentConnection,
      );

      // Chỉ cập nhật khi connection vẫn còn là connection hiện tại.
      if (connection !== currentConnection) {
        throw new Error(
          "RabbitMQ connection closed during initialization",
        );
      }

      channel = currentChannel;

      console.log("[RabbitMQ] Connected successfully", {
        exchange: RABBITMQ_EXCHANGE,
        queue: RABBITMQ_QUEUE,
        routingKey: RABBITMQ_ROUTING_KEY,
      });

      return currentChannel;
    } catch (error) {
      console.error("[RabbitMQ] Initialization failed", {
        message: error.message,
      });

      if (channel === currentChannel) {
        channel = null;
      }

      if (connection === currentConnection) {
        connection = null;
      }

      if (currentChannel) {
        await currentChannel.close().catch(() => {});
      }

      if (currentConnection) {
        await currentConnection.close().catch(() => {});
      }

      throw error;
    }
  })();

  connectingPromise = promise;

  try {
    return await promise;
  } finally {
    if (connectingPromise === promise) {
      connectingPromise = null;
    }
  }
}

/**
 * Lấy Confirm Channel hiện tại.
 */
export function getRabbitMQChannel() {
  if (!connection || !channel) {
    throw new Error(
      "RabbitMQ is not connected or channel is unavailable",
    );
  }

  return channel;
}

/**
 * Đóng kết nối RabbitMQ.
 */
export async function closeRabbitMQ() {
  // Chờ quá trình initialize đang chạy hoàn tất.
  if (connectingPromise) {
    await connectingPromise.catch(() => {});
  }

  const currentChannel = channel;
  const currentConnection = connection;

  channel = null;
  connection = null;

  if (currentChannel) {
    await currentChannel.close().catch(() => {});
  }

  if (currentConnection) {
    await currentConnection.close().catch(() => {});
  }

  console.log("[RabbitMQ] Connection closed gracefully");
}
