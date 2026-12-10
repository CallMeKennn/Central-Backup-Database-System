import fs from "node:fs/promises";

import { createBackupJobOutbox } from "../dispatcher/outbox/outbox.service.js";
import { findOutboxMessage } from "../dispatcher/outbox/outbox.repository.js";

const jobId = `test-outbox-${Date.now()}`;

const testJob = {
  id: jobId,
  connection_id: "test-connection",
  plan_id: "test-plan",
  backup_type: "FULL",
  trigger_type: "MANUAL",
  scheduled_at: null,
};

let createdFilePath;

try {
  // Test 1: Tạo message lần đầu.
  const firstResult = await createBackupJobOutbox(testJob);

  console.log("\n[Test 1] First creation:");
  console.log(firstResult);

  if (!firstResult.created) {
    throw new Error("Expected first creation to succeed");
  }

  createdFilePath = firstResult.filePath;

  // Test 2: Tạo lại cùng Job ID.
  const secondResult = await createBackupJobOutbox(testJob);

  console.log("\n[Test 2] Duplicate creation:");
  console.log(secondResult);

  if (secondResult.created) {
    throw new Error("Duplicate message was created");
  }

  // Test 3: Kiểm tra message đã tồn tại.
  const existing = await findOutboxMessage(jobId);

  console.log("\n[Test 3] Find existing message:");
  console.log(existing);

  if (!existing.exists) {
    throw new Error("Expected Outbox message to exist");
  }

  console.log("\nAll Outbox tests passed!");
} catch (error) {
  console.error("\nOutbox test failed:", error);
  process.exitCode = 1;
} finally {
  if (createdFilePath) {
    await fs.unlink(createdFilePath).catch(() => {});
  }
}