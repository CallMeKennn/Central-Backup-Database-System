import { Router } from "express";
import { prisma } from "../lib/prisma";
export const dashboardRouter = Router();
dashboardRouter.get("/summary", async (_req, res, next) => {
  try {
    const [databases, jobs, successful, failed, running, queued, skipped, batches] = await Promise.all([
      prisma.databaseInstance.count(),
      prisma.backupJob.count(),
      prisma.backupJob.count({ where: { status: "SUCCESS" } }),
      prisma.backupJob.count({ where: { status: "FAILED" } }),
      prisma.backupJob.count({ where: { status: "RUNNING" } }),
      prisma.backupJob.count({ where: { status: "QUEUED" } }),
      prisma.backupJob.count({ where: { status: "SKIPPED" as never } }),
      prisma.backupBatch.findMany({
        include: { items: true, jobs: true },
        orderBy: { runDate: "desc" },
        take: 10,
      }),
    ]);
    res.json({
      databases,
      jobs,
      successful,
      failed,
      running,
      queued,
      skipped,
      successRate: jobs > 0 ? Number(((successful / jobs) * 100).toFixed(1)) : null,
      batches: batches.map((batch: any) => ({
        ...batch,
        jobs: (batch.jobs || []).map((job: any) => ({
          ...job,
          fileSizeBytes: job.fileSizeBytes?.toString() ?? null,
          storageSizeBytes: job.storageSizeBytes?.toString() ?? null,
          sourceSizeBytes: job.sourceSizeBytes?.toString() ?? null,
        })),
      })),
    });
  } catch (error) {
    next(error);
  }
});
