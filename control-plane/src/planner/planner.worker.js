
import { runPlannerOnce } from "./planner.service.js";

let isRunning = false;

export function startPlannerWorker() {
  console.log("[Planner] Worker started");

  async function tick() {
    if (isRunning) {
      console.log("[Planner] Previous tick still running");
      return;
    }

    isRunning = true;

    try {
      const result = await runPlannerOnce();

      console.log("[Planner] Tick completed", result);
    } catch (error) {
      console.error("[Planner] Tick failed", error);
    } finally {
      isRunning = false;
    }
  }

  // Chạy ngay khi Control Plane khởi động.
  void tick();

  // Sau đó chạy định kỳ mỗi 30 giây.
  return setInterval(() => {
    void tick();
  }, 30_000);
}
