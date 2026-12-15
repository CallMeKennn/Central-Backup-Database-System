import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";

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

async function calculateSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);

    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function runMySQLDump(args, filePath, timeoutMs) {
  return new Promise((resolve, reject) => {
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

    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);

      if (error) reject(error);
      else resolve();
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

    const outputPipeline = pipeline(
      child.stdout,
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

        finish();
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

    await runMySQLDump(args, filePath, timeoutMs);

    const backupStat = await stat(filePath);

    if (!backupStat.isFile() || backupStat.size === 0) {
      throw new Error("MySQL backup artifact is empty or invalid.");
    }

    const checksum = await calculateSha256(filePath);

    return {
      jobId,
      filePath,
      fileName,
      fileSizeBytes: backupStat.size,
      checksum,
      engine: "MYSQL",
      format: "sql",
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