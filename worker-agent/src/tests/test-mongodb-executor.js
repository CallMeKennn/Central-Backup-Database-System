import "dotenv/config";
import { executeMongoBackup } from "../executors/mongodb.executor.js";

const connection = {
  engine: "MONGODB",
  connectionString: process.env.MONGODB_TEST_URI,
};

console.log({
  connection: {
    engine: connection.engine,
    host: connection.host,
    databaseName: connection.databaseName,
  },
});

const result = await executeMongoBackup(connection, {
  jobId: "mongodb-test-001",
  outputDir: "./backups",
  timeoutMs: 600000,
});

console.log("MongoDB backup result:");
console.log({
  jobId: result.jobId,
  fileName: result.fileName,
  fileSizeBytes: result.fileSizeBytes,
  checksum: result.checksum,
  engine: result.engine,
  format: result.format,
  completedAt: result.completedAt,
});
