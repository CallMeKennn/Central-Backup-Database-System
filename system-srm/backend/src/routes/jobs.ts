import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { orchestratorRequest } from "../services/orchestrator.client";
import { requireOrchestratorAuth } from "../services/orchestrator.auth";

export const jobsRouter = Router();
const jobSchema = z.object({
  databaseId: z.string().min(1),
  backupType: z.enum(["FULL", "INCREMENTAL", "DIFFERENTIAL"]).default("FULL"),
});
const statusSchema = z.object({
  status: z.enum(["RUNNING", "SUCCESS", "FAILED", "CANCELED"]),
  progress: z.number().int().min(0).max(100).optional(),
  currentStep: z.string().max(500).nullable().optional(),
  filePath: z.string().max(2000).nullable().optional(),
  fileSizeBytes: z.string().regex(/^\d+$/).nullable().optional(),
  checksum: z.string().max(256).nullable().optional(),
  errorMessage: z.string().max(4000).nullable().optional(),
  storageTargetId: z.string().nullable().optional(),
  storageBucket: z.string().max(500).nullable().optional(),
  storageObjectKey: z.string().max(2000).nullable().optional(),
  storageSizeBytes: z.string().regex(/^\d+$/).nullable().optional(),
});
jobsRouter.get("/", async (req: any, res: any, next: any) => {
  try {
    const status =
      typeof req.query.status === "string" ? req.query.status : undefined;
    const rows = await prisma.backupJob.findMany({
      where: status ? { status: status as never } : undefined,
      include: { database: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    res.json(
      rows.map((row: any) => {
        const { credentialRef, ...database } = row.database;
        return {
          ...row,
          fileSizeBytes: row.fileSizeBytes?.toString() ?? null,
          storageSizeBytes: row.storageSizeBytes?.toString() ?? null,
          database,
        };
      }),
    );
  } catch (e) {
    next(e);
  }
});
jobsRouter.post("/", async (req: any, res: any, next: any) => {
  try {
    console.log("Received job request:", req.body);
    const { databaseId, backupType } = jobSchema.parse(req.body);
    const db = await prisma.databaseInstance.findUnique({
      where: { id: databaseId },
    });
    if (!db) return res.status(404).json({ message: "Database not found" });
    const running = await prisma.backupJob.count({
      where: { databaseId, status: "RUNNING" },
    });
    if (running > 0) {
      return res.status(409).json({
        message: `A backup job is already RUNNING for database ${databaseId}.`,
      });
    }
    if (!db.credentialRef)
      return res.status(400).json({
        message:
          "Database has no saved connection credentials. Add a connection string or form credentials first.",
      });
    const job = await prisma.backupJob.create({
      data: { databaseId, backupType, status: "QUEUED" },
    });
    try {
      const orchestratorResponse = await orchestratorRequest<{
        accepted?: boolean;
      }>("/api/backup-jobs", {
        method: "POST",
        body: JSON.stringify({
          jobId: job.id,
          database: {
            id: db.id,
            name: db.name,
            project: db.project,
            environment: db.environment,
            engine: db.engine,
            host: db.host,
            port: db.port,
            databaseName: db.databaseName,
            runtime: db.runtime,
            credentialRef: db.credentialRef,
          },
          backupType,
        }),
      });
      if (orchestratorResponse?.accepted !== true) {
        throw new Error("Control Plane did not accept the backup job");
      }
      res.status(202).json(job);
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Orchestrator request failed";
      const failed = await prisma.backupJob.update({
        where: { id: job.id },
        data: {
          status: "FAILED",
          finishedAt: new Date(),
          errorMessage: reason,
          currentStep: "Dispatch to VM2 failed",
        },
      });
      return res.status(502).json({
        message: `Job was recorded but dispatch to VM2 failed: ${reason}`,
        job: failed,
      });
    }
  } catch (e) {
    next(e);
  }
});
jobsRouter.patch(
  "/:id/status",
  requireOrchestratorAuth,
  async (req: any, res: any, next: any) => {
    try {
      const data = statusSchema.parse(req.body);
      const update: {
        status: "RUNNING" | "SUCCESS" | "FAILED" | "CANCELED";
        progress?: number;
        currentStep?: string | null;
        filePath?: string | null;
        fileSizeBytes?: bigint | null;
        checksum?: string | null;
        errorMessage?: string | null;
        storageTargetId?: string | null;
        storageBucket?: string | null;
        storageObjectKey?: string | null;
        storageSizeBytes?: bigint | null;
        startedAt?: Date;
        finishedAt?: Date;
      } = { status: data.status };
      if (data.progress !== undefined) update.progress = data.progress;
      if (data.currentStep !== undefined) update.currentStep = data.currentStep;
      if (data.filePath !== undefined) update.filePath = data.filePath;
      if (data.fileSizeBytes !== undefined)
        update.fileSizeBytes =
          data.fileSizeBytes === null ? null : BigInt(data.fileSizeBytes);
      if (data.checksum !== undefined) update.checksum = data.checksum;
      if (data.errorMessage !== undefined)
        update.errorMessage = data.errorMessage;
      if (data.storageTargetId !== undefined)
        update.storageTargetId = data.storageTargetId;
      if (data.storageBucket !== undefined)
        update.storageBucket = data.storageBucket;
      if (data.storageObjectKey !== undefined)
        update.storageObjectKey = data.storageObjectKey;
      if (data.storageSizeBytes !== undefined)
        update.storageSizeBytes =
          data.storageSizeBytes === null
            ? null
            : BigInt(data.storageSizeBytes);
      const existing = await prisma.backupJob.findUnique({
        where: { id: req.params.id },
      });
      if (!existing)
        return res.status(404).json({ message: "Backup job not found" });
      if (data.status === "RUNNING" && !existing.startedAt)
        update.startedAt = new Date();
      if (["SUCCESS", "FAILED", "CANCELED"].includes(data.status)) {
        update.finishedAt = new Date();
        if (!existing.startedAt) update.startedAt = new Date();
      }
      const row = await prisma.backupJob.update({
        where: { id: req.params.id },
        data: update,
      });
      res.json({
        ...row,
        fileSizeBytes: row.fileSizeBytes?.toString() ?? null,
      });
    } catch (e) {
      next(e);
    }
  },
);
