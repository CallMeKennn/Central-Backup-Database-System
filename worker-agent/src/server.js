import amqp from "amqplib";
import { workerConfig } from "./config/worker.config.js";
import { createDatabasePool } from "./database/database.js";
import { startConsumer } from "./rabbitmq/consumer.js";

async function startWorker() {
  let rabbitConnection;
  let dbPool;

  try {
    console.log("=================================");
    console.log("     SYSTEM SRM WORKER AGENT");
    console.log("=================================");

    console.log(`[Worker] ID: ${workerConfig.id}`);
    console.log(`[Worker] Name: ${workerConfig.name}`);

    // 1. Kết nối Metadata DB
    console.log("[Database] Connecting...");

    dbPool = createDatabasePool();

    await dbPool.query("SELECT 1");

    console.log("[Database] Connected successfully");

    // 2. Kết nối RabbitMQ
    console.log("[RabbitMQ] Connecting...");

    rabbitConnection = await amqp.connect({
      protocol: "amqp",
      hostname: workerConfig.rabbitmq.host,
      port: workerConfig.rabbitmq.port,
      username: workerConfig.rabbitmq.username,
      password: workerConfig.rabbitmq.password,
      vhost: workerConfig.rabbitmq.vhost,
      heartbeat: 30,
    });

    console.log("[RabbitMQ] Connected successfully");

    rabbitConnection.on("error", (error) => {
      console.error("[RabbitMQ] Connection error:", error);
    });

    rabbitConnection.on("close", () => {
      console.error("[RabbitMQ] Connection closed");
    });

    // 3. Khởi động Consumer
    await startConsumer(rabbitConnection, dbPool);

    console.log("[Worker] Consumer started successfully");

  } catch (error) {
    console.error("[Worker] Startup failed:", error);

    if (rabbitConnection) {
      await rabbitConnection.close().catch(() => {});
    }

    if (dbPool) {
      await dbPool.end().catch(() => {});
    }

    process.exitCode = 1;
  }
}

startWorker();