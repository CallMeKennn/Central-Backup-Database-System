import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

function validateMongoUri(connectionString) {
  console.log("Validating MongoDB connection string:", connectionString);
  if (typeof connectionString !== "string" || !connectionString.trim()) {
    throw new Error("MongoDB connectionString is required.");
  }

  let uri;

  try {
    uri = new URL(connectionString);
  } catch {
    throw new Error("Invalid MongoDB connection URI.");
  }

  if (!["mongodb:", "mongodb+srv:"].includes(uri.protocol)) {
    throw new Error("MongoDB URI must use mongodb:// or mongodb+srv://.");
  }

  if (!uri.hostname) {
    throw new Error("MongoDB URI hostname is missing.");
  }

  const databaseName = decodeURIComponent(uri.pathname.replace(/^\/+/, ""));

  if (!databaseName) {
    throw new Error(
      "MongoDB URI must specify a database name. Dumping all databases is not allowed.",
    );
  }

  return { uri, databaseName };
}

function safeJobId(jobId) {
  const value = String(jobId || "").trim();

  if (!/^[a-zA-Z0-9_-]+$/.test(value)) {
    throw new Error("Invalid jobId.");
  }

  return value;
}

async function calculateSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);

    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function runMongoDump(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn("mongodump", args, {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });

    let stderr = "";
    let settled = false;
    let timedOut = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);

      if (error) reject(error);
      else resolve(result);
    }

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();

      if (stderr.length > 16_000) {
        stderr = stderr.slice(-16_000);
      }
    });

    child.on("error", (error) => {
      if (error.code === "ENOENT") {
        finish(
          new Error(
            "mongodump was not found. Install MongoDB Database Tools and add mongodump to PATH.",
          ),
        );
        return;
      }

      finish(error);
    });

    child.on("close", (code) => {
      if (timedOut) {
        finish(new Error(`MongoDB backup timed out after ${timeoutMs} ms.`));
        return;
      }

      if (code !== 0) {
        finish(
          new Error(`mongodump exited with code ${code}. ${stderr.trim()}`),
        );
        return;
      }

      finish(null, { exitCode: code });
    });
  });
}

/**
 * Execute MongoDB Full Backup.
 *
 * Output:
 *   <outputDir>/<jobId>.archive
 *
 * Format:
 *   BSON archive
 */
export async function executeMongoBackup(connection, options = {}) {
  const jobId = safeJobId(options.jobId);
  const outputDir = options.outputDir;

  if (!outputDir) {
    throw new Error("MongoDB backup outputDir is required.");
  }

  const timeoutMs = options.timeoutMs ?? 3_600_000;

  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("timeoutMs must be a positive integer.");
  }

  const connectionString = connection?.connectionString;
  validateMongoUri(connectionString);

  await mkdir(outputDir, { recursive: true });

  const fileName = `${jobId}.archive`;
  const filePath = path.resolve(outputDir, fileName);

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "system-srm-mongodb-"));

  const configPath = path.join(tempDir, "mongodump.yml");

  try {
    // JSON string is valid YAML double-quoted scalar.
    // Keep credentials out of process arguments and logs.
    const configContent = `uri: ${JSON.stringify(connectionString)}\n`;

    await writeFile(configPath, configContent, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });

    const args = [`--config=${configPath}`, `--archive=${filePath}`];

    await runMongoDump(args, timeoutMs);

    const backupStat = await stat(filePath);

    if (!backupStat.isFile() || backupStat.size === 0) {
      throw new Error("MongoDB backup artifact is empty or invalid.");
    }

    const checksum = await calculateSha256(filePath);

    return {
      jobId,
      filePath,
      fileName,
      fileSizeBytes: backupStat.size,
      checksum,
      engine: "MONGODB",
      format: "archive",
      completedAt: new Date().toISOString(),
    };
  } catch (error) {
    await rm(filePath, { force: true }).catch(() => {});
    throw error;
  } finally {
    await rm(tempDir, {
      recursive: true,
      force: true,
    }).catch(() => {});
  }
}
