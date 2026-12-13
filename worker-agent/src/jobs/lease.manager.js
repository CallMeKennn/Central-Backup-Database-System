
const HEARTBEAT_INTERVAL_MS = 20_000;

export function startLeaseManager({
  jobId,
  workerId,
  executionToken,
  jobRepository,
  onLeaseLost,
}) {
  let stopped = false;
  let heartbeatRunning = false;

  const timer = setInterval(async () => {
    if (stopped || heartbeatRunning) return;

    heartbeatRunning = true;

    try {
      const renewed = await jobRepository.renewLease(
        jobId,
        workerId,
        executionToken
      );

      if (!renewed) {
        stopped = true;
        clearInterval(timer);

        await onLeaseLost?.();
      }
    } catch (error) {
      console.error("[Lease] Heartbeat failed:", error);
    } finally {
      heartbeatRunning = false;
    }
  }, HEARTBEAT_INTERVAL_MS);

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
