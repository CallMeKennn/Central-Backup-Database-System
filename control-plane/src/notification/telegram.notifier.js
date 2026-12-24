import crypto from "node:crypto";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

function resolveTelegramTarget(env) {
  const normalized = String(env || "uat").toLowerCase();
  if (normalized === "prod" || normalized === "production") {
    return {
      chatId: process.env.TELEGRAM_CHAT_ID_PROD,
      threadId: process.env.TELEGRAM_THREAD_ID_PROD,
    };
  }
  return {
    chatId: process.env.TELEGRAM_CHAT_ID_UAT,
    threadId: process.env.TELEGRAM_THREAD_ID_UAT,
  };
}

function formatTelegramMessage(event) {
  const isPass = event.verify_status === "PASS";
  const badge = isPass ? "✅ VERIFY PASS (SUCCESS)" : "❌ VERIFY FAIL (FAILED)";
  const envLabel = String(event.environment || "uat").toUpperCase();

  const lines = [
    `${badge} — [${envLabel}]`,
    `• Job ID: <code>${event.job_id ?? "N/A"}</code>`,
    `• Worker: <code>${event.worker_id}</code>`,
    `• DB: <code>${event.database?.name ?? "N/A"}</code> (${event.database?.type ?? "N/A"})`,
  ];

  if (event.backup?.artifact_key) {
    lines.push(`• File: <code>${event.backup.artifact_key}</code>`);
  }

  if (typeof event.backup?.size_bytes === "number") {
    const mb = (event.backup.size_bytes / (1024 * 1024)).toFixed(2);
    lines.push(`• Size: <b>${mb} MB</b>`);
  }

  if (typeof event.backup?.duration_ms === "number") {
    lines.push(
      `• Duration: <b>${(event.backup.duration_ms / 1000).toFixed(1)}s</b>`,
    );
  }

  if (!isPass && event.backup?.error_message) {
    lines.push(`• Error: <code>${event.backup.error_message}</code>`);
  }

  lines.push(`• Time: ${event.verified_at}`);
  return lines.join("\n");
}

export async function sendBackupVerifyTelegram(event) {
  if (!BOT_TOKEN) {
    throw new Error("Missing TELEGRAM_BOT_TOKEN");
  }

  const { chatId, threadId } = resolveTelegramTarget(event.environment);
  if (!chatId) {
    throw new Error(
      `Missing Telegram chat ID for environment=${event.environment}`,
    );
  }

  const payload = {
    chat_id: chatId,
    text: formatTelegramMessage(event),
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };

  if (threadId) {
    payload.message_thread_id = Number(threadId);
  }

  const response = await fetch(
    `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    },
  );

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`Telegram API error ${response.status}: ${errText}`);
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function createPdfDocument(title, rows) {
  const clean = (value) => String(value ?? "—").replace(/[\\()]/g, "\\$&").replace(/[^\x20-\x7e]/g, "?");
  const lines = [title, ...rows];
  const content = ["BT", "/F1 9 Tf", "40 800 Td", ...lines.flatMap((line, index) => [
    `(${clean(line)}) Tj`,
    index < lines.length - 1 ? "0 -14 Td" : "",
  ]), "ET"].filter(Boolean).join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets[index + 1] = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index++) pdf += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Blob([pdf], { type: "application/pdf" });
}

async function sendTelegramPayload(environment, payload, endpoint = "sendMessage") {
  if (!BOT_TOKEN) {
    throw new Error("Missing TELEGRAM_BOT_TOKEN");
  }

  const { chatId, threadId } = resolveTelegramTarget(environment);
  if (!chatId || String(chatId).trim() === "") {
    throw new Error(
      `Missing Telegram chat ID for environment=${environment}`,
    );
  }

  let body;
  if (payload instanceof FormData) {
    payload.set("chat_id", chatId);
    if (threadId) payload.set("message_thread_id", String(threadId));
    body = payload;
  } else {
    const telegramPayload = {
      ...payload,
      chat_id: chatId,
    };
    if (threadId) {
      telegramPayload.message_thread_id = Number(threadId);
    }
    body = JSON.stringify(telegramPayload);
  }

  const response = await fetch(
    `https://api.telegram.org/bot${BOT_TOKEN}/${endpoint}`,
    {
      method: "POST",
      body,
      headers: payload instanceof FormData
        ? undefined
        : { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10000),
    },
  );

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`Telegram API error ${response.status}: ${errText}`);
  }

  const result = await response.json();
  return result?.result?.message_id
    ? String(result.result.message_id)
    : null;
}

export function notificationPayloadHash(payload) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex");
}

export async function sendPlanReportTelegram({
  environment,
  report,
}) {
  const envLabel = String(environment).toUpperCase();
  const runDate = report.run_date;
  const backupType = report.backup_type;
  const items = Array.isArray(report.items) ? report.items : [];
  const lines = [
    `📋 <b>BACKUP PLAN REPORT — ${envLabel}</b>`,
    `• Run date: <code>${escapeHtml(runDate)}</code>`,
    `• Backup type: <b>${escapeHtml(backupType)}</b>`,
    `• Status: <b>${escapeHtml(report.status)}</b>`,
    `• Window: <code>${escapeHtml(report.window_start)}</code> → <code>${escapeHtml(report.window_end)}</code>`,
    `• Total estimated backup/verify: <b>${escapeHtml(report.total_estimated)}</b>`,
  ];

  for (const item of items) {
    lines.push(
      `• <code>${escapeHtml(item.database_name)}</code> | ${escapeHtml(item.environment)} | ${escapeHtml(item.backup_type)} | Storage: <code>${escapeHtml(item.storage_bucket || "target-not-resolved")}</code> | Est: ${escapeHtml(item.estimated_backup)} + ${escapeHtml(item.estimated_verify)}`,
    );
  }

  const form = new FormData();
  form.set(
    "document",
    new Blob([`${JSON.stringify(report, null, 2)}\n`], {
      type: "application/json",
    }),
    `backup-plan-${envLabel}-${runDate}-${backupType}.json`,
  );
  form.set("caption", lines.join("\n"));
  form.set("parse_mode", "HTML");

  return sendTelegramPayload(environment, form, "sendDocument");
}

export async function sendReminderTelegram({
  environment,
  batch,
}) {
  const runDate = batch.run_date;
  const isSkipped = batch.status === "SKIPPED";
  const text = isSkipped
    ? `⏰ [${String(environment).toUpperCase()}] ${runDate}: chỉ còn 1 giờ tới ca backup nhưng batch đã được đánh dấu SKIPPED.`
    : `⏰ [${String(environment).toUpperCase()}] ${runDate}: còn 1 giờ tới giờ backup ${batch.backup_type}. Danh sách đã được lập và đang chờ execution window.`;

  return sendTelegramPayload(environment, {
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
}

export async function sendDailySummaryTelegram({
  environment,
  runDate,
  items,
  backupType,
}) {
  const toVietnameseDate = (value) => {
    const dateText = String(value || "").slice(0, 10);
    const date = new Date(`${dateText}T12:00:00+07:00`);
    if (Number.isNaN(date.getTime())) return "—";
    const dayNames = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
    const dayName = dayNames[date.getUTCDay()];
    const formatter = new Intl.DateTimeFormat("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
    return `${dayNames[dayName]}, ${formatter.format(date).replace(/\//g, "/")}`;
  };

  const statusVietnamese = (status) => {
    const normalized = String(status || "").toUpperCase();
    const labels = {
      SUCCESS: "Thành công",
      FAILED: "Thất bại",
      SKIPPED: "Bỏ qua",
      RUNNING: "Đang chạy",
      READY: "Sẵn sàng",
      PENDING: "Chờ xử lý",
      COMPLETED: "Hoàn thành",
      PASSED: "Đạt",
    };
    return labels[normalized] || "—";
  };

  const lines = [
    `📊 <b>TỔNG KẾT BACKUP HÀNG NGÀY</b>`,
    `• Ngày: <b>${escapeHtml(toVietnameseDate(runDate))}</b>`,
    `• Môi trường: <b>${escapeHtml(String(environment || "—").toUpperCase())}</b>`,
    `• Loại backup: <b>${escapeHtml(backupType || "—")}</b>`,
    ``,
  ];

  for (const item of items) {
    const databaseName = String(item.database_name || "").trim() || "—";
    const backupStatus = statusVietnamese(item.status);
    const verifyStatus = statusVietnamese(item.verification_status);
    const duration = String(item.actual_duration || "").trim() || "—";
    const storage = String(item.storage_bucket || "").trim() || "—";
    lines.push(
      `• <code>${escapeHtml(databaseName)}</code>`,
      `  ├─ Backup: <b>${escapeHtml(backupStatus)}</b>`,
      `  ├─ Verify: <b>${escapeHtml(verifyStatus)}</b>`,
      `  ├─ Thời lượng: <b>${escapeHtml(duration)}</b>`,
      `  └─ Lưu trữ: <code>${escapeHtml(storage)}</code>`,
      ``,
    );
  }

  const pdfRows = items.map((item) => [
    `${item.database_name || "—"} | Backup: ${statusVietnamese(item.status)} | Verify: ${statusVietnamese(item.verification_status)}`,
    `Thời lượng: ${item.actual_duration || "—"} | Lưu trữ: ${item.storage_bucket || "—"}`,
  ]).flat();
  const form = new FormData();
  form.set("document", createPdfDocument("DAILY BACKUP SUMMARY", pdfRows), `backup-summary-${String(runDate).slice(0, 10)}.pdf`);
  form.set("caption", lines.join("\n"));
  form.set("parse_mode", "HTML");
  return sendTelegramPayload(environment, form, "sendDocument");
}
