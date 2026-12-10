
import { randomUUID } from "node:crypto";

import { createBackupJobOutbox } from "../dispatcher/outbox/outbox.service.js";
import { findOutboxMessage } from "../dispatcher/outbox/outbox.repository.js";
import { initializeRabbitMQ, closeRabbitMQ } from "../dispatcher/rabbitmq/rabbitmq.client.js";
import { dispatchPendingMessages } from "../dispatcher/dispatcher.service.js";

const jobId = `test-rabbitmq-${randomUUID()}`;

async function main() {
  console.log("\n[Test] Creating test Outbox message...");

  const fakeJob = {
    id: jobId,
    connection_id: "test-connection-001",
    plan_id: "test-plan-001",
    backup_type: "FULL",
    trigger_type: "MANUAL",
    scheduled_at: new Date().toISOString(),
  };

  try {
    // 1. Tạo message trên ổ đĩa
    const created = await createBackupJobOutbox(fakeJob);

    console.log("[Test 1] Outbox created:", created);

    // 2. Kết nối RabbitMQ
    console.log("\n[Test] Connecting to RabbitMQ...");

    await initializeRabbitMQ();

    console.log("[Test 2] RabbitMQ connected!");

    // 3. Dispatcher gửi message lên RabbitMQ
    console.log("\n[Test] Dispatching message...");

    const result = await dispatchPendingMessages(jobId);

    console.log("[Test 3] Dispatch result:", result);

    // 4. Kiểm tra trạng thái Outbox
    const outbox = await findOutboxMessage(jobId);

    console.log("[Test 4] Final Outbox state:", outbox);

    if (outbox.state !== "published") {
      throw new Error(
        `Expected published, got ${outbox.state}`,
      );
    }

    console.log("\n[TEST] RabbitMQ integration test passed!");
  } catch (error) {
    console.error("\n[TEST] Failed:", error);
    process.exitCode = 1;
  } finally {
    await closeRabbitMQ();
  }
}

main();
