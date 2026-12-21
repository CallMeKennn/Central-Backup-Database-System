import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { MongoClient } from "mongodb";

function temporaryDatabaseName(jobId) {
  const safeId = String(jobId || "").replace(/[^a-zA-Z0-9]/g, "");

  if (!safeId) {
    throw new Error("Invalid Verification Job ID.");
  }

  return `srm_verify_${safeId.slice(-20)}`;
}

function parseConnectionString(connection) {
  if (!connection?.connectionString) {
    throw new Error("Missing MongoDB connectionString.");
  }

  const url = new URL(connection.connectionString);

  if (!["mongodb:", "mongodb+srv:"].includes(url.protocol)) {
    throw new Error("Invalid MongoDB connection protocol.");
  }

  const databaseName = decodeURIComponent(url.pathname.replace(/^\/+/, ""));

  if (!databaseName) {
    throw new Error("MongoDB databaseName is required.");
  }

  return { url, databaseName };
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: options.env || process.env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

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

    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-16000);
    });

    child.on("error", (error) => {
      const commandError = new Error(
        error.code === "ENOENT"
          ? `${command} was not found in PATH.`
          : error.message,
      );
      commandError.code =
        error.code === "ENOENT" ? "COMMAND_NOT_FOUND" : "COMMAND_START_FAILED";
      commandError.exitCode = null;
      commandError.stderr = stderr;
      finish(commandError);
    });

    child.on("close", (code, signal) => {
      if (timedOut) {
        const error = new Error(`${command} timed out.`);
        error.code = "COMMAND_TIMEOUT";
        error.exitCode = null;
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

      finish(null, { exitCode: code, stderr });
    });
  });
}

export async function verifyMongoRestore(
  connection,
  backupResult,
  jobId,
  options = {},
) {
  if (!jobId) {
    throw new Error("Missing Verification Job ID.");
  }

  const { url: sourceUrl, databaseName } = parseConnectionString(connection);

  const tempDatabase = temporaryDatabaseName(jobId);

  const timeoutMs = options.restoreTimeoutMs ?? 3600000;

  const tempDir = await mkdtemp(
    path.join(os.tmpdir(), "system-srm-mongo-verify-"),
  );

  const configPath = path.join(tempDir, "mongorestore.yml");

  let cleanupError = null;
  let client = null;
  let expectedCollectionCount = null;

  try {
    // Keep MongoDB credentials out of process arguments.
    await writeFile(
      configPath,
      `uri: ${JSON.stringify(sourceUrl.toString())}\n`,
      {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      },
    );

    client = new MongoClient(sourceUrl.toString(), {
      serverSelectionTimeoutMS: 60000,
    });

    await client.connect();

    const sourceCollections = await client
      .db(databaseName)
      .listCollections({}, { nameOnly: true })
      .toArray();
    expectedCollectionCount = sourceCollections.filter(
      (collection) => !collection.name.startsWith("system."),
    ).length;

    const restoreArgs = [
      `--config=${configPath}`,
      `--archive=${backupResult.filePath}`,
      "--nsFrom",
      `${databaseName}.*`,
      "--nsTo",
      `${tempDatabase}.*`,
      "--nsExclude",
      `${databaseName}.system.*`,
      "--nsExclude",
      `${tempDatabase}.system.*`,
      "--drop",
    ];

    const restoreCommand = await runCommand("mongorestore", restoreArgs, {
      timeoutMs,
    });

    const database = client.db(tempDatabase);
    const collections = (
      await database.listCollections({}, { nameOnly: true }).toArray()
    ).filter((collection) => !collection.name.startsWith("system."));

    if (collections.length === 0) {
      throw new Error("Restored MongoDB database has no collections.");
    }

    return {
      restore_database: tempDatabase,
      restore_completed: true,
      exit_code: restoreCommand.exitCode,
      stderr: restoreCommand.stderr,
      method: "mongorestore",
      format: "bson_archive",
      database_accessible: true,
      expected_table_count: expectedCollectionCount,
      collection_count: collections.length,
      collections: collections.map((collection) => collection.name),
    };
  } finally {
    try {
      client ??= new MongoClient(sourceUrl.toString(), {
        serverSelectionTimeoutMS: 60000,
      });

      await client.connect();

      const dropped = await client.db(tempDatabase).dropDatabase();

      if (!dropped) {
        throw new Error("MongoDB dropDatabase failed.");
      }
    } catch (error) {
      cleanupError = error;
    } finally {
      await client?.close().catch((error) => {
        cleanupError ??= error;
      });
    }

    try {
      await rm(tempDir, {
        recursive: true,
        force: true,
      });
    } catch (error) {
      cleanupError ??= error;
    }

    if (cleanupError) {
      throw new Error(
        `MongoDB verification cleanup failed: ${cleanupError.message}`,
      );
    }
  }
}
