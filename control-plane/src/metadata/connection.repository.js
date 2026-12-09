import { metadataPool } from "./db.js";

export async function findAllConnections() {
  const query = `
    SELECT
      id,
      name,
      project,
      environment,
      host,
      port,
      database_name,
      engine,
      runtime_type,
      credential_ref,
      status,
      last_tested_at,
      last_test_result,
      created_at,
      updated_at
    FROM db_connections
    ORDER BY created_at DESC;
  `;

  const result = await metadataPool.query(query);

  return result.rows;
}

export async function findConnectionById(id) {
  const query = `
    SELECT
      id,
      name,
      project,
      environment,
      host,
      port,
      database_name,
      engine,
      runtime_type,
      credential_ref,
      status,
      last_tested_at,
      last_test_result,
      created_at,
      updated_at
    FROM db_connections
    WHERE id = $1;
  `;

  const result = await metadataPool.query(query, [id]);

  return result.rows[0] ?? null;
}