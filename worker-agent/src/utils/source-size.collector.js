import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Client as PgClient } from "pg";
import { MongoClient } from "mongodb";

function quoteOptionValue(value) {
  const stringValue = String(value ?? "");
  if (/[\r\n\0]/.test(stringValue)) {
    throw new Error("Invalid MySQL option value.");
  }
  return `"${stringValue.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

async function collectPostgresSourceSize(connectionString) {
  const client = new PgClient({
    connectionString,
    connectionTimeoutMillis: 15_000,
    query_timeout: 30_000,
  });
  try {
    await client.connect();
    // pg_table_size includes table data + TOAST + FSM/VM, EXCLUDES indexes.
    const result = await client.query(`
      SELECT COALESCE(SUM(pg_table_size(c.oid)), 0)::bigint AS data_size_bytes
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'm')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
    `);
    const raw = result.rows[0]?.data_size_bytes;
    return raw !== undefined && raw !== null ? Number(raw) : null;
  } finally {
    await client.end().catch(() => {});
  }
}

async function collectMySQLSourceSize(connectionString) {
  const url = new URL(connectionString);
  const databaseName = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (!databaseName) {
    throw new Error("MySQL databaseName is required to collect source size.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || 3306);
  const username = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "system-srm-mysql-size-"));
  const configPath = path.join(tempDir, "mysql.cnf");
  try {
    const configContent = [
      "[client]",
      `host=${quoteOptionValue(host)}`,
      `port=${port}`,
      `user=${quoteOptionValue(username)}`,
      `password=${quoteOptionValue(password)}`,
      "protocol=tcp",
      "",
    ].join("\n");

    await writeFile(configPath, configContent, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });

    return await new Promise((resolve, reject) => {
      const child = spawn(
        "mysql",
        [
          `--defaults-extra-file=${configPath}`,
          "--database",
          databaseName,
          "--batch",
          "--skip-column-names",
          "--execute",
          "SELECT COALESCE(SUM(data_length), 0) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'",
        ],
        {
          shell: false,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );

      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error("MySQL source size query timed out."));
      }, 30_000);
      timer.unref?.();

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk) => {
        stderr = (stderr + chunk.toString("utf8")).slice(-4000);
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          return reject(
            new Error(`mysql source size query failed (code ${code}): ${stderr.trim()}`),
          );
        }
        const parsed = Number(stdout.trim());
        resolve(Number.isFinite(parsed) && parsed >= 0 ? parsed : null);
      });
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function collectMongoSourceSize(connectionString) {
  const url = new URL(connectionString);
  const databaseName = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (!databaseName) {
    throw new Error("MongoDB databaseName is required to collect source size.");
  }

  const client = new MongoClient(connectionString, {
    serverSelectionTimeoutMS: 15_000,
    socketTimeoutMS: 30_000,
  });
  try {
    await client.connect();
    const stats = await client.db(databaseName).command({ dbStats: 1 });
    const dataSize = Number(stats?.dataSize);
    return Number.isFinite(dataSize) && dataSize >= 0 ? Math.round(dataSize) : null;
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * Collect logical data size (excluding indexes) from the source database.
 * Never throws so estimation metrics cannot break a backup job.
 */
export async function collectSourceDataSize(connection) {
  const engine = String(connection?.engine || "").trim().toUpperCase();
  const connectionString = connection?.connectionString;

  if (!connectionString) {
    return { sourceSizeBytes: null, error: "Missing connectionString" };
  }

  try {
    let sourceSizeBytes = null;
    if (engine === "POSTGRESQL") {
      sourceSizeBytes = await collectPostgresSourceSize(connectionString);
    } else if (engine === "MYSQL") {
      sourceSizeBytes = await collectMySQLSourceSize(connectionString);
    } else if (engine === "MONGODB") {
      sourceSizeBytes = await collectMongoSourceSize(connectionString);
    } else {
      return { sourceSizeBytes: null, error: `Unsupported engine: ${engine}` };
    }
    return { sourceSizeBytes, error: null };
  } catch (error) {
    console.warn(`[SourceSize] Failed to collect data size for ${engine}:`, error.message);
    return { sourceSizeBytes: null, error: error.message };
  }
}
