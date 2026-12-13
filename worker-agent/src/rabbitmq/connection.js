
import amqp from "amqplib";
import { workerConfig } from "../config/worker.config.js";

const config = workerConfig.rabbitmq;

export async function connectRabbitMQ() {
  const vhost = config.vhost.startsWith("/")
    ? config.vhost
    : `/${config.vhost}`;

  const url =
    `amqp://${encodeURIComponent(config.username)}:` +
    `${encodeURIComponent(config.password)}@` +
    `${config.host}:${config.port}${vhost}`;

  const connection = await amqp.connect(url);

  connection.on("error", (error) => {
    console.error("[RabbitMQ] Connection error:", error.message);
  });

  connection.on("close", () => {
    console.error("[RabbitMQ] Connection closed");
  });

  console.log("[RabbitMQ] Connected successfully");

  return connection;
}

export async function setupRabbitMQTopology(connection) {
  const channel = await connection.createChannel();

  const {
    exchange,
    routingKey,
    queue,
    retryQueue,
    retryDelayMs,
    dlqQueue,
  } = config;

  try {
    // 1. Main Exchange
    await channel.assertExchange(exchange, "direct", {
      durable: true,
    });

    // 2. Main Queue
    // Giữ nguyên cấu hình classic hiện tại.
    await channel.assertQueue(queue, {
      durable: true,
      arguments: {
        "x-queue-type": "classic",
      },
    });

    await channel.bindQueue(queue, exchange, routingKey);

    // 3. Retry Queue
    // Message tự quay lại Main Exchange sau khi hết TTL.
    await channel.assertQueue(retryQueue, {
      durable: true,
      arguments: {
        "x-queue-type": "classic",
        "x-message-ttl": retryDelayMs,
        "x-dead-letter-exchange": exchange,
        "x-dead-letter-routing-key": routingKey,
      },
    });

    // 4. Dead Letter Queue
    await channel.assertQueue(dlqQueue, {
      durable: true,
      arguments: {
        "x-queue-type": "classic",
      },
    });

    console.log("[RabbitMQ] Topology initialized:", {
      exchange,
      queue,
      retryQueue,
      retryDelayMs,
      dlqQueue,
    });
  } finally {
    await channel.close();
  }
}
