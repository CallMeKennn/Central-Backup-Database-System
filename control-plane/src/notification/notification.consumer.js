import amqp from "amqplib";
import { sendBackupVerifyTelegram } from "./telegram.notifier.js";
import { metadataPool } from "../metadata/db.js";

const RABBITMQ_URL =
  process.env.RABBITMQ_URL ||
  `amqp://${process.env.RABBITMQ_USERNAME || "guest"}:${process.env.RABBITMQ_PASSWORD || "guest"}@${process.env.RABBITMQ_HOST || "localhost"}:${process.env.RABBITMQ_PORT || "5672"}/${encodeURIComponent(process.env.RABBITMQ_VHOST || "/")}`;

const EXCHANGE_NAME = process.env.RABBITMQ_EXCHANGE || "system_srm.backup";
const EXCHANGE_TYPE = process.env.RABBITMQ_EXCHANGE_TYPE || "topic";
const QUEUE_NAME =
  process.env.NOTIFICATION_TELEGRAM_QUEUE ||
  "system_srm.notifications.telegram";
const BINDING_KEY =
  process.env.NOTIFICATION_TELEGRAM_BINDING_KEY || "backup.job.verified.*";
const PREFETCH = Number(process.env.NOTIFICATION_TELEGRAM_PREFETCH || 5);
const RETRY_DELAY_MS = Number(
  process.env.NOTIFICATION_TELEGRAM_RETRY_DELAY_MS || 5000,
);

let connection = null;
let channel = null;
let isStarting = false;
let isStopping = false;
let reconnectTimer = null;
const sentEventIds = new Set();

function rememberSentEvent(eventId) {
  if (!eventId) return false;
  if (sentEventIds.has(eventId)) return false;

  sentEventIds.add(eventId);
  if (sentEventIds.size > 10000) {
    const oldest = sentEventIds.values().next().value;
    sentEventIds.delete(oldest);
  }
  return true;
}

function scheduleReconnect() {
  if (isStopping || reconnectTimer) {
    return;
  }

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startNotificationConsumer().catch((error) => {
      console.error("[Notification Consumer] Reconnect failed", {
        message: error.message,
      });
    });
  }, RETRY_DELAY_MS);
}

async function handleMessage(msg) {
  if (!msg || !channel) {
    return;
  }

  let event;
  try {
    event = JSON.parse(msg.content.toString("utf8"));
  } catch (error) {
    console.error(
      "[Notification Consumer] Invalid JSON payload, dropping message",
      {
        message: error.message,
      },
    );
    // Payload hỏng thì ack/bỏ qua để tránh lặp vô hạn
    channel.ack(msg);
    return;
  }

  try {
    if (event?.event_id && !rememberSentEvent(event.event_id)) {
      console.log("[Notification Consumer] Duplicate event ignored", {
        eventId: event.event_id,
        jobId: event.job_id,
      });
      channel.ack(msg);
      return;
    }

    await sendBackupVerifyTelegram(event);
    const snapshot = event?.storage_snapshot;
    if (event?.job_id) {
      await metadataPool.query(
        `
        UPDATE backup_jobs
        SET
          status = CASE
            WHEN $2::text = 'PASS' THEN 'SUCCESS'
            ELSE 'FAILED'
          END,
          storage_target_id = COALESCE($3::text, storage_target_id),
          storage_bucket = COALESCE($4::text, storage_bucket),
          storage_object_key = COALESCE($5::text, storage_object_key),
          storage_size_bytes = COALESCE($6::bigint, storage_size_bytes),
          checksum = COALESCE($7::text, checksum),
          source_size_bytes = COALESCE($9::bigint, source_size_bytes),
          dump_ms = COALESCE($10::integer, dump_ms),
          checksum_ms = COALESCE($11::integer, checksum_ms),
          verify_ms = COALESCE($12::integer, verify_ms),
          upload_ms = COALESCE($13::integer, upload_ms),
          total_duration_ms = COALESCE($14::integer, total_duration_ms),
          finished_at = COALESCE(finished_at, NOW()),
          verification_status = CASE
            WHEN $2::text = 'PASS' THEN 'PASSED'::verification_status
            WHEN $2::text = 'VERIFY_ERROR' THEN 'VERIFY_ERROR'::verification_status
            ELSE 'FAILED'::verification_status
          END,
          error_message = CASE
            WHEN $2::text = 'PASS' THEN NULL
            ELSE COALESCE($8::text, error_message)
          END
        WHERE id = $1::text
        `,
        [
          event.job_id,
          event.verify_status,
          snapshot?.storage_target_id ?? null,
          snapshot?.bucket ?? null,
          snapshot?.object_key ?? null,
          snapshot?.size_bytes ?? null,
          snapshot?.checksum ?? event.backup?.checksum ?? null,
          event.backup?.error_message ?? null,
          event.backup?.source_size_bytes ?? null,
          event.backup?.dump_ms ?? null,
          event.backup?.checksum_ms ?? null,
          event.backup?.verify_ms ?? null,
          event.backup?.upload_ms ?? null,
          event.backup?.total_duration_ms ?? null,
        ],
      );
      await metadataPool.query(
        `
        UPDATE backup_batch_items AS item
        SET
          status = CASE
            WHEN $2::text = 'PASS' THEN 'SUCCESS'::backup_status
            ELSE 'FAILED'::backup_status
          END,
          verification_status = CASE
            WHEN $2::text = 'PASS' THEN 'PASSED'::verification_status
            WHEN $2::text = 'VERIFY_ERROR' THEN 'VERIFY_ERROR'::verification_status
            ELSE 'FAILED'::verification_status
          END,
          actual_duration_ms = CASE
            WHEN COALESCE($6::bigint, $3::bigint, 0) > 0 THEN COALESCE($6::bigint, $3::bigint)::integer
            ELSE item.actual_duration_ms
          END,
          storage_target_id = COALESCE($4::text, item.storage_target_id),
          storage_bucket = COALESCE($5::text, item.storage_bucket),
          updated_at = NOW()
        FROM backup_jobs AS job
        WHERE job.id = $1::text
          AND item.batch_id = job.batch_id
          AND item.database_id = job.connection_id
        `,
        [
          event.job_id,
          event.verify_status,
          event.backup?.duration_ms ?? null,
          snapshot?.storage_target_id ?? null,
          snapshot?.bucket ?? null,
          event.backup?.total_duration_ms ?? null,
        ],
      );
    }
    channel.ack(msg);

    console.log("[Notification Consumer] Telegram notification sent", {
      eventId: event?.event_id,
      jobId: event?.job_id,
      environment: event?.environment,
      verifyStatus: event?.verify_status,
    });
  } catch (error) {
    console.error(
      "[Notification Consumer] Failed to send Telegram notification",
      {
        eventId: event?.event_id,
        jobId: event?.job_id,
        routingKey: msg.fields?.routingKey,
        message: error.message,
      },
    );

    // Telegram đã không thể nhận event này. Ack để không requeue/re-send liên tục.
    // Việc retry không giới hạn chỉ tạo tin nhắn lỗi lặp lại; job vẫn được giữ
    // trong database bằng trạng thái thất bại và có thể gửi lại thủ công khi cần.
    if (channel && !isStopping) {
      channel.ack(msg);
    }
  }
}

export async function startNotificationConsumer() {
  if (isStarting || channel) {
    return;
  }

  isStarting = true;
  isStopping = false;

  try {
    console.log("[Notification Consumer] Connecting to RabbitMQ...", {
      exchange: EXCHANGE_NAME,
      queue: QUEUE_NAME,
      bindingKey: BINDING_KEY,
    });

    const currentConnection = await amqp.connect(RABBITMQ_URL);
    connection = currentConnection;

    currentConnection.on("error", (error) => {
      console.error("[Notification Consumer] Connection error", {
        message: error.message,
      });
    });

    currentConnection.on("close", () => {
      console.warn("[Notification Consumer] Connection closed");
      if (connection === currentConnection) {
        connection = null;
        channel = null;
        scheduleReconnect();
      }
    });

    const currentChannel = await currentConnection.createChannel();
    channel = currentChannel;

    currentChannel.on("error", (error) => {
      console.error("[Notification Consumer] Channel error", {
        message: error.message,
      });
    });

    currentChannel.on("close", () => {
      console.warn("[Notification Consumer] Channel closed");
      if (channel === currentChannel) {
        channel = null;
      }
    });

    await currentChannel.prefetch(PREFETCH);

    await currentChannel.assertExchange(EXCHANGE_NAME, EXCHANGE_TYPE, {
      durable: true,
    });

    await currentChannel.assertQueue(QUEUE_NAME, {
      durable: true,
    });

    await currentChannel.bindQueue(QUEUE_NAME, EXCHANGE_NAME, BINDING_KEY);

    await currentChannel.consume(
      QUEUE_NAME,
      (msg) => {
        handleMessage(msg).catch((error) => {
          console.error("[Notification Consumer] Unhandled message error", {
            message: error.message,
          });
        });
      },
      {
        noAck: false,
      },
    );

    console.log("[Notification Consumer] Started and listening", {
      queue: QUEUE_NAME,
      bindingKey: BINDING_KEY,
    });
  } catch (error) {
    console.error("[Notification Consumer] Startup failed", {
      message: error.message,
    });
    scheduleReconnect();
    throw error;
  } finally {
    isStarting = false;
  }
}

export async function stopNotificationConsumer() {
  isStopping = true;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  const currentChannel = channel;
  const currentConnection = connection;

  channel = null;
  connection = null;

  if (currentChannel) {
    await currentChannel.close().catch(() => {});
  }

  if (currentConnection) {
    await currentConnection.close().catch(() => {});
  }

  console.log("[Notification Consumer] Stopped");
}
