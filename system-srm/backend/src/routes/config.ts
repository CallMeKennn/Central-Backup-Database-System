import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { encryptSecret, decryptSecret } from "../lib/credential-crypto";
import { assertConfigMutationAllowed } from "../lib/config-guard";
import { writeConfigAudit, sanitizeConfigValue } from "../lib/config-audit";
import { environmentMatches } from "../lib/config-window";
import { orchestratorRequest } from "../services/orchestrator.client";
import { randomUUID } from "node:crypto";

export const configRouter = Router();

const environmentSchema = z.enum(["UAT", "PROD"]);

function changedBy(req: any) {
  return String(req.headers["x-user-name"] || req.headers["x-user"] || "dashboard");
}

function handleError(error: unknown, next: any) {
  return next(error);
}

function sendConflict(error: unknown, res: any) {
  const status = (error as any)?.statusCode;
  if (status === 409) {
    return res.status(409).json({ message: (error as Error).message });
  }
  return null;
}

function maskedStorage(row: any) {
  const { accessKeyEnc, secretKeyEnc, ...safe } = row;
  return {
    ...safe,
    accessKeyConfigured: Boolean(accessKeyEnc),
    secretKeyConfigured: Boolean(secretKeyEnc),
  };
}

const storageCreateSchema = z.object({
  code: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  environment: environmentSchema,
  endpoint: z.string().trim().min(1).max(500),
  port: z.number().int().min(1).max(65535),
  useSsl: z.boolean().default(true),
  bucket: z.string().trim().min(1).max(300),
  region: z.string().trim().min(1).max(100).default("us-east-1"),
  accessKey: z.string().trim().min(1),
  secretKey: z.string().trim().min(1),
  isActive: z.boolean().default(true),
});

const storageUpdateSchema = storageCreateSchema.partial().omit({
  accessKey: true,
  secretKey: true,
}).extend({
  accessKey: z.string().trim().min(1).optional(),
  secretKey: z.string().trim().min(1).optional(),
});

configRouter.get("/storage-targets", async (_req, res, next) => {
  try {
    const rows = await prisma.storageTarget.findMany({ orderBy: { createdAt: "desc" } });
    res.json(rows.map(maskedStorage));
  } catch (error) {
    handleError(error, next);
  }
});

configRouter.post("/storage-targets", async (req, res, next) => {
  try {
    const data = storageCreateSchema.parse(req.body);
    await assertConfigMutationAllowed(data.environment);
    const row = await prisma.storageTarget.create({
      data: {
        code: data.code,
        name: data.name,
        environment: data.environment,
        endpoint: data.endpoint,
        port: data.port,
        useSsl: data.useSsl,
        bucket: data.bucket,
        region: data.region,
        accessKeyEnc: encryptSecret(data.accessKey),
        secretKeyEnc: encryptSecret(data.secretKey),
        isActive: data.isActive,
      },
    });
    await writeConfigAudit({
      entityType: "storage_target",
      entityId: row.id,
      action: "CREATE",
      changedBy: changedBy(req),
      newValue: maskedStorage(row),
    });
    res.status(201).json(maskedStorage(row));
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

configRouter.patch("/storage-targets/:id", async (req, res, next) => {
  try {
    const data = storageUpdateSchema.parse(req.body);
    const oldRow = await prisma.storageTarget.findUnique({ where: { id: req.params.id } });
    if (!oldRow) return res.status(404).json({ message: "Storage target not found" });
    await assertConfigMutationAllowed(data.environment || oldRow.environment);
    const updateData: any = { ...data };
    delete updateData.accessKey;
    delete updateData.secretKey;
    if (data.accessKey !== undefined) updateData.accessKeyEnc = encryptSecret(data.accessKey);
    if (data.secretKey !== undefined) updateData.secretKeyEnc = encryptSecret(data.secretKey);
    const row = await prisma.storageTarget.update({
      where: { id: req.params.id },
      data: updateData,
    });
    await writeConfigAudit({
      entityType: "storage_target",
      entityId: row.id,
      action: "UPDATE",
      changedBy: changedBy(req),
      oldValue: maskedStorage(oldRow),
      newValue: maskedStorage(row),
    });
    res.json(maskedStorage(row));
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

configRouter.delete("/storage-targets/:id", async (req, res, next) => {
  try {
    const oldRow = await prisma.storageTarget.findUnique({ where: { id: req.params.id } });
    if (!oldRow) return res.status(404).json({ message: "Storage target not found" });
    await assertConfigMutationAllowed(oldRow.environment);
    const used = await prisma.workerAgent.count({ where: { storageTargetId: oldRow.id } });
    if (used > 0) {
      return res.status(409).json({
        message: "Cannot delete a storage target currently used by worker agents.",
      });
    }
    await prisma.storageTarget.delete({ where: { id: req.params.id } });
    await writeConfigAudit({
      entityType: "storage_target",
      entityId: oldRow.id,
      action: "DELETE",
      changedBy: changedBy(req),
      oldValue: maskedStorage(oldRow),
    });
    res.status(204).end();
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

const workerCreateSchema = z.object({
  workerId: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  environment: environmentSchema,
  storageTargetId: z.string().trim().min(1),
  queueName: z.string().trim().min(1).max(200),
  routingKey: z.string().trim().min(1).max(200),
  prefetch: z.number().int().min(1).max(100).default(1),
  isEnabled: z.boolean().default(true),
});

const workerUpdateSchema = workerCreateSchema.partial();

configRouter.get("/workers", async (_req, res, next) => {
  try {
    const rows = await prisma.workerAgent.findMany({
      include: { storageTarget: true },
      orderBy: { createdAt: "desc" },
    });
    res.json(rows.map((row) => ({
      ...row,
      storageTarget: row.storageTarget ? maskedStorage(row.storageTarget) : null,
    })));
  } catch (error) {
    handleError(error, next);
  }
});

configRouter.post("/workers", async (req, res, next) => {
  try {
    const data = workerCreateSchema.parse(req.body);
    await assertConfigMutationAllowed(data.environment);
    const target = await prisma.storageTarget.findUnique({ where: { id: data.storageTargetId } });
    if (!target) return res.status(404).json({ message: "Storage target not found" });
    if (!environmentMatches(data.environment, target.environment)) {
      return res.status(400).json({
        message: `Worker environment ${data.environment} must match storage target environment ${target.environment}.`,
      });
    }
    const row = await prisma.workerAgent.create({ data: { ...data, configVersion: 1 } });
    await writeConfigAudit({
      entityType: "worker_agent",
      entityId: row.id,
      action: "CREATE",
      changedBy: changedBy(req),
      newValue: row,
    });
    res.status(201).json(row);
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

configRouter.patch("/workers/:id", async (req, res, next) => {
  try {
    const data = workerUpdateSchema.parse(req.body);
    const oldRow = await prisma.workerAgent.findUnique({
      where: { id: req.params.id },
      include: { storageTarget: true },
    });
    if (!oldRow) return res.status(404).json({ message: "Worker agent not found" });
    await assertConfigMutationAllowed(data.environment || oldRow.environment);
    const targetId = data.storageTargetId || oldRow.storageTargetId;
    const environment = data.environment || oldRow.environment;
    const target = await prisma.storageTarget.findUnique({ where: { id: targetId } });
    if (!target) return res.status(404).json({ message: "Storage target not found" });
    if (!environmentMatches(environment, target.environment)) {
      return res.status(400).json({
        message: `Worker environment ${environment} must match storage target environment ${target.environment}.`,
      });
    }
    const row = await prisma.workerAgent.update({
      where: { id: req.params.id },
      data: { ...data, configVersion: { increment: 1 } },
    });
    await writeConfigAudit({
      entityType: "worker_agent",
      entityId: row.id,
      action: "UPDATE",
      changedBy: changedBy(req),
      oldValue: oldRow,
      newValue: row,
    });
    res.json(row);
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

configRouter.delete("/workers/:id", async (req, res, next) => {
  try {
    const oldRow = await prisma.workerAgent.findUnique({ where: { id: req.params.id } });
    if (!oldRow) return res.status(404).json({ message: "Worker agent not found" });
    await assertConfigMutationAllowed(oldRow.environment);
    await prisma.workerAgent.delete({ where: { id: req.params.id } });
    await writeConfigAudit({
      entityType: "worker_agent",
      entityId: oldRow.id,
      action: "DELETE",
      changedBy: changedBy(req),
      oldValue: oldRow,
    });
    res.status(204).end();
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

const normalizedTime = (fallback: string) =>
  z.preprocess(
    (value) => {
      if (typeof value !== "string") return fallback;
      const trimmed = value.trim();
      return trimmed ? trimmed : fallback;
    },
    z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  );

const policySchemaBase = z.object({
  name: z.string().trim().min(1).max(200),
  environment: environmentSchema,
  databaseIds: z.array(z.string().trim().min(1)).min(1),
  mondaySkipIncremental: z.boolean().default(true),
  incrementalDays: z.array(z.enum(["MON", "TUE", "WED", "THU", "FRI", "SAT"])).min(1),
  planStartTime: normalizedTime("08:30"),
  planEndTime: normalizedTime("15:00"),
  reportTime: normalizedTime("16:00"),
  saturdayPlanEndTime: normalizedTime("10:00"),
  saturdayReportTime: normalizedTime("11:00"),
  reminderEnabled: z.boolean().default(true),
  reminderTime: normalizedTime("23:00"),
  weekdayExecutionEnd: normalizedTime("07:00"),
  backupStartTime: normalizedTime("23:00"),
  backupEndTime: normalizedTime("07:00"),
  sameDayExecution: z.boolean().default(false),
  sundayFullBackup: z.boolean().default(true),
  sundayFullDayWindow: z.boolean().default(true),
  timezone: z.literal("Asia/Ho_Chi_Minh").default("Asia/Ho_Chi_Minh"),
  isEnabled: z.boolean().default(true),
});

const policySchema = policySchemaBase.superRefine((value, context) => {
  const planStart = Number(value.planStartTime.slice(0, 2)) * 60 + Number(value.planStartTime.slice(3));
  const planEnd = Number(value.planEndTime.slice(0, 2)) * 60 + Number(value.planEndTime.slice(3));
  const report = Number(value.reportTime.slice(0, 2)) * 60 + Number(value.reportTime.slice(3));
  const reminder = Number(value.reminderTime.slice(0, 2)) * 60 + Number(value.reminderTime.slice(3));
  const backupStart = Number(value.backupStartTime.slice(0, 2)) * 60 + Number(value.backupStartTime.slice(3));
  const valid = planStart < planEnd && planEnd <= report && (
    !value.reminderEnabled || (
      value.sameDayExecution
        ? report <= reminder && reminder <= backupStart
        : reminder >= planStart
          ? report <= reminder
          : reminder < backupStart
    )
  );
  if (!valid) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["planStartTime"],
      message: "Thứ tự thời gian không hợp lệ: planStart < planEnd <= report <= reminder/backupStart theo chế độ đã chọn.",
    });
  }
});

function currentWeekRange(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const monday = new Date(Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
  ));
  const weekday = monday.getUTCDay();
  monday.setUTCDate(monday.getUTCDate() - ((weekday + 6) % 7));
  const dates: string[] = [];
  for (let index = 0; index < 7; index++) {
    const date = new Date(monday);
    date.setUTCDate(monday.getUTCDate() + index);
    dates.push([
      date.getUTCFullYear(),
      String(date.getUTCMonth() + 1).padStart(2, "0"),
      String(date.getUTCDate()).padStart(2, "0"),
    ].join("-"));
  }
  return dates;
}

function vietnamDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function addLocalDays(dateValue: string, days: number) {
  const date = new Date(`${dateValue}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function backupWindow(runDate: string, startTime: string, endTime: string) {
  const start = new Date(`${runDate}T${startTime}:00+07:00`);
  const startMinutes = Number(startTime.slice(0, 2)) * 60 + Number(startTime.slice(3));
  const endMinutes = Number(endTime.slice(0, 2)) * 60 + Number(endTime.slice(3));
  const endDate = endMinutes <= startMinutes ? addLocalDays(runDate, 1) : runDate;
  return {
    start,
    end: new Date(`${endDate}T${endTime}:00+07:00`),
  };
}

async function syncPolicyWeek(policyId: string) {
  const policy = await prisma.schedulePolicy.findUnique({
    where: { id: policyId },
    include: { databaseLinks: true },
  });
  if (!policy) return;

  const activeDays = Array.isArray(policy.activeDays) ? policy.activeDays : [];
  const dates = currentWeekRange();
  const dayNames = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
  const createdDate = vietnamDate(policy.createdAt);

  for (let index = 0; index < dates.length; index++) {
    const day = dayNames[index];
    const planDate = dates[index];
    const runDate = policy.sameDayExecution ? planDate : addLocalDays(planDate, 1);
    const createdBeforeRunDate = planDate < createdDate;
    if (day === "SUN") {
      if (!policy.sundayFullBackup) continue;
      await syncPolicyBatch(
        policy,
        planDate,
        runDate,
        "FULL",
        createdBeforeRunDate ? "SKIPPED" : "READY",
        createdBeforeRunDate ? "Trước thời điểm tạo chính sách" : undefined,
      );
      continue;
    }
    if (!activeDays.includes(day)) continue;
    const status = createdBeforeRunDate || (day === "MON" && policy.mondaySkipIncremental)
      ? "SKIPPED"
      : "READY";
    const reason = createdBeforeRunDate
      ? "Trước thời điểm tạo chính sách"
      : day === "MON" && policy.mondaySkipIncremental
        ? "Incremental Thứ 2 bị bỏ theo chính sách"
        : undefined;
    await syncPolicyBatch(policy, planDate, runDate, "INCREMENTAL", status, reason);
  }
}

async function syncPolicyBatch(
  policy: any,
  planDate: string,
  runDate: string,
  backupType: "FULL" | "INCREMENTAL",
  status: "READY" | "SKIPPED" = "READY",
  skipReason?: string,
) {
  const windowEndTime = backupType === "FULL" && policy.sundayFullDayWindow
    ? "23:59"
    : policy.backupEndTime || policy.weekdayExecutionEnd;
  const window = backupWindow(runDate, policy.backupStartTime, windowEndTime);
  const existing = await prisma.backupBatch.findFirst({
    where: {
      policyId: policy.id,
      runDate: new Date(`${runDate}T00:00:00+07:00`),
      backupType,
    },
  });

  const common = {
    policyId: policy.id,
    environment: policy.environment,
    runDate: new Date(`${runDate}T00:00:00+07:00`),
    planDate: new Date(`${planDate}T00:00:00+07:00`),
    backupType,
    status,
    windowStart: window.start,
    windowEnd: window.end,
  };

  const batch = existing
    ? await prisma.backupBatch.update({
        where: { id: existing.id },
        data: common,
      })
    : await prisma.backupBatch.create({
        data: { id: randomUUID(), ...common },
      });

  for (const link of policy.databaseLinks) {
    const estimate = await prisma.backupDurationEstimate.findUnique({
      where: {
        databaseId_backupType: {
          databaseId: link.databaseId,
          backupType,
        },
      },
    });
    await prisma.backupBatchItem.upsert({
      where: {
        batchId_databaseId: {
          batchId: batch.id,
          databaseId: link.databaseId,
        },
      },
      create: {
        id: randomUUID(),
        batchId: batch.id,
        databaseId: link.databaseId,
        backupType,
        status: status === "SKIPPED" ? "SKIPPED" : "QUEUED",
        estimatedBackupMs: estimate?.backupDurationMs ?? 3600000,
        estimatedVerifyMs: estimate?.verifyDurationMs ?? 300000,
        verificationStatus: "PENDING",
        skipReason: status === "SKIPPED" ? (skipReason || "Bỏ qua theo chính sách") : null,
      },
      update: {
        backupType,
        status: status === "SKIPPED" ? "SKIPPED" : "QUEUED",
        estimatedBackupMs: estimate?.backupDurationMs ?? 3600000,
        estimatedVerifyMs: estimate?.verifyDurationMs ?? 300000,
        skipReason: status === "SKIPPED" ? (skipReason || "Bỏ qua theo chính sách") : null,
      },
    });
  }

  if (status === "SKIPPED") {
    await prisma.backupJob.updateMany({
      where: { batchId: batch.id, status: { in: ["QUEUED", "RUNNING"] } },
      data: {
        status: "SKIPPED",
        verificationStatus: "SKIPPED",
        currentStep: skipReason || "Bỏ qua theo chính sách",
        finishedAt: new Date(),
      },
    });
  }

  if (status !== "SKIPPED" && planDate === vietnamDate()) {
    for (const link of policy.databaseLinks) {
      const estimate = await prisma.backupDurationEstimate.findUnique({
        where: { databaseId_backupType: { databaseId: link.databaseId, backupType } },
      });
      await prisma.backupJob.upsert({
        where: { batchId_databaseId: { batchId: batch.id, databaseId: link.databaseId } },
        create: {
          databaseId: link.databaseId,
          batchId: batch.id,
          runDate: batch.runDate,
          windowStart: batch.windowStart,
          windowEnd: batch.windowEnd,
          backupType,
          status: "PENDING",
          scheduledAt: batch.windowStart,
          estimatedDumpMs: estimate?.estimatedDumpMs ?? estimate?.backupDurationMs,
          estimatedChecksumMs: estimate?.estimatedChecksumMs ?? 0,
          estimatedVerifyMs: estimate?.estimatedVerifyMs ?? estimate?.verifyDurationMs,
          estimatedUploadMs: estimate?.estimatedUploadMs ?? 0,
          estimatedTotalMs: estimate?.estimatedTotalMs ?? ((estimate?.backupDurationMs || 0) + (estimate?.verifyDurationMs || 0)),
          estimatedMinMs: estimate?.estimatedMinMs,
          estimatedMaxMs: estimate?.estimatedMaxMs,
          estimateConfidence: estimate?.confidence,
          estimateSource: estimate?.source,
        },
        update: {},
      });
    }
  }
}

function serializeJob(job: any) {
  return {
    ...job,
    fileSizeBytes: job.fileSizeBytes?.toString() ?? null,
    storageSizeBytes: job.storageSizeBytes?.toString() ?? null,
    sourceSizeBytes: job.sourceSizeBytes?.toString() ?? null,
  };
}

function serializeBatch(batch: any) {
  return {
    ...batch,
    jobs: Array.isArray(batch.jobs) ? batch.jobs.map(serializeJob) : batch.jobs,
  };
}

function serializePolicy(policy: any) {
  return {
    ...policy,
    batches: Array.isArray(policy.batches)
      ? policy.batches.map(serializeBatch)
      : policy.batches,
  };
}

configRouter.get("/schedule-policies", async (_req, res, next) => {
  try {
    const rows = await prisma.schedulePolicy.findMany({
      include: {
        databaseLinks: { include: { database: true } },
        batches: { orderBy: { runDate: "desc" }, take: 20, include: { items: true, jobs: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json(rows.map(serializePolicy));
  } catch (error) {
    handleError(error, next);
  }
});

configRouter.post("/schedule-policies", async (req, res, next) => {
  try {
    const data = policySchema.parse(req.body);
    await assertConfigMutationAllowed(data.environment);
    const databases = await prisma.databaseInstance.findMany({
      where: { id: { in: data.databaseIds }, environment: data.environment },
    });
    if (databases.length !== data.databaseIds.length) {
      return res.status(400).json({ message: "Có database không thuộc môi trường đã chọn." });
    }
    const occupied = await prisma.schedulePolicyDatabase.findMany({
      where: {
        databaseId: { in: data.databaseIds },
        policy: { environment: data.environment },
      },
      include: { database: true, policy: true },
    });
    if (occupied.length) {
      return res.status(409).json({
        message: `Database đã thuộc chính sách khác: ${occupied.map((item) => item.database.databaseName).join(", ")}`,
      });
    }
    const row = await prisma.schedulePolicy.create({
      data: {
        name: data.name,
        environment: data.environment,
        componentType: "PLANNER",
        componentRef: "policy",
        timezone: data.timezone,
        activeDays: data.incrementalDays,
        startTime: data.planStartTime,
        endTime: data.planEndTime,
        isEnabled: data.isEnabled,
        mondaySkipIncremental: data.mondaySkipIncremental,
        planStartTime: data.planStartTime,
        planEndTime: data.planEndTime,
        reportTime: data.reportTime,
        reminderTime: data.reminderTime,
        saturdayPlanEndTime: data.saturdayPlanEndTime,
        saturdayReportTime: data.saturdayReportTime,
        weekdayExecutionEnd: data.backupEndTime,
        backupStartTime: data.backupStartTime,
        backupEndTime: data.backupEndTime,
        sameDayExecution: data.sameDayExecution,
        sundayExecutionEnd: data.sundayFullDayWindow ? "23:59" : data.backupEndTime,
        sundayFullBackup: data.sundayFullBackup,
        sundayFullDayWindow: data.sundayFullDayWindow,
        reminderEnabled: data.reminderEnabled,
        databaseLinks: {
          create: data.databaseIds.map((databaseId) => ({ databaseId })),
        },
      },
      include: {
        databaseLinks: { include: { database: true } },
        batches: {
          orderBy: { runDate: "desc" },
          take: 20,
          include: { items: true, jobs: true },
        },
      },
    });
    if (!row) throw new Error("Không thể tải lại chính sách sau cập nhật.");
    await writeConfigAudit({
      entityType: "schedule_policy",
      entityId: row.id,
      action: "CREATE",
      changedBy: changedBy(req),
      newValue: row,
    });
    await syncPolicyWeek(row.id);
    res.status(201).json(serializePolicy(row));
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

configRouter.patch("/schedule-policies/:id", async (req, res, next) => {
  try {
    const data = policySchemaBase.partial().parse(req.body);
    const oldRow = await prisma.schedulePolicy.findUnique({ where: { id: req.params.id } });
    if (!oldRow) return res.status(404).json({ message: "Schedule policy not found" });
    await assertConfigMutationAllowed(data.environment || oldRow.environment);
    const environment = data.environment || oldRow.environment;
    if (data.databaseIds) {
      const databases = await prisma.databaseInstance.findMany({
        where: { id: { in: data.databaseIds }, environment },
      });
      if (databases.length !== data.databaseIds.length) {
        return res.status(400).json({ message: "Có database không thuộc môi trường đã chọn." });
      }
      const occupied = await prisma.schedulePolicyDatabase.findMany({
        where: {
          databaseId: { in: data.databaseIds },
          policyId: { not: oldRow.id },
          policy: { environment },
        },
        include: { database: true },
      });
      if (occupied.length) {
        return res.status(409).json({
          message: `Database đã thuộc chính sách khác: ${occupied.map((item) => item.database.databaseName).join(", ")}`,
        });
      }
    }
    const row = await prisma.$transaction(async (tx) => {
      const updated = await tx.schedulePolicy.update({
        where: { id: req.params.id },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.environment !== undefined ? { environment: data.environment } : {}),
          ...(data.incrementalDays !== undefined ? {
            activeDays: data.incrementalDays,
          } : {}),
          ...(data.planStartTime !== undefined ? {
            startTime: data.planStartTime,
            planStartTime: data.planStartTime,
          } : {}),
          ...(data.planEndTime !== undefined ? {
            endTime: data.planEndTime,
            planEndTime: data.planEndTime,
          } : {}),
          ...(data.reportTime !== undefined ? { reportTime: data.reportTime } : {}),
          ...(data.reminderTime !== undefined ? { reminderTime: data.reminderTime } : {}),
          ...(data.saturdayPlanEndTime !== undefined ? { saturdayPlanEndTime: data.saturdayPlanEndTime } : {}),
          ...(data.saturdayReportTime !== undefined ? { saturdayReportTime: data.saturdayReportTime } : {}),
          ...(data.backupEndTime !== undefined
            ? {
                backupEndTime: data.backupEndTime,
                weekdayExecutionEnd: data.backupEndTime,
              }
            : data.weekdayExecutionEnd !== undefined
              ? { weekdayExecutionEnd: data.weekdayExecutionEnd }
              : {}),
          ...(data.backupStartTime !== undefined ? { backupStartTime: data.backupStartTime } : {}),
          ...(data.sameDayExecution !== undefined ? { sameDayExecution: data.sameDayExecution } : {}),
          ...(data.sundayFullBackup !== undefined ? {
            sundayFullBackup: data.sundayFullBackup,
            mondaySkipIncremental: data.sundayFullBackup,
          } : {}),
          ...(data.sundayFullDayWindow !== undefined ? {
            sundayFullDayWindow: data.sundayFullDayWindow,
            sundayExecutionEnd: data.sundayFullDayWindow
              ? "23:59"
              : (data.backupEndTime || data.weekdayExecutionEnd || oldRow.backupEndTime || oldRow.weekdayExecutionEnd),
          } : {}),
          ...(data.reminderEnabled !== undefined ? { reminderEnabled: data.reminderEnabled } : {}),
          ...(data.isEnabled !== undefined ? { isEnabled: data.isEnabled } : {}),
        },
      });
      if (data.databaseIds) {
        await tx.schedulePolicyDatabase.deleteMany({ where: { policyId: oldRow.id } });
        await tx.schedulePolicyDatabase.createMany({
          data: data.databaseIds.map((databaseId) => ({ policyId: oldRow.id, databaseId })),
          skipDuplicates: true,
        });
      }
      return tx.schedulePolicy.findUnique({
        where: { id: oldRow.id },
        include: {
          databaseLinks: { include: { database: true } },
          batches: {
            orderBy: { runDate: "desc" },
            take: 20,
            include: { items: true, jobs: true },
          },
        },
      });
    });
    if (!row) throw new Error("Không thể tải lại chính sách sau cập nhật.");
    await writeConfigAudit({
      entityType: "schedule_policy",
      entityId: row.id,
      action: "UPDATE",
      changedBy: changedBy(req),
      oldValue: oldRow,
      newValue: row,
    });
    await syncPolicyWeek(row.id);
    res.json(serializePolicy(row));
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

configRouter.delete("/schedule-policies/:id", async (req, res, next) => {
  try {
    const oldRow = await prisma.schedulePolicy.findUnique({ where: { id: req.params.id } });
    if (!oldRow) return res.status(404).json({ message: "Schedule policy not found" });
    await assertConfigMutationAllowed(oldRow.environment);
    const runningBatch = await prisma.backupBatch.findFirst({
      where: {
        policyId: oldRow.id,
        jobs: { some: { status: "RUNNING" } },
      },
    });
    if (runningBatch) {
      return res.status(409).json({ message: "Không thể xóa chính sách khi có backup đang RUNNING." });
    }
    await prisma.backupBatch.deleteMany({
      where: {
        policyId: oldRow.id,
        status: { in: ["PLANNED", "READY", "SKIPPED"] as any },
      },
    });
    await prisma.schedulePolicy.delete({ where: { id: req.params.id } });
    await writeConfigAudit({
      entityType: "schedule_policy",
      entityId: oldRow.id,
      action: "DELETE",
      changedBy: changedBy(req),
      oldValue: oldRow,
    });
    res.status(204).end();
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

const weeklyPolicySchema = z.object({
  environment: environmentSchema,
  timezone: z.literal("Asia/Ho_Chi_Minh").default("Asia/Ho_Chi_Minh"),
  mondaySkipIncremental: z.boolean(),
  planStartTime: normalizedTime("08:30"),
  planEndTime: normalizedTime("15:00"),
  reportTime: normalizedTime("16:00"),
  reminderTime: normalizedTime("23:00"),
  saturdayPlanEndTime: normalizedTime("10:00"),
  saturdayReportTime: normalizedTime("11:00"),
  executionStartTime: normalizedTime("00:00"),
  weekdayExecutionEnd: normalizedTime("07:00"),
  sundayExecutionEnd: normalizedTime("23:59"),
  reminderEnabled: z.boolean(),
  dailySummaryEnabled: z.boolean(),
  workerCountOverride: z.number().int().min(1).max(100).nullable().optional(),
});

const estimateSchema = z.object({
  databaseId: z.string().min(1),
  backupType: z.enum(["FULL", "INCREMENTAL", "DIFFERENTIAL"]),
  backupDurationMs: z.number().int().min(1000),
  verifyDurationMs: z.number().int().min(1000),
  source: z.string().trim().min(1).default("DASHBOARD_OVERRIDE"),
  isOverride: z.boolean().default(true),
});

configRouter.get("/weekly-policies", async (_req, res, next) => {
  try {
    res.json(await prisma.weeklyBackupPolicy.findMany({ orderBy: { environment: "asc" } }));
  } catch (error) {
    handleError(error, next);
  }
});

configRouter.put("/weekly-policies/:environment", async (req, res, next) => {
  try {
    const environment = environmentSchema.parse(req.params.environment);
    const data = weeklyPolicySchema.parse({ ...req.body, environment });
    await assertConfigMutationAllowed(environment);
    const oldRow = await prisma.weeklyBackupPolicy.findUnique({ where: { environment } });
    const row = await prisma.weeklyBackupPolicy.upsert({
      where: { environment },
      create: data,
      update: data,
    });
    await writeConfigAudit({
      entityType: "weekly_backup_policy",
      entityId: row.id,
      action: oldRow ? "UPDATE" : "CREATE",
      changedBy: changedBy(req),
      oldValue: oldRow,
      newValue: row,
    });
    res.json(row);
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

configRouter.post("/weekly-policies/:environment/sync-schedule-policies", async (req, res, next) => {
  try {
    const environment = environmentSchema.parse(req.params.environment);
    await assertConfigMutationAllowed(environment);
    const policies = await prisma.schedulePolicy.findMany({
      where: { environment, isEnabled: true },
    });
    for (const policy of policies) {
      await syncPolicyWeek(policy.id);
    }
    res.json({ synced: true, environment, policies: policies.length });
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

configRouter.get("/backup-estimates", async (req, res, next) => {
  try {
    const databaseId = typeof req.query.databaseId === "string" ? req.query.databaseId : undefined;
    res.json(await prisma.backupDurationEstimate.findMany({
      where: databaseId ? { databaseId } : undefined,
      include: { database: true },
      orderBy: [{ databaseId: "asc" }, { backupType: "asc" }],
    }));
  } catch (error) {
    handleError(error, next);
  }
});

configRouter.put("/backup-estimates", async (req, res, next) => {
  try {
    const data = estimateSchema.parse(req.body);
    const database = await prisma.databaseInstance.findUnique({ where: { id: data.databaseId } });
    if (!database) return res.status(404).json({ message: "Database not found" });
    await assertConfigMutationAllowed(database.environment as "UAT" | "PROD");
    const key = { databaseId: data.databaseId, backupType: data.backupType };
    const oldRow = await prisma.backupDurationEstimate.findUnique({
      where: { databaseId_backupType: key },
    });
    const row = await prisma.backupDurationEstimate.upsert({
      where: { databaseId_backupType: key },
      create: data,
      update: data,
    });
    await writeConfigAudit({
      entityType: "backup_duration_estimate",
      entityId: row.id,
      action: oldRow ? "UPDATE" : "CREATE",
      changedBy: changedBy(req),
      oldValue: oldRow,
      newValue: row,
    });
    res.json(row);
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

configRouter.get("/backup-batches", async (req, res, next) => {
  try {
    const limit = Math.min(Number(req.query.limit || 30), 100);
    const rows = await prisma.backupBatch.findMany({
      where: typeof req.query.environment === "string"
        ? { environment: req.query.environment as "UAT" | "PROD" }
        : undefined,
      include: {
        items: { include: { database: true } },
        jobs: true,
      },
      orderBy: { runDate: "desc" },
      take: limit,
    });
    res.json(rows.map(serializeBatch));
  } catch (error) {
    handleError(error, next);
  }
});

const batchOverrideSchema = z.object({
  backupType: z.enum(["FULL", "INCREMENTAL", "DIFFERENTIAL"]).optional(),
  status: z.enum(["PLANNED", "READY", "RUNNING", "COMPLETED", "SKIPPED", "FAILED"]).optional(),
  windowStart: z.string().datetime().optional(),
  windowEnd: z.string().datetime().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});

configRouter.patch("/backup-batches/:id", async (req, res, next) => {
  try {
    const data = batchOverrideSchema.parse(req.body);
    const oldRow = await prisma.backupBatch.findUnique({
      where: { id: req.params.id },
      include: { items: true, jobs: true },
    });
    if (!oldRow) return res.status(404).json({ message: "Backup batch not found" });
    await assertConfigMutationAllowed(oldRow.environment);
    if (oldRow.jobs.some((job: any) => job.status === "RUNNING")) {
      return res.status(409).json({ message: "Batch cannot be changed while a backup job is RUNNING." });
    }

    const updateData: any = {
      isOverride: true,
      overrideReason: data.reason ?? "Dashboard batch override",
      updatedAt: new Date(),
    };
    if (data.backupType) updateData.backupType = data.backupType;
    if (data.status) updateData.status = data.status;
    if (data.windowStart) updateData.windowStart = new Date(data.windowStart);
    if (data.windowEnd) updateData.windowEnd = new Date(data.windowEnd);

    const row = await prisma.backupBatch.update({
      where: { id: oldRow.id },
      data: updateData,
      include: { items: true, jobs: true },
    });

    if (data.backupType) {
      await prisma.backupBatchItem.updateMany({
        where: { batchId: oldRow.id },
        data: { backupType: data.backupType },
      });
    }
    if (data.status) {
      await prisma.backupBatchItem.updateMany({
        where: { batchId: oldRow.id },
        data: data.status === "SKIPPED"
          ? { status: "SKIPPED", skipReason: data.reason ?? "Skipped by Dashboard override" }
          : { status: "QUEUED", skipReason: null },
      });
      if (data.status === "SKIPPED") {
        await prisma.backupJob.updateMany({
          where: { batchId: oldRow.id, status: { in: ["QUEUED", "RUNNING"] } },
          data: {
            status: "SKIPPED",
            verificationStatus: "SKIPPED",
            currentStep: data.reason ?? "Bỏ qua theo ghi đè thủ công",
            finishedAt: new Date(),
          },
        });
      } else {
        await prisma.backupJob.deleteMany({
          where: { batchId: oldRow.id, status: "QUEUED" },
        });
      }
    }

    await writeConfigAudit({
      entityType: "backup_batch",
      entityId: oldRow.id,
      action: "UPDATE",
      changedBy: changedBy(req),
      oldValue: oldRow,
      newValue: row,
    });
    res.json(serializeBatch(row));
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

configRouter.post("/backup-batches/:id/resend", async (req, res, next) => {
  try {
    const type = z.enum(["PLAN_REPORT", "REMINDER", "DAILY_SUMMARY"]).parse(req.body.notificationType);
    const batch = await prisma.backupBatch.findUnique({ where: { id: req.params.id } });
    if (!batch) return res.status(404).json({ message: "Backup batch not found" });
    await assertConfigMutationAllowed(batch.environment);

    await prisma.telegramNotification.deleteMany({
      where: {
        environment: batch.environment,
        notificationType: type,
        runDate: batch.runDate,
      },
    });

    const result = await orchestratorRequest<{ accepted?: boolean; sent?: number }>("/internal/telegram/resend", {
      method: "POST",
      body: JSON.stringify({
        environment: batch.environment,
        runDate: batch.runDate.toISOString().slice(0, 10),
        notificationType: type,
        batchId: batch.id,
      }),
    });
    await writeConfigAudit({
      entityType: "backup_batch",
      entityId: batch.id,
      action: "UPDATE",
      changedBy: changedBy(req),
      oldValue: { notificationType: type, resent: false },
      newValue: { notificationType: type, resent: result?.accepted === true || (result?.sent ?? 0) > 0 },
    });
    res.json(result);
  } catch (error) {
    if (sendConflict(error, res)) return;
    handleError(error, next);
  }
});

configRouter.get("/workers/:workerId/config", async (req, res, next) => {
  try {
    const token = process.env.WORKER_CONFIG_TOKEN;
    if (token) {
      const auth = String(req.headers.authorization || "");
      if (auth !== `Bearer ${token}`) {
        return res.status(401).json({ message: "Invalid worker config token" });
      }
    }
    const worker = await prisma.workerAgent.findUnique({
      where: { workerId: req.params.workerId },
      include: { storageTarget: true },
    });
    if (!worker) return res.status(404).json({ message: "Worker agent not found" });
    if (!worker.isEnabled) return res.status(409).json({ message: "Worker agent is disabled" });
    const target = worker.storageTarget;
    res.json({
      workerId: worker.workerId,
      name: worker.name,
      environment: worker.environment,
      queueName: worker.queueName,
      routingKey: worker.routingKey,
      prefetch: worker.prefetch,
      configVersion: worker.configVersion,
      isEnabled: worker.isEnabled,
      storageTarget: {
        id: target.id,
        code: target.code,
        name: target.name,
        environment: target.environment,
        endpoint: target.endpoint,
        port: target.port,
        useSsl: target.useSsl,
        bucket: target.bucket,
        region: target.region,
        accessKey: decryptSecret(target.accessKeyEnc),
        secretKey: decryptSecret(target.secretKeyEnc),
      },
    });
  } catch (error) {
    handleError(error, next);
  }
});

configRouter.get("/audit-logs", async (req, res, next) => {
  try {
    const take = Math.min(Number(req.query.take || 100), 500);
    res.json(await prisma.configAuditLog.findMany({
      orderBy: { createdAt: "desc" },
      take,
    }));
  } catch (error) {
    handleError(error, next);
  }
});
