
import { metadataPool } from "./db.js";

export async function findEnabledBackupPlans() {
  const query = `
    SELECT
      bp.id AS plan_id,
      bp.name AS plan_name,
      bp.enabled,
      bp.schedule_cron,
      bp.timezone,
      bp.backup_type,
      bp.retention_days,
      bp.storage_target,

      dc.id AS connection_id,
      dc.name AS connection_name,
      dc.environment,
      dc.engine,
      dc.runtime_type,
      dc.host,
      dc.port,
      dc.database_name,
      dc.credential_ref,
      dc.status AS connection_status

    FROM backup_plans bp
    INNER JOIN db_connections dc
      ON dc.id = bp.connection_id

    WHERE bp.enabled = TRUE

    ORDER BY bp.created_at ASC;
  `;

  const result = await metadataPool.query(query);

  return result.rows;
}

export async function findBackupPlanById(id) {
  const query = `
    SELECT
      bp.id AS plan_id,
      bp.name AS plan_name,
      bp.enabled,
      bp.schedule_cron,
      bp.timezone,
      bp.backup_type,
      bp.retention_days,
      bp.storage_target,

      dc.id AS connection_id,
      dc.name AS connection_name,
      dc.environment,
      dc.engine,
      dc.runtime_type,
      dc.host,
      dc.port,
      dc.database_name,
      dc.credential_ref,
      dc.status AS connection_status

    FROM backup_plans bp
    INNER JOIN db_connections dc
      ON dc.id = bp.connection_id

    WHERE bp.id = $1;
  `;

  const result = await metadataPool.query(query, [id]);

  return result.rows[0] ?? null;
}
