import fs from "node:fs/promises";
import path from "node:path";

import {
  OUTBOX_ROOT_DIR,
  OUTBOX_STATES,
  OUTBOX_FILE_EXTENSION,
} from "./outbox/outbox.config.js";

/**
 * Validate Job ID để tránh path traversal.
 */
function validateJobId(jobId) {
  if (typeof jobId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(jobId)) {
    throw new Error(`Invalid Job ID: ${jobId}`);
  }
}

/**
 * Lấy đường dẫn file theo state.
 */
function getMessagePath(jobId, state) {
  validateJobId(jobId);

  if (!Object.values(OUTBOX_STATES).includes(state)) {
    throw new Error(`Invalid Outbox state: ${state}`);
  }

  return path.join(OUTBOX_ROOT_DIR, state, `${jobId}${OUTBOX_FILE_EXTENSION}`);
}

/**
 * Kiểm tra file tồn tại.
 */
async function fileExists(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch (error) {
    if (error.code === "ENOENT") {
      return false;
    }

    throw error;
  }
}

/**
 * Đọc nội dung JSON của message.
 */
async function readMessage(filePath) {
  const content = await fs.readFile(filePath, "utf8");

  return JSON.parse(content);
}

/**
 * Lấy danh sách message trong một state.
 */
async function listMessages(state, limit = 50) {
  const directory = path.join(OUTBOX_ROOT_DIR, state);

  const entries = await fs.readdir(directory, {
    withFileTypes: true,
  });

  const files = entries
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith(OUTBOX_FILE_EXTENSION),
    )
    .map((entry) => entry.name)
    .sort();

  const messages = [];

  for (const filename of files) {
    if (messages.length >= limit) {
      break;
    }

    const jobId = filename.slice(0, -OUTBOX_FILE_EXTENSION.length);

    validateJobId(jobId);

    const filePath = path.join(directory, filename);

    const stat = await fs.stat(filePath);

    messages.push({
      jobId,
      state,
      filePath,
      createdAt: stat.birthtime,
      modifiedAt: stat.mtime,
    });
  }

  return messages;
}

/**
 * Chuyển message giữa các state.
 *
 * fs.rename() thực hiện chuyển file trên cùng filesystem.
 * Nếu source không còn tồn tại, nghĩa là process khác
 * có thể đã claim hoặc chuyển message trước đó.
 */
async function moveMessage(jobId, fromState, toState) {
  const sourcePath = getMessagePath(jobId, fromState);
  const destinationPath = getMessagePath(jobId, toState);

  if (fromState === toState) {
    throw new Error("Source and destination states are identical");
  }

  if (!(await fileExists(sourcePath))) {
    return {
      moved: false,
      reason: "SOURCE_NOT_FOUND",
      jobId,
      fromState,
      toState,
    };
  }

  // Không cho phép ghi đè message đang tồn tại.
  if (await fileExists(destinationPath)) {
    return {
      moved: false,
      reason: "DESTINATION_ALREADY_EXISTS",
      jobId,
      fromState,
      toState,
    };
  }

  try {
    await fs.rename(sourcePath, destinationPath);

    return {
      moved: true,
      jobId,
      fromState,
      toState,
      filePath: destinationPath,
    };
  } catch (error) {
    if (error.code === "ENOENT") {
      return {
        moved: false,
        reason: "SOURCE_NOT_FOUND",
        jobId,
        fromState,
        toState,
      };
    }

    throw error;
  }
}

/**
 * Lấy danh sách message đang chờ.
 */
export async function getPendingMessages(limit = 50) {
  return listMessages(OUTBOX_STATES.PENDING, limit);
}

/**
 * Claim message.
 *
 * pending -> processing
 *
 * Nếu một process khác đã claim message,
 * thao tác rename sẽ không thành công.
 */
export async function claimMessage(jobId) {
  const result = await moveMessage(
    jobId,
    OUTBOX_STATES.PENDING,
    OUTBOX_STATES.PROCESSING,
  );

  if (!result.moved) {
    return {
      claimed: false,
      ...result,
    };
  }

  try {
    const message = await readMessage(result.filePath);

    if (
      message.job?.id !== jobId ||
      !message.message_id ||
      message.message_type !== "BACKUP_JOB_REQUESTED"
    ) {
      throw new Error(`Invalid Backup Job message: ${jobId}`);
    }

    return {
      claimed: true,
      valid: true,
      jobId,
      filePath: result.filePath,
      message,
    };
  } catch (error) {
    return {
      claimed: true,
      valid: false,
      jobId,
      filePath: result.filePath,
      error: error.message,
    };
  }
}

/**
 * Đánh dấu publish thành công.
 *
 * processing -> published
 */
export async function markAsPublished(jobId) {
  return moveMessage(jobId, OUTBOX_STATES.PROCESSING, OUTBOX_STATES.PUBLISHED);
}

/**
 * Trả message về pending để retry.
 *
 * processing -> pending
 */
export async function returnToPending(jobId) {
  return moveMessage(jobId, OUTBOX_STATES.PROCESSING, OUTBOX_STATES.PENDING);
}

/**
 * Chuyển message sang failed.
 *
 * processing -> failed
 */
export async function moveToFailed(jobId) {
  return moveMessage(jobId, OUTBOX_STATES.PROCESSING, OUTBOX_STATES.FAILED);
}

/**
 * Khôi phục message còn trong processing.
 *
 * CHỈ gọi lúc khởi động Control Plane,
 * trước khi Dispatcher Worker bắt đầu chạy.
 *
 * Thiết kế hiện tại giả định chỉ có một
 * Control Plane Dispatcher instance.
 */
export async function recoverProcessingMessages() {
  const messages = await listMessages(
    OUTBOX_STATES.PROCESSING,
    Number.MAX_SAFE_INTEGER,
  );

  const results = [];

  for (const message of messages) {
    const result = await moveMessage(
      message.jobId,
      OUTBOX_STATES.PROCESSING,
      OUTBOX_STATES.PENDING,
    );

    results.push(result);

    if (result.moved) {
      console.log("[Dispatcher Repository] Recovered message", {
        jobId: message.jobId,
      });
    }
  }

  return {
    total: messages.length,
    recoveredCount: results.filter((item) => item.moved).length,
    skippedCount: results.filter((item) => !item.moved).length,
    results,
  };
}
