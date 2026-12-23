import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createWriteStream } from "node:fs";
import path from "node:path";
import os from "node:os";
import { pipeline } from "node:stream/promises";
import { createHashingPassThrough } from "../utils/hash-stream.js";

function parseMySQLUri(connectionString) {
  if (typeof connectionString !== "string" || !connectionString.trim()) {
    throw new Error("MySQL connectionString is required.");
  }

  let uri;

  try {
    uri = new URL(connectionString);
  } catch {
    throw new Error("Invalid MySQL connection URI.");
  }

  if (uri.protocol !== "mysql:") {
    throw new Error("MySQL URI must use mysql://.");
  }

  if (!uri.hostname) {
    throw new Error("MySQL URI hostname is missing.");
  }

  const databaseName = decodeURIComponent(
    uri.pathname.replace(/^\/+/, "")
  );

  if (!databaseName) {
    throw new Error(
      "MySQL URI must specify a database name. Dumping all databases is not allowed."
    );
  }

  return {
    host: uri.hostname,
    port: Number(uri.port || 3306),
    username: decodeURIComponent(uri.username),
    password: decodeURIComponent(uri.password),
    databaseName,
  };
}

function safeJobId(jobId) {
  const value = String(jobId || "").trim();

  if (!/^[a-zA-Z0-9_-]+$/.test(value)) {
    throw new Error("Invalid jobId.");
  }

  return value;
}

function quoteOptionValue(value) {
  const stringValue = String(value ?? "");

  if (/[\r\n\0]/.test(stringValue)) {
    throw new Error("MySQL option value contains invalid characters.");
  }

  return `"${stringValue
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')}"`;
}

function runMySQLDump(args, filePath, timeoutMs) {
  return new Promise((resolve, reject) => {
    const hasher = createHashingPassThrough("sha256");
    const child = spawn("mysqldump", args, {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    let timedOut = false;
    let settled = false;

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
            "mysqldump was not found. Install MySQL 8.x Client Tools and add mysqldump to PATH."
          )
        );
        return;
      }

      finish(error);
    });

    // Compute SHA-256 in-flight while streaming mysqldump stdout to disk.
    const outputPipeline = pipeline(
      child.stdout,
      hasher.stream,
      createWriteStream(filePath, {
        flags: "wx",
        mode: 0o600,
      }),
    );

    outputPipeline.catch((error) => {
      child.kill();
      finish(error);
    });

    child.on("close", async (code) => {
      try {
        await outputPipeline;

        if (timedOut) {
          finish(
            new Error(`MySQL backup timed out after ${timeoutMs} ms.`)
          );
          return;
        }

        if (code !== 0) {
          finish(
            new Error(
              `mysqldump exited with code ${code}. ${stderr.trim()}`
            )
          );
          return;
        }

        finish(null, {
          checksum: hasher.digest(),
          bytesWritten: hasher.getBytesWritten(),
        });
      } catch (error) {
        finish(error);
      }
    });
  });
}

/**
 * Execute MySQL Full Backup.
 *
 * Output:
 *   <outputDir>/<jobId>.sql
 *
 * Format:
 *   SQL
 */
export async function executeMySQLBackup(connection, options = {}) {
  const jobId = safeJobId(options.jobId);
  const outputDir = options.outputDir;

  if (!outputDir) {
    throw new Error("MySQL backup outputDir is required.");
  }

  const timeoutMs = options.timeoutMs ?? 3_600_000;

  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("timeoutMs must be a positive integer.");
  }

  const mysql = parseMySQLUri(connection?.connectionString);

  await mkdir(outputDir, { recursive: true });

  const fileName = `${jobId}.sql`;
  const filePath = path.resolve(outputDir, fileName);

  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "system-srm-mysql-")
  );

  const configPath = path.join(tempDir, "mysqldump.cnf");

  try {
    const configContent = [
      "[client]",
      `host=${quoteOptionValue(mysql.host)}`,
      `port=${mysql.port}`,
      `user=${quoteOptionValue(mysql.username)}`,
      `password=${quoteOptionValue(mysql.password)}`,
      "protocol=tcp",
      "",
    ].join("\n");

    await writeFile(configPath, configContent, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });

    const args = [
      `--defaults-extra-file=${configPath}`,
      "--single-transaction",
      "--quick",
      "--routines",
      "--events",
      "--triggers",
      "--hex-blob",
      "--set-gtid-purged=OFF",
      "--databases",
      mysql.databaseName,
    ];

    const dumpStartedAt = Date.now();
    const { checksum } = await runMySQLDump(args, filePath, timeoutMs);
    const dumpMs = Date.now() - dumpStartedAt;

    const backupStat = await stat(filePath);

    if (!backupStat.isFile() || backupStat.size === 0) {
      throw new Error("MySQL backup artifact is empty or invalid.");
    }

    return {
      jobId,
      filePath,
      fileName,
      fileSizeBytes: backupStat.size,
      checksum,
      engine: "MYSQL",
      format: "sql",
      dumpMs,
      checksumMs: 0,
      checksumInDump: true,
      compressionConfig: "none",
      parallelismConfig: "dump=1",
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