import pg from "pg";
import { workerConfig } from "../config/worker.config.js";

const { Pool } = pg;

export function createDatabasePool() {
  return new Pool({
    ...workerConfig.database,
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
  });
}
