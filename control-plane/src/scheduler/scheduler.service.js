import { withDueQueuedJobs } from "./scheduler.repository.js";
import { createBackupJobOutbox } from "../dispatcher/outbox/outbox.service.js";

export async function runSchedulerOnce() {
  const result = await withDueQueuedJobs(async (jobs) => {
    let createdCount = 0;
    let existingCount = 0;
    let failedCount = 0;

    for (const job of jobs) {
      try {
        const result = await createBackupJobOutbox(job);

        if (result.created) {
          createdCount++;
        } else {
          existingCount++;
        }
      } catch (error) {
        failedCount++;

        console.error("[Scheduler] Failed to create Outbox", {
          jobId: job.id,
          error: error.message,
        });

        // Không nuốt lỗi: transaction phải rollback
        // nếu có Job không thể tạo Outbox.
        throw error;
      }
    }

    return {
      totalJobs: jobs.length,
      createdCount,
      existingCount,
      failedCount,
    };
  });

  console.log("[Scheduler] Cycle completed", result);

  return result;
}