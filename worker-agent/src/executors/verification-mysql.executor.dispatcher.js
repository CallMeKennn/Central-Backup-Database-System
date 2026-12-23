import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import os from "node:os";
import { createMySQLDumpFilterStream } from "../utils/mysql-dump-filter.js";

function temporaryDatabaseName(jobId) {
  const safeId = String(jobId || "").replace(/[^a-zA-Z0-9]/g, "");

  if (!safeId) {
    throw new Error("Invalid Verification Job ID.");
  }

  return `srm_verify_${safeId.slice(-20)}`.toLowerCase();
}

function parseConnectionString(connection) {
  if (!connection?.connectionString) {
    throw new Error("Missing MySQL connectionString.");
  }

  const url = new URL(connection.connectionString);

  if (url.protocol !== "mysql:" || !url.hostname) {
    throw new Error("Invalid MySQL connection URI.");
  }

  const databaseName = decodeURIComponent(url.pathname.replace(/^\/+/, ""));

  if (!databaseName) {
    throw new Error("MySQL databaseName is required.");
  }

  const port = Number(url.port || 3306);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid MySQL port.");
  }

  const username = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);

  if (!username) {
    throw new Error("MySQL username is required.");
  }

  return {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port,
    username,
    password,
    databaseName,
  };
}

function quoteIdentifier(value) {
  return `\`${String(value).replace(/`/g, "``")}\``;
}

function quoteOptionValue(value) {
  const stringValue = String(value ?? "");

  if (/[\r\n\0]/.test(stringValue)) {
    throw new Error("Invalid MySQL option value.");
  }

  return `"${stringValue.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: options.env || process.env,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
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
        const error = new Error(`${command} timed out after ${timeoutMs}ms.`);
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

      finish(null, {
        stdout,
        stderr,
        exitCode: code,
      });
    });

    if (options.inputPath && typeof options.createInputFilter === "function") {
      // Stream directly through the Buffer-safe filter into mysql.stdin (no intermediate file).
      const sourceStream = createReadStream(options.inputPath);
      const filterStream = options.createInputFilter();
      pipeline(sourceStream, filterStream, child.stdin).catch((error) => {
        if (!settled) {
          // Immediately terminate mysql so no statement runs against an unexpected DB.
          try {
            child.stdin.destroy();
          } catch {}
          child.kill("SIGKILL");
          const wrapped = new Error(
            error?.code === "UNEXPECTED_USE_DATABASE"
              ? error.message
              : `Cannot stream SQL dump to ${command}: ${error.message}`,
          );
          wrapped.code = error?.code || "STREAM_FILTER_FAILED";
          wrapped.stderr = stderr;
          finish(wrapped);
        }
      });
    } else if (options.inputPath) {
      pipeline(createReadStream(options.inputPath), child.stdin).catch(
        (error) => {
          if (!settled) {
            child.kill("SIGTERM");
            finish(
              new Error(
                `Cannot stream SQL dump to ${command}: ${error.message}`,
              ),
            );
          }
        },
      );
    } else {
      child.stdin.end();
    }
  });
}

function buildMySQLConfigContent(conn) {
  return [
    "[client]",
    `host=${quoteOptionValue(conn.host)}`,
    `port=${conn.port}`,
    `user=${quoteOptionValue(conn.username)}`,
    `password=${quoteOptionValue(conn.password)}`,
    "protocol=tcp",
    "default-character-set=utf8mb4",
    "",
  ].join("\n");
}

async function removeTemporaryFiles(tempDir) {
  await rm(tempDir, {
    recursive: true,
    force: true,
  });
}

export async function verifyMySQLRestore(
  connection,
  backupResult,
  jobId,
  options = {},
) {
  if (!jobId) {
    throw new Error("Missing Verification Job ID.");
  }

  if (!backupResult?.filePath) {
    throw new Error("Missing MySQL backup file path.");
  }

  const backupFile = await stat(backupResult.filePath);

  if (!backupFile.isFile() || backupFile.size <= 0) {
    throw new Error("MySQL backup file is missing or empty.");
  }

  const mysql = parseConnectionString(connection);
  const verifyMysql = options.verifyConnectionString
    ? parseConnectionString({
        connectionString: options.verifyConnectionString,
      })
    : mysql;
  const tempDatabase = temporaryDatabaseName(jobId);

  const timeoutMs = options.restoreTimeoutMs ?? 3600000;

  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "system-srm-mysql-verify-"),
  );

  const sourceConfigPath = path.join(tempDir, "mysql-source.cnf");
  const verifyConfigPath = path.join(tempDir, "mysql-verify.cnf");

  let created = false;
  let verificationResult = null;
  let verificationError = null;
  let cleanupError = null;

  const env = {
    ...process.env,
  };

  try {
    await writeFile(sourceConfigPath, buildMySQLConfigContent(mysql), {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });

    await writeFile(verifyConfigPath, buildMySQLConfigContent(verifyMysql), {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });

    // --defaults-extra-file must be the first MySQL client option.
    const sourceConfigArgs = [
      `--defaults-extra-file=${sourceConfigPath}`,
      "--default-character-set=utf8mb4",
    ];
    const verifyConfigArgs = [
      `--defaults-extra-file=${verifyConfigPath}`,
      "--default-character-set=utf8mb4",
    ];

    // 1. Create isolated temporary database on verify server.
    await runCommand(
      "mysql",
      [
        ...verifyConfigArgs,
        "--execute",
        `CREATE DATABASE ${quoteIdentifier(tempDatabase)}`,
      ],
      {
        env,
        timeoutMs: 60000,
      },
    );

    created = true;

    // 2. Expected table count ALWAYS comes from the source database.
    const sourceTableResult = await runCommand(
      "mysql",
      [
        ...sourceConfigArgs,
        "--database",
        mysql.databaseName,
        "--batch",
        "--skip-column-names",
        "--execute",
        `SELECT COUNT(*) FROM information_schema.tables
         WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`,
      ],
      {
        env,
        timeoutMs: 60000,
      },
    );
    const expectedTableCount = Number(sourceTableResult.stdout.trim());

    // 3. Filter Buffer-by-Buffer and pipe directly into mysql (no intermediate verification.sql).
    const filterController = createMySQLDumpFilterStream({
      sourceDatabase: mysql.databaseName,
      tempDatabase,
    });

    const restoreCommand = await runCommand(
      "mysql",
      [...verifyConfigArgs, "--binary-mode", "--database", tempDatabase],
      {
        env,
        inputPath: backupResult.filePath,
        createInputFilter: () => filterController.stream,
        timeoutMs,
      },
    );
    const rewriteEvidence = filterController.getStats();

    // 4. Verify that the temporary database on verify server is accessible.
    const tableResult = await runCommand(
      "mysql",
      [
        ...verifyConfigArgs,
        "--batch",
        "--skip-column-names",
        "--execute",
        `SELECT COUNT(*) FROM information_schema.tables
         WHERE table_schema = '${tempDatabase}' AND table_type = 'BASE TABLE'`,
      ],
      {
        env,
        timeoutMs: 60000,
      },
    );

    const tableCount = Number(tableResult.stdout.trim());

    if (!Number.isInteger(tableCount) || tableCount <= 0) {
      throw new Error(
        `MySQL restore verification failed: expected at least one table in ${tempDatabase}, received "${tableResult.stdout.trim()}".`,
      );
    }

    verificationResult = {
      restore_database: tempDatabase,
      restore_completed: true,
      exit_code: restoreCommand.exitCode,
      stderr: restoreCommand.stderr,
      method: "mysql",
      format: "sql",
      database_accessible: true,
      expected_table_count: expectedTableCount,
      table_count: tableCount,
      rewrite: rewriteEvidence,
    };
  } catch (error) {
    verificationError = error;
  } finally {
    // 5. Always attempt to remove the temporary database on verify server.
    if (created) {
      try {
        await runCommand(
          "mysql",
          [
            `--defaults-extra-file=${verifyConfigPath}`,
            "--execute",
            `DROP DATABASE IF EXISTS ${quoteIdentifier(tempDatabase)}`,
          ],
          {
            env,
            timeoutMs: 60000,
          },
        );
      } catch (error) {
        cleanupError = error;
      }
    }

    // Remove temporary credential files.
    try {
      await removeTemporaryFiles(tempDir);
    } catch (error) {
      cleanupError ??= error;
    }
  }

  // Cleanup failure must never be reported as successful verification.
  if (verificationError && cleanupError) {
    throw new Error(
      `MySQL restore verification failed: ${verificationError.message}. Cleanup also failed: ${cleanupError.message}`,
    );
  }

  if (cleanupError) {
    throw new Error(
      `MySQL verification cleanup failed: ${cleanupError.message}`,
    );
  }

  if (verificationError) {
    throw verificationError;
  }

  return verificationResult;
}
