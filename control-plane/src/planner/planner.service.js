import cuid from "cuid";
import { metadataPool } from "../metadata/db.js";

const TIMEZONE = "Asia/Ho_Chi_Minh";

function localParts(now) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  const weekdayMap = {
    Mon: "MON",
    Tue: "TUE",
    Wed: "WED",
    Thu: "THU",
    Fri: "FRI",
    Sat: "SAT",
    Sun: "SUN",
  };
  const hour = values.hour === "24" ? "00" : values.hour;
  return {
    day: weekdayMap[values.weekday],
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${hour.padStart(2, "0")}:${values.minute.padStart(2, "0")}`,
  };
}

function minutes(time) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new Error(`Invalid time: ${time}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

function addDays(dateValue, days) {
  const [year, month, day] = dateValue.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

async function getPolicy(environment) {
  const result = await metadataPool.query(
    `
    SELECT *
    FROM weekly_backup_policies
    WHERE environment = $1::config_environment
    `,
    [String(environment).toUpperCase()],
  );

  return result.rows[0] || {
    monday_skip_incremental: true,
    plan_start_time: "08:30",
    plan_end_time: "15:00",
    saturday_plan_end_time: "10:00",
    execution_start_time: "00:00",
    weekday_execution_end: "07:00",
    sunday_execution_end: "23:59",
  };
}

async function getEnabledPlans(environment) {
  const result = await metadataPool.query(
    `
    SELECT
      bp.id AS plan_id,
      bp.name AS plan_name,
      bp.storage_target,
      dc.id AS connection_id,
      dc.name AS connection_name,
      dc.environment,
      dc.engine,
      dc.database_name
    FROM backup_plans bp
    JOIN db_connections dc ON dc.id = bp.connection_id
    WHERE bp.enabled = TRUE
      AND dc.environment = $1::environment
    ORDER BY dc.database_name ASC, bp.created_at ASC
    `,
    [String(environment).toUpperCase()],
  );
  return result.rows;
}

async function getEstimate(databaseId, backupType) {
  const override = await metadataPool.query(
    `
    SELECT backup_duration_ms, verify_duration_ms
    FROM backup_duration_estimates
    WHERE database_id = $1 AND backup_type = $2::backup_type
    `,
    [databaseId, backupType],
  );

  if (override.rowCount > 0) {
    return {
      backup: override.rows[0].backup_duration_ms,
      verify: override.rows[0].verify_duration_ms,
    };
  }

  const history = await metadataPool.query(
    `
    SELECT
      COALESCE(
        AVG(EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000)
          FILTER (WHERE started_at IS NOT NULL AND finished_at IS NOT NULL),
        3600000
      )::bigint AS backup_duration_ms
    FROM backup_jobs
    WHERE connection_id = $1
      AND backup_type = $2::backup_type
      AND status = 'SUCCESS'
    `,
    [databaseId, backupType],
  );

  return {
    backup: Number(history.rows[0]?.backup_duration_ms || 3600000),
    verify: 300000,
  };
}

async function upsertBatch({
  environment,
  runDate,
  backupType,
  windowStart,
  windowEnd,
  status,
  plans,
}) {
  const batchResult = await metadataPool.query(
    `
    INSERT INTO backup_batches (
      id, environment, run_date, backup_type, status,
      window_start, window_end, is_override, created_by,
      created_at, updated_at
    )
    VALUES (
      $1, $2::config_environment, $3::date, $4::backup_type,
      $5::backup_batch_status, $6::timestamptz, $7::timestamptz,
      false, 'planner', NOW(), NOW()
    )
    ON CONFLICT (environment, run_date, backup_type) DO UPDATE SET
      status = CASE
        WHEN backup_batches.is_override THEN backup_batches.status
        ELSE EXCLUDED.status
      END,
      window_start = CASE
        WHEN backup_batches.is_override THEN backup_batches.window_start
        ELSE EXCLUDED.window_start
      END,
      window_end = CASE
        WHEN backup_batches.is_override THEN backup_batches.window_end
        ELSE EXCLUDED.window_end
      END,
      updated_at = NOW()
    RETURNING id
    `,
    [
      cuid(),
      environment,
      runDate,
      backupType,
      status,
      windowStart,
      windowEnd,
    ],
  );

  const batchId = batchResult.rows[0].id;

  for (const plan of plans) {
    const estimate = await getEstimate(plan.connection_id, backupType);
    const itemStatus = status === "SKIPPED" ? "SKIPPED" : "QUEUED";

    await metadataPool.query(
      `
      INSERT INTO backup_batch_items (
        id, batch_id, database_id, backup_type, status,
        estimated_backup_ms, estimated_verify_ms,
        verification_status, skip_reason, created_at, updated_at
      )
      VALUES (
        $1, $2, $3, $4::backup_type, $5::backup_status,
        $6, $7, 'PENDING', $8, NOW(), NOW()
      )
      ON CONFLICT (batch_id, database_id) DO UPDATE SET
        backup_type = EXCLUDED.backup_type,
        status = CASE
          WHEN backup_batch_items.status IN ('SUCCESS', 'FAILED', 'RUNNING')
          THEN backup_batch_items.status
          ELSE EXCLUDED.status
        END,
        estimated_backup_ms = EXCLUDED.estimated_backup_ms,
        estimated_verify_ms = EXCLUDED.estimated_verify_ms,
        skip_reason = EXCLUDED.skip_reason,
        updated_at = NOW()
      `,
      [
        cuid(),
        batchId,
        plan.connection_id,
        backupType,
        itemStatus,
        estimate.backup,
        estimate.verify,
        status === "SKIPPED"
          ? "Monday incremental backup skipped by weekly policy"
          : null,
      ],
    );
  }

  return { batchId, itemCount: plans.length };
}

export async function runPlannerOnce(now = new Date()) {
  const local = localParts(now);
  const currentMinutes = minutes(local.time);
  let createdCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const environment of ["UAT", "PROD"]) {
    try {
      const policy = await getPolicy(environment);
      const plans = await getEnabledPlans(environment);

      if (local.day === "SAT") {
        if (
          currentMinutes < minutes(policy.plan_start_time) ||
          currentMinutes > minutes(policy.saturday_plan_end_time)
        ) {
          skippedCount++;
          continue;
        }

        const runDate = addDays(local.date, 1);
        await upsertBatch({
          environment,
          runDate,
          backupType: "FULL",
          windowStart: `${runDate}T${policy.execution_start_time}:00+07:00`,
          windowEnd: `${runDate}T${policy.sunday_execution_end}:00+07:00`,
          status: "READY",
          plans,
        });
        createdCount++;
        continue;
      }

      if (
        local.day === "MON" ||
        ["TUE", "WED", "THU", "FRI"].includes(local.day)
      ) {
        if (
          currentMinutes < minutes(policy.plan_start_time) ||
          currentMinutes > minutes(policy.plan_end_time)
        ) {
          skippedCount++;
          continue;
        }

        if (local.day === "MON" && policy.monday_skip_incremental) {
          const runDate = addDays(local.date, 1);
          await upsertBatch({
            environment,
            runDate,
            backupType: "INCREMENTAL",
            windowStart: `${runDate}T${policy.execution_start_time}:00+07:00`,
            windowEnd: `${runDate}T${policy.weekday_execution_end}:00+07:00`,
            status: "SKIPPED",
            plans,
          });
        } else {
          const runDate = addDays(local.date, 1);
          await upsertBatch({
            environment,
            runDate,
            backupType: "INCREMENTAL",
            windowStart: `${runDate}T${policy.execution_start_time}:00+07:00`,
            windowEnd: `${runDate}T${policy.weekday_execution_end}:00+07:00`,
            status: "READY",
            plans,
          });
        }
        createdCount++;
      }
    } catch (error) {
      failedCount++;
      console.error("[Planner] Weekly plan failed", {
        environment,
        error: error.message,
      });
    }
  }

  return {
    localDate: local.date,
    localDay: local.day,
    createdCount,
    skippedCount,
    failedCount,
  };
}
