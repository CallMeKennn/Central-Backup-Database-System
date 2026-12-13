import { executePostgresBackup } from "./postgresql.executor.js";
// import { executeMongoBackup } from "./mongodb.executor.js";
// import { executeMySQLBackup } from "./mysql.executor.js";

const EXECUTORS = {
  POSTGRESQL: executePostgresBackup,
//   MONGODB: executeMongoBackup,
//   MYSQL: executeMySQLBackup,
};

export async function executeBackup(connection, options) {
  const engine = String(connection.engine || "")
    .trim()
    .toUpperCase();

  const executor = EXECUTORS[engine];

  if (!executor) {
    throw new Error(
      `Unsupported database engine: ${engine}`
    );
  }

  return await executor(connection, options);
}