import { metadataPool } from "../metadata/db.js";
import {
  notificationPayloadHash,
  sendPlanReportTelegram,
  sendReminderTelegram,
  sendDailySummaryTelegram,
} from "./telegram.notifier.js";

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
  return {
    day: weekdayMap[values.weekday],
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour === "24" ? "00" : values.hour.padStart(2, "0")}:${values.minute.padStart(2, "0")}`,
  };
}

function minutes(time) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new Error(`Invalid time: ${time}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

function formatDuration(milliseconds) {
  const ms = Math.max(0, Number(milliseconds || 0));
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutesValue = Math.floor((seconds % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${minutesValue}m`;
  }
  return `${minutesValue}m ${seconds % 60}s`;
}

async function alreadySent({ environment, notificationType, runDate, payload }) {
  const payloadHash = notificationPayloadHash(payload);
  const result = await metadataPool.query(
    `
    SELECT 1
    FROM telegram_notifications
    WHERE environment = $1::config_environment
      AND notification_type = $2::telegram_notification_type
      AND run_date = $3::date
      AND payload_hash = $4
    LIMIT 1
    `,
    [environment, notificationType, runDate, payloadHash],
  );
  return { sent: result.rowCount > 0, payloadHash };
}

async function recordSent({
  environment,
  notificationType,
  runDate,
  payloadHash,
  telegramMessageId,
}) {
  await metadataPool.query(
    `
    INSERT INTO telegram_notifications (
      id, environment, notification_type, run_date,
      payload_hash, telegram_message_id, sent_at
    )
    VALUES (
      gen_random_uuid()::text,
      $1::config_environment,
      $2::telegram_notification_type,
      $3::date,
      $4,
      $5,
      NOW()
    )
    ON CONFLICT (
      environment,
      notification_type,
      run_date,
      payload_hash
    ) DO NOTHING
    `,
    [
      environment,
      notificationType,
      runDate,
      payloadHash,
      telegramMessageId,
    ],
  );
}

async function getBatchItems(batchId) {
  const result = await metadataPool.query(
    `
    SELECT
      item.database_id,
      item.backup_type,
      item.status,
      item.estimated_backup_ms,
      item.estimated_verify_ms,
      item.actual_duration_ms,
      item.verification_status,
      item.storage_target_id,
      item.storage_bucket,
      db.database_name,
      db.environment,
      db.engine
    FROM backup_batch_items item
    JOIN db_connections db ON db.id = item.database_id
    WHERE item.batch_id = $1
    ORDER BY db.database_name ASC
    `,
    [batchId],
  );
  return result.rows;
}

async function getActiveWorkerCount(environment, policy) {
  if (policy?.worker_count_override) {
    return policy.worker_count_override;
  }
  const result = await metadataPool.query(
    `
    SELECT COUNT(*)::int AS worker_count
    FROM worker_agents
    WHERE environment = $1::config_environment
      AND is_enabled = TRUE
    `,
    [environment],
  );
  return Math.max(1, Number(result.rows[0]?.worker_count || 1));
}

async function buildPlanReport(batch, policy) {
  const items = await getBatchItems(batch.id);
  const workerCount = await getActiveWorkerCount(batch.environment, policy);
  const sumBackup = items.reduce(
    (total, item) => total + Number(item.estimated_backup_ms || 0),
    0,
  );
  const sumVerify = items.reduce(
    (total, item) => total + Number(item.estimated_verify_ms || 0),
    0,
  );
  const wallClock = Math.ceil(
    (sumBackup + sumVerify) / workerCount,
  );

  return {
    environment: batch.environment,
    run_date: batch.run_date,
    backup_type: batch.backup_type,
    status: batch.status,
    window_start: batch.window_start,
    window_end: batch.window_end,
    worker_count: workerCount,
    total_estimated: `${formatDuration(sumBackup + sumVerify)} labor; ~${formatDuration(wallClock)} wall-clock`,
    items: items.map((item) => ({
      database_name: item.database_name,
      environment: item.environment,
      backup_type: item.backup_type,
      target_date: batch.run_date,
      storage_target_id: item.storage_target_id,
      storage_bucket: item.storage_bucket,
      estimated_backup: formatDuration(item.estimated_backup_ms),
      estimated_verify: formatDuration(item.estimated_verify_ms),
    })),
  };
}

async function sendPlanNotifications(local, policy, environment) {
  const expectedReportTime =
    local.day === "SAT" ? policy.saturday_report_time : policy.report_time;
  if (minutes(local.time) !== minutes(expectedReportTime)) {
    return { sent: 0 };
  }

  const runDateForReport =
    local.day === "SAT"
      ? (() => {
          const date = new Date(`${local.date}T00:00:00+07:00`);
          date.setUTCDate(date.getUTCDate() + 1);
          return date.toISOString().slice(0, 10);
        })()
      : local.day === "MON"
        ? (() => {
            const date = new Date(`${local.date}T00:00:00+07:00`);
            date.setUTCDate(date.getUTCDate() + 1);
            return date.toISOString().slice(0, 10);
          })()
        : (() => {
            const date = new Date(`${local.date}T00:00:00+07:00`);
            date.setUTCDate(date.getUTCDate() + 1);
            return date.toISOString().slice(0, 10);
          })();

  const backupType = local.day === "SAT" ? "FULL" : "INCREMENTAL";
  let sent = 0;

  const batchResult = await metadataPool.query(
      `
      SELECT *
      FROM backup_batches
      WHERE environment = $1::config_environment
        AND run_date = $2::date
        AND backup_type = $3::backup_type
      LIMIT 1
      `,
      [environment, runDateForReport, backupType],
    );

  if (batchResult.rowCount === 0) return { sent: 0 };

  const batch = batchResult.rows[0];
  const report = await buildPlanReport(batch, policy);
  const idempotency = await alreadySent({
    environment,
    notificationType: "PLAN_REPORT",
    runDate: runDateForReport,
    payload: report,
  });
  if (idempotency.sent) return { sent: 0 };

  const messageId = await sendPlanReportTelegram({
    environment,
    report,
  });
  await recordSent({
    environment,
    notificationType: "PLAN_REPORT",
    runDate: runDateForReport,
    payloadHash: idempotency.payloadHash,
    telegramMessageId: messageId,
  });
  await metadataPool.query(
    `
    UPDATE backup_batches
    SET plan_sent_at = NOW(), updated_at = NOW()
    WHERE id = $1
    `,
    [batch.id],
  );
  sent++;

  return { sent };
}

async function sendReminderNotifications(local, policy, environment) {
  if (
    !policy.reminder_enabled ||
    minutes(local.time) !== minutes(policy.reminder_time)
  ) {
    return { sent: 0 };
  }

  let sent = 0;
  let reminderRunDate = local.date;
  if (["MON", "TUE", "WED", "THU", "FRI", "SAT"].includes(local.day)) {
    const date = new Date(`${local.date}T00:00:00+07:00`);
    date.setUTCDate(date.getUTCDate() + 1);
    reminderRunDate = date.toISOString().slice(0, 10);
  }
  const batchResult = await metadataPool.query(
      `
      SELECT *
      FROM backup_batches
      WHERE environment = $1::config_environment
        AND run_date = $2::date
      ORDER BY run_date ASC
      LIMIT 1
      `,
      [environment, reminderRunDate],
    );

  if (batchResult.rowCount === 0) {
    const skippedResult = await metadataPool.query(
        `
        SELECT *
        FROM backup_batches
        WHERE environment = $1::config_environment
          AND run_date = $2::date
          AND status = 'SKIPPED'
        LIMIT 1
        `,
        [environment, reminderRunDate],
      );
    if (skippedResult.rowCount === 0) return { sent: 0 };
    batchResult.rows = skippedResult.rows;
  }

  const batch = batchResult.rows[0];
  const payload = {
    environment,
    run_date: batch.run_date,
    backup_type: batch.backup_type,
    status: batch.status,
  };
  const idempotency = await alreadySent({
    environment,
    notificationType: "REMINDER",
    runDate: batch.run_date,
    payload,
  });
  if (idempotency.sent) return { sent: 0 };

  const messageId = await sendReminderTelegram({
    environment,
    batch: {
      run_date: batch.run_date,
      backup_type: batch.backup_type,
      status: batch.status,
    },
  });
  await recordSent({
    environment,
    notificationType: "REMINDER",
    runDate: batch.run_date,
    payloadHash: idempotency.payloadHash,
    telegramMessageId: messageId,
  });
  await metadataPool.query(
    `
    UPDATE backup_batches
    SET reminder_sent_at = NOW(), updated_at = NOW()
    WHERE id = $1
    `,
    [batch.id],
  );
  sent++;

  return { sent };
}

async function sendDailySummaries(now, policy) {
  if (!policy.daily_summary_enabled) {
    return { sent: 0 };
  }

  let sent = 0;
  const result = await metadataPool.query(
    `
    SELECT *
    FROM backup_batches
    WHERE window_end <= NOW()
      AND summary_sent_at IS NULL
      AND status IN ('RUNNING', 'READY', 'COMPLETED', 'FAILED', 'SKIPPED')
    ORDER BY window_end ASC
    LIMIT 20
    `,
  );

  for (const batch of result.rows) {
    const items = await getBatchItems(batch.id);
    const summaryItems = items.map((item) => ({
      database_name: item.database_name,
      status: item.status,
      verification_status: item.verification_status,
      actual_duration: item.actual_duration_ms
        ? formatDuration(item.actual_duration_ms)
        : "—",
      storage_bucket: item.storage_bucket || "—",
    }));
    const payload = {
      environment: batch.environment,
      run_date: batch.run_date,
      backup_type: batch.backup_type,
      status: batch.status,
      items: summaryItems,
    };
    const idempotency = await alreadySent({
      environment: batch.environment,
      notificationType: "DAILY_SUMMARY",
      runDate: batch.run_date,
      payload,
    });
    if (idempotency.sent) {
      await metadataPool.query(
        `UPDATE backup_batches SET summary_sent_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [batch.id],
      );
      continue;
    }

    const messageId = await sendDailySummaryTelegram({
      environment: batch.environment,
      runDate: batch.run_date,
      backupType: batch.backup_type,
      items: summaryItems,
    });
    await recordSent({
      environment: batch.environment,
      notificationType: "DAILY_SUMMARY",
      runDate: batch.run_date,
      payloadHash: idempotency.payloadHash,
      telegramMessageId: messageId,
    });
    await metadataPool.query(
      `
      UPDATE backup_batches
      SET summary_sent_at = NOW(),
          status = CASE WHEN status = 'RUNNING' THEN 'COMPLETED' ELSE status END,
          updated_at = NOW()
      WHERE id = $1
      `,
      [batch.id],
    );
    sent++;
  }

  return { sent };
}

export async function runWeeklyNotificationOnce(now = new Date()) {
  const local = localParts(now);
  let sentPlan = 0;
  let sentReminder = 0;
  let sentSummary = 0;

  for (const environment of ["UAT", "PROD"]) {
    const policyResult = await metadataPool.query(
      `SELECT * FROM weekly_backup_policies WHERE environment = $1::config_environment`,
      [environment],
    );
    const policy =
      policyResult.rows[0] || {
        report_time: "16:00",
        saturday_report_time: "11:00",
        reminder_time: "23:00",
        reminder_enabled: true,
        daily_summary_enabled: true,
        worker_count_override: null,
      };

    const planResult = await sendPlanNotifications(local, policy, environment);
    sentPlan += planResult.sent;
    const reminderResult = await sendReminderNotifications(
      local,
      policy,
      environment,
    );
    sentReminder += reminderResult.sent;
  }

  const summaryPolicyResult = await metadataPool.query(
    `SELECT daily_summary_enabled FROM weekly_backup_policies LIMIT 1`,
  );
  const summaryPolicy = {
    daily_summary_enabled:
      summaryPolicyResult.rows[0]?.daily_summary_enabled !== false,
  };
  const summaryResult = await sendDailySummaries(now, summaryPolicy);
  sentSummary += summaryResult.sent;

  return {
    localDate: local.date,
    localDay: local.day,
    sentPlan,
    sentReminder,
    sentSummary,
  };
}

export function startWeeklyNotificationWorker() {
  let isRunning = false;

  async function tick() {
    if (isRunning) return;
    isRunning = true;
    try {
      const result = await runWeeklyNotificationOnce();
      if (result.sentPlan || result.sentReminder || result.sentSummary) {
        console.log("[Telegram Scheduler] Tick completed", result);
      }
    } catch (error) {
      console.error("[Telegram Scheduler] Tick failed", error);
    } finally {
      isRunning = false;
    }
  }

  void tick();
  return setInterval(() => void tick(), 30_000);
}
