import { Router } from "express";
import { z } from "zod";
import { Client as PgClient } from "pg";
import mysql from "mysql2/promise";
import { MongoClient } from "mongodb";
import { prisma } from "../lib/prisma";
import { decryptSecret, encryptSecret } from "../lib/credential-crypto";

export const databasesRouter = Router();
const baseSchema = z.object({
  name: z.string().trim().min(1),
  project: z.string().trim().min(1),
  environment: z.enum(["PROD", "UAT", "STAGING", "DEV"]),
  engine: z.enum(["POSTGRESQL", "MYSQL", "MONGODB"]),
  runtime: z.enum(["SYSTEMD", "CONTAINER"]),
  secretRef: z.string().trim().optional().default(""),
});
const formSchema = baseSchema.extend({
  connectionMode: z.literal("FORM"),
  host: z.string().trim().min(1),
  port: z.coerce.number().int().min(1).max(65535),
  databaseName: z.string().trim().min(1),
  username: z.string().trim().optional().default(""),
  password: z.string().optional().default(""),
});
const uriSchema = baseSchema.extend({
  connectionMode: z.literal("URI"),
  connectionString: z.string().trim().min(1),
});

function buildUri(
  engine: string,
  host: string,
  port: number,
  databaseName: string,
  username: string,
  password: string,
): string {
  const protocol =
    engine === "POSTGRESQL"
      ? "postgresql"
      : engine === "MYSQL"
        ? "mysql"
        : "mongodb";
  const auth = username
    ? `${encodeURIComponent(username)}${password ? `:${encodeURIComponent(password)}` : ""}@`
    : "";
  return `${protocol}://${auth}${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}/${encodeURIComponent(databaseName)}`;
}
function parseUri(engine: string, raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Connection string is not a valid URI.");
  }
  const valid =
    engine === "POSTGRESQL"
      ? ["postgres:", "postgresql:"]
      : engine === "MYSQL"
        ? ["mysql:"]
        : ["mongodb:", "mongodb+srv:"];
  if (!valid.includes(url.protocol))
    throw new Error(`Connection string protocol does not match ${engine}.`);
  const host = url.hostname;
  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!host || !databaseName)
    throw new Error("Connection string must include host and database name.");
  const defaultPort =
    engine === "POSTGRESQL" ? 5432 : engine === "MYSQL" ? 3306 : 27017;
  return {
    host,
    port: Number(url.port || defaultPort),
    databaseName,
    uri: raw,
  };
}
function safeDatabase(db: any) {
  const { credentialRef, ...safe } = db;
  return { ...safe, hasCredentials: Boolean(credentialRef) };
}
async function testDatabase(engine: string, uri: string, databaseName: string) {
  if (engine === "POSTGRESQL") {
    const client = new PgClient({
      connectionString: uri,
      connectionTimeoutMillis: 6000,
    });
    try {
      await client.connect();
      await client.query("SELECT 1");
    } finally {
      await client.end().catch(() => undefined);
    }
  } else if (engine === "MYSQL") {
    const connection = await mysql.createConnection(uri);
    try {
      await connection.query("SELECT 1");
    } finally {
      await connection.end();
    }
  } else {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 6000 });
    try {
      await client.connect();
      await client.db(databaseName).command({ ping: 1 });
    } finally {
      await client.close();
    }
  }
}

databasesRouter.get("/", async (_req: any, res: any, next: any) => {
  try {
    const rows = await prisma.databaseInstance.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.json(rows.map(safeDatabase));
  } catch (e) {
    next(e);
  }
});

databasesRouter.post("/", async (req: any, res: any, next: any) => {
  try {
    const mode = req.body?.connectionMode;
    let data: any;
    let uri: string;
    let host: string;
    let port: number;
    let databaseName: string;
    if (mode === "URI") {
      const input = uriSchema.parse(req.body);
      const parsed = parseUri(input.engine, input.connectionString);
      ({ host, port, databaseName, uri } = parsed);
      data = {
        name: input.name,
        project: input.project,
        environment: input.environment,
        engine: input.engine,
        runtime: input.runtime,
        secretRef: input.secretRef || null,
        host,
        port,
        databaseName,
      };
    } else {
      const input = formSchema.parse(req.body);
      ({ host, port, databaseName } = input);
      uri = buildUri(
        input.engine,
        host,
        port,
        databaseName,
        input.username,
        input.password,
      );
      data = {
        name: input.name,
        project: input.project,
        environment: input.environment,
        engine: input.engine,
        runtime: input.runtime,
        secretRef: input.secretRef || null,
        host,
        port,
        databaseName,
      };
    }
    const row = await prisma.$transaction(async (tx: any) => {
      const credential = await tx.databaseCredential.create({
        data: { connectionStringEncrypted: encryptSecret(uri) },
      });

      return tx.databaseInstance.create({
        data: { ...data, credentialRef: credential.id },
      });
    });
    res.status(201).json(safeDatabase(row));
  } catch (e) {
    next(e);
  }
});

databasesRouter.get("/:id", async (req: any, res: any, next: any) => {
  try {
    const item = await prisma.databaseInstance.findUnique({
      where: { id: req.params.id },
    });
    if (!item) return res.status(404).json({ message: "Database not found" });
    res.json(safeDatabase(item));
  } catch (e) {
    next(e);
  }
});

databasesRouter.patch("/:id", async (req: any, res: any, next: any) => {
  try {
    const db = await prisma.databaseInstance.findUnique({
      where: { id: req.params.id },
      include: { credential: true },
    });
    if (!db) return res.status(404).json({ message: "Database not found" });

    const mode = req.body?.connectionMode;
    if (mode !== undefined && mode !== "URI" && mode !== "FORM") {
      return res.status(400).json({ message: "Invalid connection mode." });
    }
    const input =
      mode === "URI"
        ? uriSchema.parse(req.body)
        : mode === "FORM"
          ? formSchema.parse(req.body)
          : baseSchema.parse(req.body);

    if (!mode && input.engine !== db.engine) {
      return res.status(400).json({
        message: "Update connection details when changing the database engine.",
      });
    }

    const data: Record<string, unknown> = {
      name: input.name,
      project: input.project,
      environment: input.environment,
      engine: input.engine,
      runtime: input.runtime,
      secretRef: input.secretRef || null,
    };
    let updatedCredential: string | null | undefined;

    if (mode === "URI") {
      const uriInput = input as z.infer<typeof uriSchema>;
      const parsed = parseUri(uriInput.engine, uriInput.connectionString);
      Object.assign(data, {
        host: parsed.host,
        port: parsed.port,
        databaseName: parsed.databaseName,
      });
      updatedCredential = encryptSecret(uriInput.connectionString);
    } else if (mode === "FORM") {
      const formInput = input as z.infer<typeof formSchema>;
      let username = formInput.username;
      let password = formInput.password;
      let query = "";
      if (db.credential && formInput.engine === db.engine) {
        const savedUri = new URL(
          decryptSecret(db.credential.connectionStringEncrypted),
        );
        username ||= decodeURIComponent(savedUri.username);
        password ||= decodeURIComponent(savedUri.password);
        query = savedUri.search;
      }
      const uri = `${buildUri(
        formInput.engine,
        formInput.host,
        formInput.port,
        formInput.databaseName,
        username,
        password,
      )}${query}`;
      Object.assign(data, {
        host: formInput.host,
        port: formInput.port,
        databaseName: formInput.databaseName,
      });
      updatedCredential = encryptSecret(uri);
    }

    const row = await prisma.$transaction(async (tx: any) => {
      if (updatedCredential !== undefined) {
        if (db.credentialRef) {
          await tx.databaseCredential.update({
            where: { id: db.credentialRef },
            data: { connectionStringEncrypted: updatedCredential },
          });
        } else {
          const credential = await tx.databaseCredential.create({
            data: { connectionStringEncrypted: updatedCredential },
          });
          data.credentialRef = credential.id;
        }
        data.status = "UNKNOWN";
        data.lastTestedAt = null;
        data.lastTestResult = null;
      }
      return tx.databaseInstance.update({
        where: { id: db.id },
        data,
      });
    });
    res.json(safeDatabase(row));
  } catch (e) {
    next(e);
  }
});

databasesRouter.delete("/:id", async (req: any, res: any, next: any) => {
  try {
    const db = await prisma.databaseInstance.findUnique({
      where: { id: req.params.id },
      select: { id: true, credentialRef: true },
    });
    if (!db) return res.status(404).json({ message: "Database not found" });

    const jobCount = await prisma.backupJob.count({
      where: { databaseId: db.id },
    });
    if (jobCount > 0) {
      return res.status(409).json({
        message: "Database cannot be deleted while backup job history exists.",
      });
    }

    await prisma.$transaction(async (tx: any) => {
      await tx.databaseInstance.delete({ where: { id: db.id } });
      if (db.credentialRef) {
        await tx.databaseCredential.delete({
          where: { id: db.credentialRef },
        });
      }
    });
    res.status(204).end();
  } catch (e) {
    next(e);
  }
});

databasesRouter.post(
  "/:id/test-connection",
  async (req: any, res: any, next: any) => {
    try {
      const db = await prisma.databaseInstance.findUnique({
        where: { id: req.params.id },
        include: { credential: true },
      });
      if (!db) return res.status(404).json({ message: "Database not found" });
      if (!db.credential)
        return res.status(400).json({
          message:
            "No saved credentials/connection string. Edit the registration and add connection details.",
        });
      try {
        await testDatabase(
          db.engine,
          decryptSecret(db.credential.connectionStringEncrypted),
          db.databaseName,
        );
        await prisma.databaseInstance.update({
          where: { id: db.id },
          data: {
            status: "UP",
            lastTestedAt: new Date(),
            lastTestResult: "SUCCESS",
          },
        });
        res.json({
          reachable: true,
          message: `${db.engine} authentication and SELECT/PING succeeded.`,
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Database connection failed";
        await prisma.databaseInstance.update({
          where: { id: db.id },
          data: {
            status: "DOWN",
            lastTestedAt: new Date(),
            lastTestResult: "FAILED",
          },
        });
        res.status(502).json({ reachable: false, message });
      }
    } catch (e) {
      next(e);
    }
  },
);
