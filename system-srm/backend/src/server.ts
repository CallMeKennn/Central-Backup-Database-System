import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { healthRouter } from "./routes/health";
import { dashboardRouter } from "./routes/dashboard";
import { databasesRouter } from "./routes/databases";
import { jobsRouter } from "./routes/jobs";
import { schedulesRouter } from "./routes/schedules";
import { verificationRouter } from "./routes/verification";
import { configRouter } from "./routes/config";
import { ZodError } from "zod";
import { Prisma } from "@prisma/client";
const app = express();
app.use(helmet());
app.use(cors({ origin: process.env.CORS_ORIGIN?.split(",") ?? true }));
app.use(express.json({ limit: "1mb" }));
app.use(morgan("combined"));
app.use("/api/health", healthRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/databases", databasesRouter);
app.use("/api/backup-jobs", jobsRouter);
app.use("/api/schedules", schedulesRouter);
app.use("/api/verification", verificationRouter);
app.use("/api/config", configRouter);
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        message: "Invalid request",
        issues: err.issues,
      });
      return;
    }
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      res.status(409).json({ message: "Duplicate or conflicting configuration" });
      return;
    }
    console.error(err);
    res.status(500).json({ message: "Internal server error" });
  },
);
const port = Number(process.env.APP_PORT ?? 8080);
app.listen(port, "0.0.0.0", () =>
  console.log(`system-srm API listening on ${port}`),
);
