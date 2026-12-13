import {
  claimJob,
  renewLease,
  completeJob,
  failJob,
} from "../jobs/job.repository.js";

import { workerConfig } from "../config/worker.config.js";
import { resolveConnection } from "../connections/connection.resolver.js";
import { executeBackup } from "../executors/backup-executor.dispatcher.js";

const HEARTBEAT_INTERVAL_MS = 20_000;

export async function handleBackupJob(payload, dbPool) {
  const job = payload?.job;

  if (!job?.id) {
    throw new Error("Invalid message: missing job.id");
  }

  console.log(`[Handler] Processing Job: ${job.id}`);

  // 1. Claim Job
  const claim = await claimJob(dbPool, job.id, workerConfig.id);

  if (!claim.claimed) {
    console.log(`[Handler] Job ${job.id} was not claimed: ${claim.reason}`);

    return {
      acknowledged: true,
      claimed: false,
      reason: claim.reason,
    };
  }

  const executionToken = claim.executionToken;

  console.log(`[Handler] Job claimed: ${job.id}`);
  console.log(`[Handler] Worker ID: ${workerConfig.id}`);
  console.log(`[Handler] Attempt: ${claim.job.attempt_count}`);

  let leaseLost = false;
  let heartbeatRunning = false;

  // 2. Heartbeat duy trì Lease
  const heartbeat = setInterval(async () => {
    if (heartbeatRunning || leaseLost) {
      return;
    }

    heartbeatRunning = true;

    try {
      const renewed = await renewLease(
        dbPool,
        job.id,
        workerConfig.id,
        executionToken,
      );

      if (!renewed) {
        leaseLost = true;
        console.error(`[Handler] Lease lost: ${job.id}`);
      }
    } catch (error) {
      console.error("[Handler] Heartbeat failed:", error);
    } finally {
      heartbeatRunning = false;
    }
  }, HEARTBEAT_INTERVAL_MS);

  heartbeat.unref?.();

  try {
    // 3. Resolve database connection
    console.log(`[Handler] Resolving connection: ${job.connection_id}`);

    const connection = await resolveConnection(dbPool, job.connection_id);

    // 4. Execute backup
    console.log(`[Handler] Starting backup: ${job.id}`);

    const backupResult = await executeBackup(connection, {
      jobId: job.id,
      outputDir: workerConfig.backup.outputDir,
      backupFormat: "custom",
      timeoutMs: 3600000,
    });

    console.log(`[Handler] Backup file: ${backupResult.filePath}`);
    console.log(`[Handler] File size: ${backupResult.fileSizeBytes}`);
    console.log(`[Handler] Checksum: ${backupResult.checksum}`);

    // 5. Check Lease
    if (leaseLost) {
      throw new Error("Worker lost Job ownership");
    }

    // 6. Complete Job
    const completed = await completeJob(
      dbPool,
      job.id,
      workerConfig.id,
      executionToken,
      backupResult,
    );

    if (!completed) {
      throw new Error("Cannot complete Job: ownership lost");
    }

    console.log(`[Handler] Job SUCCESS: ${job.id}`);

    return {
      acknowledged: true,
      claimed: true,
      success: true,
      result: backupResult,
    };
  } catch (error) {
    console.error(`[Handler] Job failed: ${job.id}`, error);

    if (!leaseLost) {
      const failed = await failJob(
        dbPool,
        job.id,
        workerConfig.id,
        executionToken,
        error.message,
      );

      if (!failed) {
        console.error(`[Handler] Cannot update FAILED status: ${job.id}`);
      }
    }

    return {
      acknowledged: true,
      claimed: true,
      success: false,
      error: error.message,
    };
  } finally {
    clearInterval(heartbeat);
  }
}
