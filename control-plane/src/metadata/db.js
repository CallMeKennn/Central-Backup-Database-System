
import pg from "pg";
import { config } from "../config/env.js";

const { Pool } = pg;

export const metadataPool = new Pool({
  connectionString: config.databaseUrl,
  max: 5,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
});

metadataPool.on("error", (error) => {
  console.error(
    "Unexpected Metadata PostgreSQL error:",
    error.message
  );
});

export async function checkMetadataConnection() {
  await metadataPool.query("SELECT 1");
  return true;
}
