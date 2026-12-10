import { initializeRabbitMQ, closeRabbitMQ } from "../dispatcher/rabbitmq/rabbitmq.client.js";


async function main() {
  try {
    console.log("========== RABBITMQ CONNECTION TEST ==========");

    const channel = await initializeRabbitMQ();

    console.log("[Test] RabbitMQ connection: SUCCESS");

    console.log("[Test] Channel available:", Boolean(channel));

  } catch (error) {
    console.error("[Test] RabbitMQ connection: FAILED");
    console.error(error);

    process.exitCode = 1;
  } finally {
    await closeRabbitMQ();
  }
}

main();