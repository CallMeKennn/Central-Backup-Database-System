import { withDueQueuedJobs } from "../scheduler/scheduler.repository.js";

const result = await withDueQueuedJobs(async (jobs) => {
  console.log("\n[Scheduler] Eligible Jobs:");

  for (const job of jobs) {
    console.log({
      jobId: job.id,
      status: job.status,
      triggerType: job.trigger_type,
      scheduledAt: job.scheduled_at,
    });
  }

  return {
    found: jobs.length,
  };
});

console.log("\n[Scheduler] Result:", result);
