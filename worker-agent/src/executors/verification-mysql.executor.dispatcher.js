import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm, stat } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import os from "node:os";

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

    if (options.inputPath) {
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

/**
 * Rewrite a MySQL dump so it can only restore into the temporary database.
 *
 * - Removes CREATE DATABASE statements.
 * - Removes DROP DATABASE statements.
 * - Rewrites USE `source_database` to USE `temporary_database`.
 * - Rejects USE statements targeting any unexpected database.
 *
 * Supports both:
 * - mysqldump --databases database_name
 * - mysqldump database_name
 */
async function rewriteMySQLDump(
  sourcePath,
  destinationPath,
  sourceDatabase,
  tempDatabase,
) {
  const sourceIdentifier = String(sourceDatabase);
  const tempIdentifier = quoteIdentifier(tempDatabase);

  let buffer = "";
  let createDatabaseCount = 0;
  let dropDatabaseCount = 0;
  let useDatabaseCount = 0;

  function transformLine(line) {
    // Remove database-level DDL from the source dump.
    if (/^\s*CREATE\s+DATABASE\b/i.test(line)) {
      createDatabaseCount++;
      return "";
    }

    if (/^\s*DROP\s+DATABASE\b/i.test(line)) {
      dropDatabaseCount++;
      return "";
    }

    // Support both quoted and unquoted USE statements.
    const useMatch = line.match(
      /^(\s*USE\s+)(?:`((?:``|[^`])+)`|([a-zA-Z0-9_$.-]+))(\s*;.*)$/i,
    );

    if (useMatch) {
      const databaseInDump =
        useMatch[2] !== undefined
          ? useMatch[2].replace(/``/g, "`")
          : useMatch[3];

      if (databaseInDump !== sourceIdentifier) {
        throw new Error(
          `Unexpected USE database in MySQL dump: ${databaseInDump}. Expected: ${sourceIdentifier}.`,
        );
      }

      useDatabaseCount++;

      return `${useMatch[1]}${tempIdentifier}${useMatch[4]}`;
    }

    return line;
  }

  const transformer = new Transform({
    transform(chunk, encoding, callback) {
      try {
        buffer += chunk.toString("utf8");

        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";

        const output = lines
          .map(transformLine)
          .filter((line) => line !== "")
          .join("\n");

        callback(null, output ? `${output}\n` : "");
      } catch (error) {
        callback(error);
      }
    },

    flush(callback) {
      try {
        if (buffer.length > 0) {
          const line = transformLine(buffer);

          if (line !== "") {
            this.push(line);
          }
        }

        callback();
      } catch (error) {
        callback(error);
      }
    },
  });

  await pipeline(
    createReadStream(sourcePath),
    transformer,
    createWriteStream(destinationPath, {
      flags: "wx",
      mode: 0o600,
    }),
  );

  return {
    create_database_statements_removed: createDatabaseCount,
    drop_database_statements_removed: dropDatabaseCount,
    use_database_statements_rewritten: useDatabaseCount,
    target_database: tempDatabase,
  };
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
  const tempDatabase = temporaryDatabaseName(jobId);

  const timeoutMs = options.restoreTimeoutMs ?? 3600000;

  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "system-srm-mysql-verify-"),
  );

  const configPath = path.join(tempDir, "mysql.cnf");
  const transformedPath = path.join(tempDir, "verification.sql");

  let created = false;
  let verificationResult = null;
  let verificationError = null;
  let cleanupError = null;

  const env = {
    ...process.env,
  };

  try {
    const configContent = [
      "[client]",
      `host=${quoteOptionValue(mysql.host)}`,
      `port=${mysql.port}`,
      `user=${quoteOptionValue(mysql.username)}`,
      `password=${quoteOptionValue(mysql.password)}`,
      "protocol=tcp",
      "default-character-set=utf8mb4",
      "",
    ].join("\n");

    await writeFile(configPath, configContent, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });

    // --defaults-extra-file must be the first MySQL client option.
    const configArgs = [
      `--defaults-extra-file=${configPath}`,
      "--default-character-set=utf8mb4",
    ];

    // 1. Create isolated temporary database.
    await runCommand(
      "mysql",
      [
        ...configArgs,
        "--execute",
        `CREATE DATABASE ${quoteIdentifier(tempDatabase)}`,
      ],
      {
        env,
        timeoutMs: 60000,
      },
    );

    created = true;

    // 2. Rewrite source database references.
    const rewriteEvidence = await rewriteMySQLDump(
      backupResult.filePath,
      transformedPath,
      mysql.databaseName,
      tempDatabase,
    );

    const sourceTableResult = await runCommand(
      "mysql",
      [
        ...configArgs,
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

    // 3. Restore only into the temporary database.
    const restoreCommand = await runCommand(
      "mysql",
      [...configArgs, "--binary-mode", "--database", tempDatabase],
      {
        env,
        inputPath: transformedPath,
        timeoutMs,
      },
    );

    // 4. Verify that the temporary database is accessible.
    const tableResult = await runCommand(
      "mysql",
      [
        ...configArgs,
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
    // 5. Always attempt to remove the temporary database.
    if (created) {
      try {
        await runCommand(
          "mysql",
          [
            `--defaults-extra-file=${configPath}`,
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

    // Remove temporary SQL dump and credential file.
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
