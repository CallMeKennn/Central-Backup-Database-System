import cuid from "cuid";
import { metadataPool } from "../metadata/db.js";
import { estimateBackupForDatabase } from "./estimator.service.js";

const TIMEZONE = "Asia/Ho_Chi_Minh";

function localParts(now) {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now).map((part) => [part.type, part.value]),
  );
  const dayMap = { Mon: "MON", Tue: "TUE", Wed: "WED", Thu: "THU", Fri: "FRI", Sat: "SAT", Sun: "SUN" };
  const hour = values.hour === "24" ? "00" : values.hour;
  return {
    day: dayMap[values.weekday],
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
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function localDate(value) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

function backupWindow(runDate, startTime, endTime) {
  const startMinutes = minutes(startTime);
  const endMinutes = minutes(endTime);
  const endDate = endMinutes <= startMinutes ? addDays(runDate, 1) : runDate;
  return {
    start: `${runDate}T${startTime}:00+07:00`,
    end: `${endDate}T${endTime}:00+07:00`,
  };
}

async function getPolicies() {
  const result = await metadataPool.query(`
    SELECT
      policy.id,
      policy.name,
      policy.environment,
      policy.active_days,
      policy.monday_skip_incremental,
      policy.plan_start_time,
      policy.plan_end_time,
      policy.saturday_plan_end_time,
      policy.weekday_execution_end,
      policy.sunday_execution_end,
      policy.sunday_full_backup,
      policy.sunday_full_day_window,
      policy.created_at,
      policy.same_day_execution,
      policy.backup_start_time,
      policy.backup_end_time,
      COALESCE(
        json_agg(
          json_build_object(
            'database_id', link.database_id,
            'connection_id', db.id,
            'connection_name', db.name,
            'database_name', db.database_name,
            'environment', db.environment
          )
        ) FILTER (WHERE link.database_id IS NOT NULL),
        '[]'::json
      ) AS databases
    FROM schedule_policies policy
    LEFT JOIN schedule_policy_databases link ON link.policy_id = policy.id
    LEFT JOIN db_connections db ON db.id = link.database_id
    WHERE policy.is_enabled = TRUE
    GROUP BY policy.id
    ORDER BY policy.environment, policy.name
  `);
  return result.rows;
}

async function getEstimate(databaseId, backupType) {
  return estimateBackupForDatabase(metadataPool, {
    databaseId,
    backupType,
  });
}

async function upsertPolicyBatch(policy, planDate, runDate, backupType, status, windowStart, windowEnd) {
  const batchResult = await metadataPool.query(`
    INSERT INTO backup_batches (
      id, policy_id, environment, plan_date, run_date, backup_type, status,
      window_start, window_end, is_override, created_by, created_at, updated_at
    )
    VALUES (
      $1, $2, $3::config_environment, $4::date, $5::date, $6::backup_type, $7::backup_batch_status,
      $8::timestamptz, $9::timestamptz, false, 'policy-planner', NOW(), NOW()
    )
    ON CONFLICT (policy_id, run_date, backup_type) WHERE policy_id IS NOT NULL
    DO UPDATE SET
      status = CASE WHEN backup_batches.is_override THEN backup_batches.status ELSE EXCLUDED.status END,
      plan_date = CASE WHEN backup_batches.is_override THEN backup_batches.plan_date ELSE EXCLUDED.plan_date END,
      window_start = CASE WHEN backup_batches.is_override THEN backup_batches.window_start ELSE EXCLUDED.window_start END,
      window_end = CASE WHEN backup_batches.is_override THEN backup_batches.window_end ELSE EXCLUDED.window_end END,
      updated_at = NOW()
    RETURNING id
  `, [
    cuid(), policy.id, policy.environment, planDate, runDate, backupType, status,
    windowStart, windowEnd,
  ]);
  const batchId = batchResult.rows[0].id;

  for (const database of policy.databases) {
    const estimate = await getEstimate(database.database_id, backupType);
    await metadataPool.query(`
      INSERT INTO backup_batch_items (
        id, batch_id, database_id, backup_type, status,
        estimated_backup_ms, estimated_verify_ms,
        estimated_dump_ms, estimated_checksum_ms, estimated_upload_ms,
        estimated_total_ms, estimated_min_ms, estimated_max_ms,
        estimate_confidence, estimate_source,
        verification_status, skip_reason, created_at, updated_at
      )
      VALUES (
        $1, $2, $3, $4::backup_type, $5::backup_status,
        $6, $7,
        $8, $9, $10,
        $11, $12, $13,
        $14, $15,
        'PENDING', $16, NOW(), NOW()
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
        estimated_dump_ms = EXCLUDED.estimated_dump_ms,
        estimated_checksum_ms = EXCLUDED.estimated_checksum_ms,
        estimated_upload_ms = EXCLUDED.estimated_upload_ms,
        estimated_total_ms = EXCLUDED.estimated_total_ms,
        estimated_min_ms = EXCLUDED.estimated_min_ms,
        estimated_max_ms = EXCLUDED.estimated_max_ms,
        estimate_confidence = EXCLUDED.estimate_confidence,
        estimate_source = EXCLUDED.estimate_source,
        skip_reason = EXCLUDED.skip_reason,
        updated_at = NOW()
    `, [
      cuid(), batchId, database.database_id, backupType,
      status === "SKIPPED" ? "SKIPPED" : "QUEUED",
      estimate.backupDurationMs, estimate.verifyDurationMs,
      estimate.dumpMs, estimate.checksumMs, estimate.uploadMs,
      estimate.totalMs, estimate.minMs, estimate.maxMs,
      estimate.confidence, estimate.source,
      status === "SKIPPED" ? "Bỏ Incremental Thứ 2 theo chính sách" : null,
    ]);
  }
  return batchId;
}

export async function runPlannerOnce(now = new Date()) {
  const local = localParts(now);
  const current = minutes(local.time);
  let createdCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const policies = await getPolicies();

  for (const policy of policies) {
    try {
      const planStart = minutes(policy.plan_start_time);
      const planEnd = minutes(policy.plan_end_time);

      if (local.day === "SAT") {
        if (current < planStart || current > minutes(policy.saturday_plan_end_time)) {
          skippedCount++;
          continue;
        }
        if (!policy.sunday_full_backup) {
          skippedCount++;
          continue;
        }
        const planDate = local.date;
        const runDate = policy.same_day_execution ? planDate : addDays(planDate, 1);
        const createdBeforeRunDate = planDate < localDate(policy.created_at);
        const window = backupWindow(runDate, policy.backup_start_time || "23:00", policy.sunday_full_day_window ? "23:59" : (policy.backup_end_time || policy.sunday_execution_end));
        await upsertPolicyBatch(
          policy,
          planDate,
          runDate,
          "FULL",
          createdBeforeRunDate ? "SKIPPED" : "READY",
          window.start,
          window.end,
        );
        createdCount++;
        continue;
      }

      if (["MON", "TUE", "WED", "THU", "FRI"].includes(local.day)) {
        if (current < planStart || current > planEnd) {
          skippedCount++;
          continue;
        }
        const incrementalDays = policy.active_days || [];
        if (!incrementalDays.includes(local.day)) {
          skippedCount++;
          continue;
        }
        const planDate = local.date;
        const runDate = policy.same_day_execution ? planDate : addDays(planDate, 1);
        const window = backupWindow(runDate, policy.backup_start_time || "23:00", policy.backup_end_time || policy.weekday_execution_end);
        const status =
          planDate < localDate(policy.created_at) || (local.day === "MON" && policy.monday_skip_incremental)
            ? "SKIPPED"
            : "READY";
        await upsertPolicyBatch(
          policy,
          planDate,
          runDate,
          "INCREMENTAL",
          status,
          window.start,
          window.end,
        );
        createdCount++;
      }
    } catch (error) {
      failedCount++;
      console.error("[Planner] Lập kế hoạch chính sách thất bại", {
        policyId: policy.id,
        policyName: policy.name,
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
