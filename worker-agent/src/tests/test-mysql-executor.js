import { executeMySQLBackup } from "../executors/mysql.executor.js";

const connection = {
  engine: "MYSQL",
    connectionString: process.env.MYSQL_TEST_URI,
};

console.log({ connection });

if (!connection.connectionString) {
  throw new Error("MYSQL_TEST_URI is missing in environment.");
}

console.log({
  connection: {
    engine: connection.engine,
    host: new URL(connection.connectionString).hostname,
    databaseName: decodeURIComponent(
      new URL(connection.connectionString).pathname.replace(/^\/+/, ""),
    ),
  },
});

const result = await executeMySQLBackup(connection, {
  jobId: "mysql-test-001",
  outputDir: "./backups",
  timeoutMs: 600000,
});

console.log("MySQL backup result:");

console.log({
  jobId: result.jobId,
  fileName: result.fileName,
  fileSizeBytes: result.fileSizeBytes,
  checksum: result.checksum,
  engine: result.engine,
  format: result.format,
  completedAt: result.completedAt,
});
