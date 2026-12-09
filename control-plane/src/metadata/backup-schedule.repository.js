import { metadataPool } from "./db.js";

export async function findConnectionById(connectionId) {
  const result = await metadataPool.query(
    `SELECT id, name, status FROM db_connections WHERE id = $1`,
    [connectionId]
  );
  return result.rows[0] ?? null;
}

export async function upsertBackupSchedule(payload) {
  const {
    id,
    name,
    connection_id,
    schedule_cron,
    timezone = "UTC",
    backup_type = "FULL",
    retention_days = 30,
    storage_target = null,
    enabled = true,
  } = payload;

  const query = `
    INSERT INTO backup_plans (
      id,
      name,
      connection_id,
      schedule_cron,
      timezone,
      backup_type,
      retention_days,
      storage_target,
      enabled,
      created_at,
      updated_at
    )
    VALUES (
      COALESCE($1::text, gen_random_uuid()::text),
      $2,
      $3,
      $4,
      $5,
      $6::backup_type,
      $7,
      $8,
      $9,
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      connection_id = EXCLUDED.connection_id,
      schedule_cron = EXCLUDED.schedule_cron,
      timezone = EXCLUDED.timezone,
      backup_type = EXCLUDED.backup_type,
      retention_days = EXCLUDED.retention_days,
      storage_target = EXCLUDED.storage_target,
      enabled = EXCLUDED.enabled,
      updated_at = NOW()
    RETURNING *;
  `;

  const values = [
    id ?? null,
    name,
    connection_id,
    schedule_cron,
    timezone,
    backup_type,
    retention_days,
    storage_target,
    enabled,
  ];

  const result = await metadataPool.query(query, values);
  return result.rows[0];
}

export async function listBackupSchedules() {
  const result = await metadataPool.query(
    `SELECT * FROM backup_plans ORDER BY created_at DESC`
  );
  return result.rows;
}