import { decryptSecret } from "./credential.service.js";

export async function resolveConnection(dbPool, connectionId) {
  if (!connectionId) {
    throw new Error("Missing database connection ID.");
  }

  const result = await dbPool.query(
    `
      SELECT
        dc.id,
        dc.name,
        dc.project,
        dc.environment,
        dc.engine,
        dc.host,
        dc.port,
        dc.database_name,
        dc.runtime_type,
        dc.credential_ref,
        cr.ciphertext
      FROM db_connections dc
      LEFT JOIN database_credentials cr
        ON cr.id = dc.credential_ref
      WHERE dc.id = $1
      LIMIT 1
    `,
    [connectionId]
  );

  if (result.rows.length === 0) {
    throw new Error(
      `Database connection not found: ${connectionId}`
    );
  }

  const row = result.rows[0];

  if (!row.credential_ref || !row.ciphertext) {
    throw new Error(
      `Database credentials not found for connection: ${connectionId}`
    );
  }

  let connectionString;

  try {
    connectionString = decryptSecret(row.ciphertext);
  } catch {
    throw new Error(
      `Failed to decrypt credentials for connection: ${connectionId}`
    );
  }

  return {
    id: row.id,
    name: row.name,
    project: row.project,
    environment: row.environment,
    engine: String(row.engine).toUpperCase(),
    host: row.host,
    port: row.port,
    databaseName: row.database_name,
    runtimeType: row.runtime_type,

    // Connection URI đã giải mã.
    connectionString,
  };
}