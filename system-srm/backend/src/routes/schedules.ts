import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { orchestratorRequest } from "../services/orchestrator.client";
export const schedulesRouter = Router();
const scheduleSchema = z.object({
  name: z.string().trim().min(1),
  databaseId: z.string().min(1),
  cron: z
    .string()
    .trim()
    .min(9)
    .refine(
      (v) => v.split(/\s+/).length === 5,
      "Cron expression must contain exactly five fields",
    ),
  backupType: z.enum(["FULL", "INCREMENTAL", "DIFFERENTIAL"]).default("FULL"),
  timezone: z.string().trim().min(1).default("UTC"),
  retentionDays: z.number().int().positive().default(30),
  storageTarget: z.string().trim().nullable().optional(),
});
function schedulePayload(schedule: any, db: any) {
  return {
    scheduleId: schedule.id,
    name: schedule.name,
    cron: schedule.cron,
    timezone: schedule.timezone,
    enabled: schedule.enabled,
    backupType: schedule.backupType,
    retentionDays: schedule.retentionDays,
    storageTarget: schedule.storageTarget,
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
  };
}
schedulesRouter.get("/", async (_req, res, next) => {
  try {
    const rows = await prisma.backupSchedule.findMany({
      include: { database: true },
      orderBy: { createdAt: "desc" },
    });
    res.json(
      rows.map((row: any) => {
        const { credentialRef, ...database } = row.database;
        return {
          ...row,
          database: {
            ...database,
            hasCredentials: Boolean(credentialRef),
          },
        };
      }),
    );
  } catch (e) {
    next(e);
  }
});
schedulesRouter.post("/", async (req, res, next) => {
  try {
    const data = scheduleSchema.parse(req.body);
    const db = await prisma.databaseInstance.findUnique({
      where: { id: data.databaseId },
    });
    if (!db) return res.status(404).json({ message: "Database not found" });
    if (!db.credentialRef)
      return res
        .status(400)
        .json({
          message:
            "Database has no saved connection credentials. Add credentials before creating a schedule.",
        });
    const row = await prisma.backupSchedule.create({
      data: { ...data, enabled: true },
    });
    
    try {
      await orchestratorRequest("/api/schedules", {
        method: "POST",
        body: JSON.stringify(schedulePayload(row, db)),
      });
      res.status(201).json(row);
    } catch (error) {
      const reason =
        error instanceof Error
          ? error.message
          : "Orchestrator schedule dispatch failed";
      await prisma.backupSchedule.delete({ where: { id: row.id } });
      return res
        .status(502)
        .json({
          message: `Schedule was not saved because VM2 did not accept it: ${reason}`,
        });
    }
  } catch (e) {
    next(e);
  }
});
schedulesRouter.patch("/:id", async (req, res, next) => {
  try {
    const enabled = z.boolean().parse(req.body.enabled);
    const row = await prisma.backupSchedule.findUnique({
      where: { id: req.params.id },
    });
    if (!row) return res.status(404).json({ message: "Schedule not found" });
    const db = await prisma.databaseInstance.findUnique({
      where: { id: row.databaseId },
    });
    if (!db) return res.status(404).json({ message: "Database not found" });
    await orchestratorRequest(`/api/schedules/${row.id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    });
    const updated = await prisma.backupSchedule.update({
      where: { id: row.id },
      data: { enabled },
    });
    res.json(updated);
  } catch (e) {
    next(e);
  }
});
schedulesRouter.delete("/:id", async (req, res, next) => {
  try {
    const row = await prisma.backupSchedule.findUnique({
      where: { id: req.params.id },
    });
    if (!row) return res.status(404).json({ message: "Schedule not found" });
    await orchestratorRequest(`/api/schedules/${row.id}`, { method: "DELETE" });
    await prisma.backupSchedule.delete({ where: { id: row.id } });
    res.status(204).end();
  } catch (e) {
    next(e);
  }
});
