import { Router } from "express";
import { prisma } from "../lib/prisma";
export const dashboardRouter = Router();
dashboardRouter.get("/summary", async (_req, res, next) => {
  try {
    const [databases, jobs, successful, failed, running] = await Promise.all([
      prisma.databaseInstance.count(),
      prisma.backupJob.count(),
      prisma.backupJob.count({ where: { status: "SUCCESS" } }),
      prisma.backupJob.count({ where: { status: "FAILED" } }),
      prisma.backupJob.count({ where: { status: "RUNNING" } }),
    ]);
    res.json({ databases, jobs, successful, failed, running });
  } catch (error) {
    next(error);
  }
});
