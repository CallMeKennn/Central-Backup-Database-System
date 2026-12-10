
import {
  recoverProcessingMessages,
} from "./dispatcher.repository.js";

import {
  dispatchPendingMessages,
} from "./dispatcher.service.js";

let timer = null;
let isRunning = false;

/**
 * Một lần chạy Dispatcher.
 */
async function runDispatcherTick() {
  if (isRunning) {
    console.log("[Dispatcher Worker] Previous tick is still running");
    return;
  }

  isRunning = true;

  try {
    await dispatchPendingMessages({
      batchSize: 10,
    });
  } catch (error) {
    console.error("[Dispatcher Worker] Tick failed", {
      message: error.message,
    });
  } finally {
    isRunning = false;
  }
}

/**
 * Khởi động Dispatcher Worker.
 */
export async function startDispatcherWorker({
  intervalMs = 5000,
} = {}) {
  if (timer) {
    console.log("[Dispatcher Worker] Already started");
    return;
  }

  console.log("[Dispatcher Worker] Starting...");

  // Khôi phục message còn trong processing.
  const recovery = await recoverProcessingMessages();

  console.log("[Dispatcher Worker] Recovery completed", {
    total: recovery.total,
    recoveredCount: recovery.recoveredCount,
    skippedCount: recovery.skippedCount,
  });

  // Chạy ngay lần đầu.
  await runDispatcherTick();

  // Sau đó chạy định kỳ.
  timer = setInterval(() => {
    runDispatcherTick();
  }, intervalMs);

  console.log("[Dispatcher Worker] Started", {
    intervalMs,
  });
}

/**
 * Dừng Dispatcher Worker.
 */
export function stopDispatcherWorker() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }

  console.log("[Dispatcher Worker] Stopped");
}
