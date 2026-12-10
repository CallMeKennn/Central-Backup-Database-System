import { runSchedulerOnce } from "./scheduler.service.js";

const SCHEDULER_INTERVAL_MS = 5_000;

let isRunning = false;

export function startSchedulerWorker() {
  console.log("[Scheduler] Worker started", {
    intervalMs: SCHEDULER_INTERVAL_MS,
  });

  async function tick() {
    // Không cho phép hai chu kỳ Scheduler chạy chồng lên nhau.
    if (isRunning) {
      console.log("[Scheduler] Previous tick still running");
      return;
    }

    isRunning = true;

    try {
      const result = await runSchedulerOnce();

      console.log("[Scheduler] Tick completed", result);
    } catch (error) {
      console.error("[Scheduler] Tick failed", {
        message: error.message,
      });
    } finally {
      isRunning = false;
    }
  }

  // Chạy ngay khi khởi động, không phải đợi 5 giây.
  void tick();

  // Sau đó chạy định kỳ.
  return setInterval(() => {
    void tick();
  }, SCHEDULER_INTERVAL_MS);
}