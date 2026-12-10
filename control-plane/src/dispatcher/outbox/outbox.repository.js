import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

import {
  OUTBOX_ROOT_DIR,
  OUTBOX_STATES,
  OUTBOX_DIRECTORIES,
  OUTBOX_FILE_EXTENSION,
} from "./outbox.config.js";

/**
 * Kiểm tra jobId để tránh path traversal.
 */
function validateJobId(jobId) {
  if (typeof jobId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(jobId)) {
    throw new Error(`Invalid job ID: ${jobId}`);
  }
}

/**
 * Lấy đường dẫn thư mục theo trạng thái.
 */
function getStateDirectory(state) {
  if (!OUTBOX_DIRECTORIES.includes(state)) {
    throw new Error(`Invalid Outbox state: ${state}`);
  }

  return path.join(OUTBOX_ROOT_DIR, state);
}

/**
 * Lấy đường dẫn file theo Job ID và trạng thái.
 */
function getOutboxFilePath(jobId, state) {
  validateJobId(jobId);

  return path.join(
    getStateDirectory(state),
    `${jobId}${OUTBOX_FILE_EXTENSION}`,
  );
}

/**
 * Tạo đầy đủ các thư mục Outbox nếu chưa tồn tại.
 */
export async function ensureOutboxDirectories() {
  for (const state of OUTBOX_DIRECTORIES) {
    await fs.mkdir(getStateDirectory(state), {
      recursive: true,
    });
  }
}

/**
 * Tìm message của một Job trong tất cả trạng thái.
 *
 * Không chỉ kiểm tra pending vì message có thể đã được
 * Dispatcher chuyển sang processing, published hoặc failed.
 */
export async function findOutboxMessage(jobId) {
  validateJobId(jobId);

  for (const state of OUTBOX_DIRECTORIES) {
    const filePath = getOutboxFilePath(jobId, state);

    try {
      const stat = await fs.stat(filePath);

      if (stat.isFile()) {
        return {
          exists: true,
          jobId,
          state,
          filePath,
        };
      }
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
    }
  }

  return {
    exists: false,
    jobId,
    state: null,
    filePath: null,
  };
}

/**
 * Ghi message vào pending bằng cơ chế atomic no-overwrite.
 *
 * Quy trình:
 * 1. Kiểm tra Job đã có message chưa.
 * 2. Ghi JSON vào file tạm.
 * 3. Flush dữ liệu xuống filesystem.
 * 4. Tạo hard link tới file chính thức.
 * 5. Xóa file tạm.
 *
 * fs.link() không ghi đè file đích nếu file đã tồn tại.
 */
export async function writePendingMessage(jobId, message) {
  validateJobId(jobId);

  await ensureOutboxDirectories();

  const existing = await findOutboxMessage(jobId);

  if (existing.exists) {
    return {
      created: false,
      ...existing,
    };
  }

  const directory = getStateDirectory(OUTBOX_STATES.PENDING);

  const finalPath = getOutboxFilePath(jobId, OUTBOX_STATES.PENDING);

  const tempPath = path.join(directory, `.${jobId}.${randomUUID()}.tmp`);

  let fileHandle;

  try {
    fileHandle = await fs.open(tempPath, "wx");

    await fileHandle.writeFile(`${JSON.stringify(message, null, 2)}\n`, "utf8");

    await fileHandle.sync();

    await fileHandle.close();
    fileHandle = null;

    // Atomic no-overwrite.
    // Nếu finalPath tồn tại, fs.link sẽ báo EEXIST.
    await fs.link(tempPath, finalPath);

    await fs.unlink(tempPath);

    return {
      created: true,
      jobId,
      state: OUTBOX_STATES.PENDING,
      filePath: finalPath,
    };
  } catch (error) {
    if (fileHandle) {
      await fileHandle.close().catch(() => {});
    }

    await fs.unlink(tempPath).catch(() => {});

    // Một process khác có thể đã tạo file trước.
    const existingAfterError = await findOutboxMessage(jobId);

    if (existingAfterError.exists) {
      return {
        created: false,
        ...existingAfterError,
      };
    }

    throw error;
  }
}
