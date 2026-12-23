import { Client } from "pg";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

function temporaryDatabaseName(jobId) {
  const safeId = String(jobId || "").replace(/[^a-zA-Z0-9]/g, "");

  if (!safeId) {
    throw new Error("Invalid Verification Job ID.");
  }

  return `srm_verify_${safeId.slice(-20)}`;
}

function parseConnectionString(connection) {
  if (!connection?.connectionString) {
    throw new Error("Missing PostgreSQL connectionString.");
  }

  const url = new URL(connection.connectionString);

  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("Invalid PostgreSQL connection protocol.");
  }

  if (!url.hostname || !url.username || !url.pathname.slice(1)) {
    throw new Error("Incomplete PostgreSQL connection information.");
  }

  return url;
}

function escapePgPass(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/:/g, "\\:");
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: options.env || process.env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const timeoutMs = options.timeoutMs ?? 3600000;

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (error) reject(error);
      else resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");

      const forceKill = setTimeout(() => {
        child.kill("SIGKILL");
      }, 5000);

      forceKill.unref?.();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout = (stdout + chunk.toString()).slice(-16000);
    });

    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-16000);
    });

    child.on("error", (error) => {
      const commandError = new Error(
        error.code === "ENOENT"
          ? `${command} was not found in PATH.`
          : `Cannot start ${command}: ${error.message}`,
      );
      commandError.code =
        error.code === "ENOENT" ? "COMMAND_NOT_FOUND" : "COMMAND_START_FAILED";
      commandError.exitCode = null;
      commandError.stderr = stderr;
      finish(commandError);
    });

    child.on("close", (code, signal) => {
      if (timedOut) {
        const error = new Error(`Command ${command} timed out.`);
        error.code = "COMMAND_TIMEOUT";
        error.exitCode = code;
        error.stderr = stderr;
        finish(error);
        return;
      }

      if (code !== 0) {
        const error = new Error(
          `${command} failed (exit code: ${code}, signal: ${signal}). ${stderr}`,
        );
        error.code = "COMMAND_FAILED";
        error.exitCode = code;
        error.stderr = stderr;
        finish(error);
        return;
      }

      finish(null, { stdout, stderr, exitCode: code });
    });
  });
}

export async function verifyPostgresRestore(
  connection,
  backupResult,
  jobId,
  options = {},
) {
  if (!jobId) {
    throw new Error("Missing Verification Job ID.");
  }

  const sourceUrl = parseConnectionString(connection);
  const verifyUrl = options.verifyConnectionString
    ? parseConnectionString({ connectionString: options.verifyConnectionString })
    : sourceUrl;
  const tempDatabase = temporaryDatabaseName(jobId);

  const timeoutMs = options.restoreTimeoutMs ?? 3600000;
  const pgRestoreJobs =
    Number.isInteger(options.pgRestoreJobs) && options.pgRestoreJobs > 0
      ? options.pgRestoreJobs
      : 1;

  const credentialDir = await mkdtemp(
    path.join(os.tmpdir(), "system-srm-pg-verify-"),
  );

  const pgPassFile = path.join(credentialDir, ".pgpass");

  const pgPassEntry = [
    escapePgPass(verifyUrl.hostname),
    escapePgPass(verifyUrl.port || "5432"),
    "*",
    escapePgPass(decodeURIComponent(verifyUrl.username)),
    escapePgPass(decodeURIComponent(verifyUrl.password)),
  ].join(":");

  let created = false;
  let cleanupError = null;

  const adminUrl = new URL(verifyUrl.toString());
  adminUrl.pathname = "/postgres";

  const restoreUrl = new URL(verifyUrl.toString());
  restoreUrl.pathname = `/${tempDatabase}`;

  // Password is provided through PGPASSFILE, not command arguments.
  restoreUrl.password = "";

  const admin = new Client({
    connectionString: adminUrl.toString(),
    connectionTimeoutMillis: 10000,
  });

  try {
    await writeFile(pgPassFile, `${pgPassEntry}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });

    await admin.connect();

    await admin.query(`CREATE DATABASE "${tempDatabase}"`);

    created = true;

    const env = {
      ...process.env,
      PGPASSFILE: pgPassFile,
    };

    for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey"]) {
      const value = verifyUrl.searchParams.get(key);

      if (!value) continue;

      const envKey = {
        sslmode: "PGSSLMODE",
        sslrootcert: "PGSSLROOTCERT",
        sslcert: "PGSSLCERT",
        sslkey: "PGSSLKEY",
      }[key];

      env[envKey] = value;
    }

    // Expected table count ALWAYS comes from the source database.
    const source = new Client({
      connectionString: sourceUrl.toString(),
      connectionTimeoutMillis: 10000,
    });
    let expectedTableCount;

    try {
      await source.connect();
      const sourceTables = await source.query(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
           AND table_type = 'BASE TABLE'`,
      );
      expectedTableCount = sourceTables.rowCount;
    } finally {
      await source.end().catch(() => {});
    }

    const restoreArgs = [
      "--exit-on-error",
      "--no-owner",
      "--no-privileges",
    ];
    if (pgRestoreJobs > 1) {
      restoreArgs.push(`--jobs=${pgRestoreJobs}`);
    }
    restoreArgs.push("--dbname", restoreUrl.toString(), backupResult.filePath);

    const restoreCommand = await runCommand("pg_restore", restoreArgs, {
      env,
      timeoutMs,
    });

    // Verify the temporary database on the verify server is accessible.
    const restored = new Client({
      host: verifyUrl.hostname,
      port: Number(verifyUrl.port || 5432),
      database: tempDatabase,
      user: decodeURIComponent(verifyUrl.username),
      password: decodeURIComponent(verifyUrl.password),
      connectionTimeoutMillis: 10000,
    });

    try {
      await restored.connect();

      const result = await restored.query(
        "SELECT current_database() AS database_name",
      );

      if (result.rows[0]?.database_name !== tempDatabase) {
        throw new Error("Restored database name does not match.");
      }

      const tableResult = await restored.query(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
           AND table_type = 'BASE TABLE'
         ORDER BY table_name`,
      );

      if (tableResult.rowCount === 0) {
        throw new Error(
          `PostgreSQL restore verification failed: no tables found in ${tempDatabase}.`,
        );
      }

      return {
        restore_database: tempDatabase,
        restore_completed: true,
        exit_code: restoreCommand.exitCode,
        stderr: restoreCommand.stderr,
        method: "pg_restore",
        format: "custom",
        database_accessible: true,
        expected_table_count: expectedTableCount,
        table_count: tableResult.rowCount,
        tables: tableResult.rows.map((row) => row.table_name),
      };
    } finally {
      await restored.end().catch(() => {});
    }
  } finally {
    if (created) {
      try {
        await admin.query(
          `DROP DATABASE IF EXISTS "${tempDatabase}" WITH (FORCE)`,
        );
      } catch (error) {
        cleanupError = error;
      }
    }

    await admin.end().catch((error) => {
      cleanupError ??= error;
    });

    try {
      await rm(credentialDir, {
        recursive: true,
        force: true,
      });
    } catch (error) {
      cleanupError ??= error;
    }

    if (cleanupError) {
      throw new Error(
        `PostgreSQL verification cleanup failed: ${cleanupError.message}`,
      );
    }
  }
}
