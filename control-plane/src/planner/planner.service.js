import { CronExpressionParser } from "cron-parser";
import cuid from "cuid";
// Sử dụng pool Metadata DB hiện có của Control Plane.
// Điều chỉnh đường dẫn import theo file metadata DB trong project.
import { metadataPool } from "../metadata/db.js";
/**
 * Tạo Job cho lần chạy tiếp theo của một Backup Plan.
 */
async function createNextJob(plan, now = new Date()) {
  const timezone = plan.timezone || "UTC";

  // Tính lần chạy tiếp theo theo timezone của Backup Plan.
  const cron = CronExpressionParser.parse(plan.schedule_cron, {
    currentDate: now,
    tz: timezone,
  });

  const nextRun = cron.next().toDate();
  const jobId = cuid();
  const params = [
    jobId,
    plan.connection_id,
    plan.id,
    plan.backup_type || "FULL",
    nextRun,
  ];

  console.log("[Planner] INSERT backup_jobs", {
    planId: plan.id,
    paramsCount: params.length,
    params,
  });

  const result = await metadataPool.query(
    `
  INSERT INTO backup_jobs (
    id,
    connection_id,
    plan_id,
    status,
    backup_type,
    scheduled_at,
    trigger_type,
    progress,
    created_at
  )
  VALUES (
    $1,
    $2,
    $3,
    'QUEUED',
    $4,
    $5,
    'SCHEDULED',
    0,
    NOW()
  )
  ON CONFLICT (plan_id, scheduled_at)
  WHERE trigger_type = 'SCHEDULED'
    AND plan_id IS NOT NULL
    AND scheduled_at IS NOT NULL
  DO NOTHING
  RETURNING id, plan_id, scheduled_at;
  `,
    params,
  );

  console.log("[Planner] INSERT backup_jobs", {
    planId: plan.id,
    paramsCount: params.length,
    jobId,
    connectionId: plan.connection_id,
    backupType: plan.backup_type || "FULL",
    scheduledAt: nextRun,
  });

  if (result.rowCount === 0) {
    return {
      created: false,
      scheduledAt: nextRun,
    };
  }

  return {
    created: true,
    job: result.rows[0],
  };
}

/**
 * Planner đọc tất cả Backup Plan đang enabled
 * và đảm bảo mỗi Plan có Job cho lần chạy kế tiếp.
 */
export async function runPlannerOnce() {
  const plansResult = await metadataPool.query(
    `
    SELECT
      bp.id,
      bp.connection_id,
      bp.name,
      bp.schedule_cron,
      bp.timezone,
      bp.backup_type,
      bp.enabled,
      dc.name AS connection_name,
      dc.engine,
      dc.status AS connection_status
    FROM backup_plans bp
    JOIN db_connections dc
      ON dc.id = bp.connection_id
    WHERE bp.enabled = TRUE
    ORDER BY bp.created_at ASC
    `,
  );

  const plans = plansResult.rows;

  let createdCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const plan of plans) {
    try {
      const result = await createNextJob(plan);

      if (result.created) {
        createdCount++;

        console.log(`[Planner] Job created`, {
          planId: plan.id,
          connection: plan.connection_name,
          jobId: result.job.id,
          scheduledAt: result.job.scheduled_at,
        });
      } else {
        skippedCount++;
      }
    } catch (error) {
      failedCount++;

      console.error(
        `[Planner] Failed to process plan ${plan.id}`,
        error.message,
      );
    }
  }

  return {
    totalPlans: plans.length,
    createdCount,
    skippedCount,
    failedCount,
  };
}
