import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, writeFile, rm, stat, open } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

const execFileAsync = promisify(execFile);
let cachedZstdSupport = null;

async function detectMajorVersion(command) {
  try {
    const { stdout } = await execFileAsync(command, ["--version"], {
      windowsHide: true,
      timeout: 5000,
    });
    const match = String(stdout).match(/(\d+)\.\d+/);
    return match ? Number(match[1]) : 0;
  } catch {
    return 0;
  }
}

async function detectZstdBuildSupport() {
  if (cachedZstdSupport !== null) return cachedZstdSupport;

  const [dumpMajor, restoreMajor] = await Promise.all([
    detectMajorVersion("pg_dump"),
    detectMajorVersion("pg_restore"),
  ]);

  if (dumpMajor < 16 || restoreMajor < 16) {
    cachedZstdSupport = false;
    return false;
  }

  // Verify both pg_dump and pg_restore binaries actually support zstd compression.
  // Passing --compress=zstd:3 with an unreachable loopback port makes pg_dump validate
  // the compression spec before attempting network I/O; unsupported builds fail with
  // "this build does not support compression with zstd" / "unsupported compression".
  try {
    const probeArgs = [
      "--compress=zstd:3",
      "--no-password",
      "--host=127.0.0.1",
      "--port=1",
      "--username=probe",
      "--dbname=probe",
    ];
    const probeResult = await execFileAsync("pg_dump", probeArgs, {
      windowsHide: true,
      timeout: 5000,
    }).catch((err) => ({ stdout: err.stdout || "", stderr: err.stderr || "" }));
    const combined = `${probeResult.stdout}\n${probeResult.stderr}`;
    cachedZstdSupport = !/not supported|unsupported compression|invalid value for option.*compress/i.test(
      combined,
    );
  } catch {
    cachedZstdSupport = false;
  }

  return cachedZstdSupport;
}

export async function resolvePostgresCompressFlag(requested = "auto") {
  const mode = String(requested || "auto").trim().toLowerCase();
  if (mode !== "auto") {
    return mode;
  }
  const hasZstd = await detectZstdBuildSupport();
  return hasZstd ? "zstd:3" : "1";
}

/**
 * Escape các ký tự đặc biệt trong file .pgpass.
 */
function escapePgPass(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/:/g, "\\:");
}

async function calculateChecksum(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);

    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Parse PostgreSQL connection URI.
 */
function parseConnectionString(connectionString) {
  let url;

  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("Invalid PostgreSQL connection URI.");
  }

  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("Invalid PostgreSQL connection protocol.");
  }

  const config = {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)),
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };

  if (
    !config.host ||
    !config.database ||
    !config.username ||
    !Number.isInteger(config.port) ||
    config.port < 1 ||
    config.port > 65535
  ) {
    throw new Error("Incomplete PostgreSQL connection information.");
  }

  return { config, url };
}

/**
 * Thực thi pg_dump.
 */
function runPgDump(args, env, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn("pg_dump", args, {
      env,
      stdio: ["ignore", "ignore", "pipe"],
      shell: false,
    });

    let stderr = "";
    let settled = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");

      const forceKillTimer = setTimeout(() => {
        child.kill("SIGKILL");
      }, 5000);

      forceKillTimer.unref?.();
    }, timeoutMs);

    child.stderr.setEncoding("utf8");

    child.stderr.on("data", (chunk) => {
      // Giới hạn bộ nhớ khi pg_dump phát sinh nhiều log.
      stderr = (stderr + chunk).slice(-16000);
    });

    child.on("error", (error) => {
      if (settled) return;

      settled = true;
      clearTimeout(timer);

      reject(
        new Error(
          error.code === "ENOENT"
            ? "pg_dump is not installed or not found in PATH."
            : `Cannot start pg_dump: ${error.message}`,
        ),
      );
    });

    child.on("close", (code, signal) => {
      if (settled) return;

      settled = true;
      clearTimeout(timer);

      if (timedOut) {
        return reject(
          new Error(`PostgreSQL backup timed out after ${timeoutMs}ms.`),
        );
      }

      if (code !== 0) {
        return reject(
          new Error(
            `pg_dump failed (exit code: ${code}, signal: ${signal}).\n${stderr}`,
          ),
        );
      }

      resolve();
    });
  });
}

/**
 * PostgreSQL Backup Executor.
 *
 * @param {import("./executor.interface.js").BackupConnection} connection
 * @param {import("./executor.interface.js").BackupOptions} options
 */
export async function executePostgresBackup(connection, options) {
  const {
    jobId,
    outputDir,
    backupFormat = "custom",
    timeoutMs = 3600000,
    pgCompress = "auto",
  } = options || {};

  if (!connection?.connectionString) {
    throw new Error("Missing PostgreSQL connection string.");
  }

  if (!jobId || !outputDir) {
    throw new Error("Missing jobId or outputDir.");
  }

  if (backupFormat !== "custom") {
    throw new Error("Only custom backup format is supported.");
  }

  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("Invalid backup timeout.");
  }

  const { config, url } = parseConnectionString(connection.connectionString);

  // Chỉ sử dụng jobId an toàn để tạo filename.
  const safeJobId = String(jobId).replace(/[^a-zA-Z0-9_-]/g, "_");

  const fileName = `${safeJobId}-${Date.now()}.dump`;
  const filePath = path.join(outputDir, fileName);

  let credentialDir;

  try {
    console.log(`[PostgreSQL] Starting backup: ${jobId}`);

    await mkdir(outputDir, { recursive: true });

    // Tạo file credential tạm thời, không đưa password vào command line.
    credentialDir = await mkdtemp(path.join(os.tmpdir(), "system-srm-pgpass-"));

    const pgPassFile = path.join(credentialDir, ".pgpass");

    const pgPassContent = [
      escapePgPass(config.host),
      config.port,
      escapePgPass(config.database),
      escapePgPass(config.username),
      escapePgPass(config.password),
    ].join(":");

    await writeFile(pgPassFile, `${pgPassContent}\n`, {
      mode: 0o600,
    });

    // Tạo file backup với quyền truy cập hạn chế.
    const backupFile = await open(filePath, "wx", 0o600);
    await backupFile.close();

    const env = {
      ...process.env,
      PGPASSFILE: pgPassFile,
    };

    // Truyền các thiết lập SSL được khai báo trong URI.
    for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey"]) {
      const value = url.searchParams.get(key);

      if (value) {
        const envKey = {
          sslmode: "PGSSLMODE",
          sslrootcert: "PGSSLROOTCERT",
          sslcert: "PGSSLCERT",
          sslkey: "PGSSLKEY",
        }[key];

        env[envKey] = value;
      }
    }

    const compressSpec = await resolvePostgresCompressFlag(pgCompress);
    const args = [
      "--host",
      config.host,
      "--port",
      String(config.port),
      "--username",
      config.username,
      "--dbname",
      config.database,
      "--format=custom",
      `--compress=${compressSpec}`,
      "--no-password",
      "--no-owner",
      "--no-acl",
      "--file",
      filePath,
    ];

    const dumpStartedAt = Date.now();
    await runPgDump(args, env, timeoutMs);
    const dumpMs = Date.now() - dumpStartedAt;

    const backupStat = await stat(filePath);
    if (!backupStat.isFile() || backupStat.size === 0) {
      throw new Error("Backup file is missing or empty.");
    }

    const checksumStartedAt = Date.now();
    const checksum = await calculateChecksum(filePath);
    const checksumMs = Date.now() - checksumStartedAt;

    console.log(
      `[PostgreSQL] Backup completed: ${fileName} (${backupStat.size} bytes, compress=${compressSpec}, dump=${dumpMs}ms, checksum=${checksumMs}ms)`,
    );

    return {
      jobId,
      filePath,
      fileName,
      fileSizeBytes: backupStat.size,
      checksum,
      engine: "POSTGRESQL",
      format: "custom",
      dumpMs,
      checksumMs,
      checksumInDump: false,
      compressionConfig: `pg:${compressSpec}`,
      parallelismConfig: "dump=1",
      completedAt: new Date().toISOString(),
    };  
  } catch (error) {
    // Không để lại file backup lỗi hoặc chưa hoàn chỉnh.
    await rm(filePath, { force: true }).catch(() => {});

    throw error;
  } finally {
    // Xóa credential tạm sau khi pg_dump kết thúc.
    if (credentialDir) {
      await rm(credentialDir, {
        recursive: true,
        force: true,
      }).catch((error) => {
        console.error(
          "[PostgreSQL] Cannot remove temporary credential directory:",
          error.message,
        );
      });
    }
  }
}
