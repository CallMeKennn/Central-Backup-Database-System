import "dotenv/config";
import { timingSafeEqual } from "node:crypto";
import Fastify from "fastify";

import { config } from "./config/env.js";
import { metadataPool, checkMetadataConnection } from "./metadata/db.js";
import { findAllConnections } from "./metadata/connection.repository.js";
import {
  findConnectionById,
  upsertBackupSchedule,
  listBackupSchedules,
} from "./metadata/backup-schedule.repository.js";
import { startPlannerWorker } from "./planner/planner.worker.js";
import {
  initializeOutbox,
  createBackupJobOutbox,
} from "./dispatcher/outbox/outbox.service.js";
import { startSchedulerWorker } from "./scheduler/scheduler.worker.js";
import {
  startDispatcherWorker,
  stopDispatcherWorker,
} from "./dispatcher/dispatcher.worker.js";
import { closeRabbitMQ } from "./dispatcher/rabbitmq/rabbitmq.client.js";
import { createManualBackupJob } from "./metadata/backup-job.repository.js";

const app = Fastify({
  logger: true,
});

let plannerTimer;
let schedulerTimer;

function verifyBearerToken(request, reply) {
  const authHeader = request.headers.authorization ?? "";
  const [scheme, token] = authHeader.split(" ");

  if (scheme !== "Bearer" || !token) {
    reply.code(401).send({ error: "Missing or invalid Authorization header" });
    return false;
  }

  const expected = Buffer.from(config.orchestratorApiToken);
  const actual = Buffer.from(token);

  if (
    expected.length !== actual.length ||
    !timingSafeEqual(expected, actual)
  ) {
    reply.code(403).send({ error: "Invalid orchestrator token" });
    return false;
  }

  return true;
}

function normalizeSchedulePayload(body = {}) {
  console.log("normalizeSchedulePayload", body);
  return {
    id: body.id ?? body.scheduleId ?? null,
    name: body.name,
    connection_id:
      body.connection_id ??
      body.connectionId ??
      body.databaseId ??
      body.database?.id,
    schedule_cron: body.schedule_cron ?? body.scheduleCron ?? body.cron,
    timezone: body.timezone ?? "UTC",
    backup_type: (body.backup_type ?? body.backupType ?? "FULL").toUpperCase(),
    retention_days: Number(body.retention_days ?? body.retentionDays ?? 30),
    storage_target: body.storage_target ?? body.storageTarget ?? null,
    enabled: body.enabled ?? true,
  };
}

function normalizeBackupJobPayload(body = {}) {
  const jobId = body.jobId ?? body.id;
  const connectionId =
    body.databaseId ??
    body.connection_id ??
    body.database?.id ??
    body.database?.databaseId;
  const backupTypeValue =
    body.backupType ?? body.backup_type ?? "FULL";
  const backupType =
    typeof backupTypeValue === "string"
      ? backupTypeValue.toUpperCase()
      : backupTypeValue;

  return {
    jobId,
    connectionId,
    backupType,
  };
}

function isValidIdentifier(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    /^[a-zA-Z0-9_-]+$/.test(value)
  );
}

app.get("/health", async () => {
  return {
    service: "system-srm-control-plane",
    status: "healthy",
    environment: process.env.NODE_ENV ?? "development",
    timestamp: new Date().toISOString(),
  };
});

app.get("/health/metadata", async (request, reply) => {
  try {
    await checkMetadataConnection();

    return {
      service: "metadata-postgresql",
      status: "connected",
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    app.log.error(error);

    reply.code(503);

    return {
      service: "metadata-postgresql",
      status: "disconnected",
      error: "Cannot connect to Metadata PostgreSQL",
    };
  }
});

app.get("/internal/metadata/backup-plans", async (request, reply) => {
  try {
    const plans = await findEnabledBackupPlans();

    return {
      count: plans.length,
      data: plans,
    };
  } catch (error) {
    app.log.error(error);

    reply.code(500);

    return {
      error: "Failed to read backup plans",
    };
  }
});

app.get("/internal/planner/preview", async (request, reply) => {
  try {
    const plans = await findEnabledBackupPlans();

    const preview = previewBackupPlans(plans, new Date());

    return {
      generated_at: new Date().toISOString(),
      count: preview.length,
      eligible_count: preview.filter((plan) => plan.eligible).length,
      data: preview,
    };
  } catch (error) {
    app.log.error(error);

    reply.code(500);

    return {
      error: "Failed to preview backup plans",
    };
  }
});

app.get("/internal/metadata/connections", async (request, reply) => {
  try {
    const connections = await findAllConnections();

    return {
      count: connections.length,
      data: connections,
    };
  } catch (error) {
    app.log.error(error);

    reply.code(500);

    return {
      error: "Failed to read database connections",
    };
  }
});

app.get("/api/schedules", async (request, reply) => {
  // if (!(await verifyBearerToken(request, reply))) return;

  try {
    const schedules = await listBackupSchedules();
    return {
      count: schedules.length,
      data: schedules,
    };
  } catch (error) {
    app.log.error(error);
    reply.code(500);
    return { error: "Failed to list schedules" };
  }
});

app.post("/api/schedules", async (request, reply) => {
  // if (!(await verifyBearerToken(request, reply))) return;

  try {
    const normalized = normalizeSchedulePayload(request.body);

    if (
      !normalized.name ||
      !normalized.connection_id ||
      !normalized.schedule_cron
    ) {
      reply.code(400);
      return {
        error:
          "Missing required fields: name, connection_id (or databaseId), schedule_cron (or cron)",
      };
    }

    const connection = await findConnectionById(normalized.connection_id);
    if (!connection) {
      reply.code(404);
      return {
        error: `Database connection not found: ${normalized.connection_id}`,
      };
    }

    const saved = await upsertBackupSchedule(normalized);

    reply.code(201);
    return {
      accepted: true,
      data: saved,
    };
  } catch (error) {
    app.log.error(error);
    reply.code(500);
    return { error: "Failed to save schedule in control plane" };
  }
});

app.post("/api/backup-jobs", async (request, reply) => {
  // if (!verifyBearerToken(request, reply)) {
  //   return;
  // }

  const normalized = normalizeBackupJobPayload(request.body);

  if (
    !isValidIdentifier(normalized.jobId) ||
    !isValidIdentifier(normalized.connectionId)
  ) {
    reply.code(400);
    return {
      error:
        "Missing or invalid fields: jobId and databaseId (or database.id)",
    };
  }

  if (
    !["FULL", "INCREMENTAL", "DIFFERENTIAL"].includes(
      normalized.backupType,
    )
  ) {
    reply.code(400);
    return {
      error:
        "Invalid backupType. Expected FULL, INCREMENTAL or DIFFERENTIAL",
    };
  }

  try {
    const connection = await findConnectionById(
      normalized.connectionId,
    );

    if (!connection) {
      reply.code(404);
      return {
        error: `Database connection not found: ${normalized.connectionId}`,
      };
    }

    // if (!connection.credential_ref) {
    //   reply.code(400);
    //   return {
    //     error:
    //       "Database connection has no saved credentials",
    //   };
    // }

    const result = await createManualBackupJob(normalized);

    if (result.job.status !== "QUEUED") {
      reply.code(409);
      return {
        error: `Backup job ${normalized.jobId} is not QUEUED`,
      };
    }

    const outbox = await createBackupJobOutbox({
      id: result.job.id,
      connection_id: result.job.connection_id,
      plan_id: result.job.plan_id,
      backup_type: result.job.backup_type,
      trigger_type: result.job.trigger_type,
      scheduled_at: result.job.scheduled_at,
    });

    reply.code(202);
    return {
      accepted: true,
      created: result.created,
      job: result.job,
      outbox: {
        created: outbox.created,
        state: outbox.state,
      },
    };
  } catch (error) {
    app.log.error(error);

    if (error?.code === "BACKUP_JOB_CONFLICT") {
      reply.code(409);
      return {
        error: error.message,
      };
    }

    reply.code(500);
    return {
      error: "Failed to create backup job",
    };
  }
});

app.get("/", async () => {
  return {
    name: "System-SRM Control Plane",
    version: "0.1.0",
    modules: ["planner", "scheduler", "dispatcher"],
  };
});

app.addHook("onClose", async () => {
  if (plannerTimer) {
    clearInterval(plannerTimer);
  }

  if (schedulerTimer) {
    clearInterval(schedulerTimer);
  }

  stopDispatcherWorker();
  await closeRabbitMQ();
  await metadataPool.end();
});

try {
  // 1. Tạo các thư mục Outbox nếu chưa tồn tại.
  await initializeOutbox();

  // 2. Khởi động Planner.
  plannerTimer = startPlannerWorker();

  // 3. Khởi động Scheduler.
  schedulerTimer = startSchedulerWorker();

  // 4. Khởi động Dispatcher.
  await startDispatcherWorker();

  // 5. Khởi động HTTP Server.
  await app.listen({
    port: config.port,
    host: "0.0.0.0",
  });
} catch (error) {
  app.log.error(error);

  if (plannerTimer) {
    clearInterval(plannerTimer);
  }

  if (schedulerTimer) {
    clearInterval(schedulerTimer);
  }

  stopDispatcherWorker();
  await closeRabbitMQ();
  await metadataPool.end();

  process.exit(1);
}
