import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";

import {
  OUTBOX_ROOT_DIR,
  OUTBOX_STATES,
  OUTBOX_FILE_EXTENSION,
} from "../dispatcher/outbox/outbox.config.js";

import { writePendingMessage } from "../dispatcher/outbox/outbox.repository.js";

import {
  getPendingMessages,
  claimMessage,
  markAsPublished,
  returnToPending,
} from "../dispatcher/dispatcher.repository.js";

const jobId = `test-dispatcher-${randomUUID()}`;

const message = {
  message_id: `backup-job-${jobId}`,
  message_type: "BACKUP_JOB_REQUESTED",
  schema_version: 1,

  job: {
    id: jobId,
    connection_id: "test-connection",
    plan_id: "test-plan",
    backup_type: "FULL",
    trigger_type: "MANUAL",
    scheduled_at: new Date().toISOString(),
  },

  created_at: new Date().toISOString(),
};

async function main() {
  try {
    console.log("\n[Test] Creating message...");

    await writePendingMessage(jobId, message);

    // TEST 1: Get pending.
    const pending = await getPendingMessages(50);

    console.log("\n[Test 1] Get pending:", {
      found: pending.some((item) => item.jobId === jobId),
    });

    // TEST 2: Claim.
    const claim1 = await claimMessage(jobId);

    console.log("\n[Test 2] First claim:", {
      claimed: claim1.claimed,
      valid: claim1.valid,
      jobId: claim1.jobId,
    });

    // TEST 3: Claim lại cùng Job.
    const claim2 = await claimMessage(jobId);

    console.log("\n[Test 3] Duplicate claim:", {
      claimed: claim2.claimed,
      reason: claim2.reason,
    });

    // TEST 4: Return to pending.
    const returned = await returnToPending(jobId);

    console.log("\n[Test 4] Return to pending:", {
      moved: returned.moved,
      state: returned.toState,
    });

    // TEST 5: Claim lại.
    const claim3 = await claimMessage(jobId);

    console.log("\n[Test 5] Claim after retry:", {
      claimed: claim3.claimed,
      valid: claim3.valid,
    });

    // TEST 6: Mark published.
    const published = await markAsPublished(jobId);

    console.log("\n[Test 6] Mark published:", {
      moved: published.moved,
      state: published.toState,
    });

    if (
      !claim1.claimed ||
      claim1.valid === false ||
      claim2.claimed ||
      !returned.moved ||
      !claim3.claimed ||
      claim3.valid === false ||
      !published.moved
    ) {
      throw new Error("One or more repository tests failed");
    }

    console.log("\n[TEST] All repository tests passed!");
  } finally {
    // Dọn file test, không ảnh hưởng dữ liệu Job thật.
    const publishedPath = `${OUTBOX_ROOT_DIR}/${OUTBOX_STATES.PUBLISHED}/${jobId}${OUTBOX_FILE_EXTENSION}`;

    await fs.unlink(publishedPath).catch(() => {});
  }
}

main().catch((error) => {
  console.error("[TEST] Failed:", error);
  process.exitCode = 1;
});
