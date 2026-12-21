import { createHash } from "node:crypto";
import {
  S3Client,
  HeadBucketCommand,
  CreateBucketCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import path from "node:path";
import fs from "node:fs";

function requiredEnv(name) {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }

  return value;
}

let activeStorageTarget = null;

function createS3Client(target) {
  let endpoint = String(target.endpoint || "").trim();
  const useSsl =
    typeof target.useSsl === "boolean"
      ? target.useSsl
      : process.env.MINIO_USE_SSL === "true";
  const port = Number(target.port || process.env.MINIO_PORT || 9000);

  if (!/^https?:\/\//i.test(endpoint)) {
    endpoint = `${useSsl ? "https" : "http"}://${endpoint}`;
  } else if (
    typeof target.useSsl === "boolean" &&
    !endpoint.toLowerCase().startsWith(
      `${useSsl ? "https" : "http"}://`,
    )
  ) {
    // The centralized useSsl flag is authoritative when it conflicts with
    // an endpoint that incorrectly contains a protocol prefix.
    endpoint = `${useSsl ? "https" : "http"}://${endpoint.replace(
      /^https?:\/\//i,
      "",
    )}`;
  }

  const endpointUrl = new URL(endpoint);
  if (!endpointUrl.port && port) {
    endpointUrl.port = String(port);
  }
  endpoint = endpointUrl.toString();

  return new S3Client({
    endpoint,
    region: target.region || process.env.MINIO_REGION || "us-east-1",
    forcePathStyle: true,
    credentials: {
      accessKeyId: target.accessKey,
      secretAccessKey: target.secretKey,
    },
  });
}

let s3 = createS3Client({
  endpoint: requiredEnv("MINIO_ENDPOINT"),
  port: Number(process.env.MINIO_PORT || 9000),
  useSsl: process.env.MINIO_USE_SSL === "true",
  region: process.env.MINIO_REGION || "us-east-1",
  accessKey: requiredEnv("MINIO_ACCESS_KEY"),
  secretKey: requiredEnv("MINIO_SECRET_KEY"),
});

function isProtocolMismatch(error) {
  return (
    error?.code === "EPROTO" ||
    /wrong version number|ssl3_get_record/i.test(
      String(error?.message || ""),
    )
  );
}

async function retryWithAlternateProtocol(operation) {
  try {
    return await operation();
  } catch (error) {
    if (!isProtocolMismatch(error)) {
      throw error;
    }

    const target =
      activeStorageTarget ||
      (() => {
        const endpoint = requiredEnv("MINIO_ENDPOINT");
        return {
          endpoint,
          port: Number(process.env.MINIO_PORT || 9000),
          useSsl: process.env.MINIO_USE_SSL === "true",
          region: process.env.MINIO_REGION || "us-east-1",
          accessKey: requiredEnv("MINIO_ACCESS_KEY"),
          secretKey: requiredEnv("MINIO_SECRET_KEY"),
        };
      })();

    const originalEndpoint = String(target.endpoint || "");
    let alternateEndpoint = originalEndpoint;
    if (/^https?:\/\//i.test(alternateEndpoint)) {
      alternateEndpoint = alternateEndpoint.replace(
        /^https:/i,
        "http:",
      ).replace(/^http:/i, "https:");
    }

    const alternateTarget = {
      ...target,
      endpoint: alternateEndpoint,
      useSsl: !(
        typeof target.useSsl === "boolean"
          ? target.useSsl
          : process.env.MINIO_USE_SSL === "true"
      ),
    };

    console.warn(
      "[MinIO] SSL protocol mismatch detected; retrying with alternate protocol",
      {
        endpoint: alternateEndpoint,
        useSsl: alternateTarget.useSsl,
      },
    );

    s3 = createS3Client(alternateTarget);
    return operation();
  }
}

export function setMinIORuntimeConfig(storageTarget) {
  if (!storageTarget?.endpoint || !storageTarget?.accessKey || !storageTarget?.secretKey) {
    throw new Error("Incomplete centralized MinIO configuration");
  }
  activeStorageTarget = storageTarget;
  s3 = createS3Client(storageTarget);
  console.log("[MinIO] Reloaded centralized storage config", {
    storageTargetId: storageTarget.id,
    code: storageTarget.code,
    environment: storageTarget.environment,
  });
}

function resolveBucket(environment) {
  const env = String(environment || "UAT").toUpperCase();
  const buckets = {
    DEV: "system-srm-dev",
    UAT: "system-srm-uat",
    STAGING: "system-srm-staging",
    PROD: "system-srm-prod",
  };
  const bucket = buckets[env];

  if (!bucket) {
    throw new Error(`Unsupported environment: ${environment}`);
  }

  return bucket;
}

function safeSegment(value) {
  return String(value || "unknown").replace(/[^a-zA-Z0-9._-]/g, "_");
}

function resolveJobNumber(job) {
  const providedNumber = String(job.job_number ?? job.jobNumber ?? "").replace(
    /\D/g,
    "",
  );

  if (providedNumber) {
    return providedNumber;
  }

  return createHash("sha256")
    .update(String(job.id))
    .digest()
    .readBigUInt64BE(0)
    .toString();
}

function formatDateFolder(dateValue) {
  const date = new Date(dateValue);

  if (Number.isNaN(date.getTime())) {
    throw new Error("Invalid backup start date for MinIO object prefix.");
  }

  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const year = date.getUTCFullYear();

  return `${day}-${month}-${year}`;
}

function resolveStorageContext(connection, job, backupStartedAt) {
  const environment =
    process.env.SYSTEM_SRM_ENV || connection.environment || "UAT";
  const bucket =
    activeStorageTarget?.bucket || resolveBucket(environment);
  const databaseName = safeSegment(connection.databaseName);
  const engine = safeSegment(String(connection.engine).toUpperCase());
  const dateFolder = formatDateFolder(backupStartedAt);
  const jobFolder = `JOB-${resolveJobNumber(job)}`;
  const objectPrefix = [
    databaseName,
    engine,
    dateFolder,
    jobFolder,
    "",
  ].join("/");

  return {
    bucket,
    storageTargetId: activeStorageTarget?.id || null,
    databaseName,
    engine,
    objectPrefix,
    environment: String(environment).toUpperCase(),
  };
}

async function ensureBucket(bucket) {
  await retryWithAlternateProtocol(async () => {
    try {
      await s3.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch (error) {
      const statusCode = error?.$metadata?.httpStatusCode;

      if (statusCode !== 404 && error?.name !== "NotFound") {
        throw error;
      }

      await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    }
  });
}

async function uploadFile({ filePath, bucket, objectKey, contentType, metadata }) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`File does not exist: ${filePath}`);
  }

  await retryWithAlternateProtocol(async () => {
    const upload = new Upload({
      client: s3,
      params: {
        Bucket: bucket,
        Key: objectKey,
        Body: fs.createReadStream(filePath),
        ContentType: contentType,
        Metadata: metadata,
      },
      partSize: 10 * 1024 * 1024,
      queueSize: 2,
      leavePartsOnError: false,
    });
    await upload.done();
  });
}

async function uploadContent({ content, bucket, objectKey, contentType, metadata }) {
  await retryWithAlternateProtocol(async () => {
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: Buffer.from(content),
        ContentType: contentType,
        Metadata: metadata,
      }),
    );
  });
}

function databaseEngine(engine) {
  const normalized = String(engine).toUpperCase();
  const engines = {
    POSTGRESQL: "postgresql",
    MYSQL: "mysql",
    MONGODB: "mongodb",
  };
  const value = engines[normalized];

  if (!value) {
    throw new Error(`Unsupported database engine for metadata: ${engine}`);
  }

  return value;
}

function backupType(value) {
  const normalized = String(value || "FULL").toUpperCase();

  if (!["FULL", "INCREMENTAL", "DIFFERENTIAL"].includes(normalized)) {
    throw new Error(`Unsupported backup type: ${value}`);
  }

  return normalized;
}

function buildMetadata({
  backupResult,
  backupStartedAt,
  connection,
  job,
  storageContext,
}) {
  const artifact = path.basename(backupResult.filePath);
  const sizeBytes = Number(backupResult.fileSizeBytes);
  const host = String(connection.host || "").trim();
  const port = Number(connection.port);
  const startedAt = new Date(backupStartedAt);
  const completedAt = new Date(backupResult.completedAt);

  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    throw new Error("Invalid backup artifact size for metadata.json.");
  }

  if (!artifact || !host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Incomplete backup metadata for metadata.json.");
  }

  if (
    Number.isNaN(startedAt.getTime()) ||
    Number.isNaN(completedAt.getTime())
  ) {
    throw new Error("Invalid backup timestamps for metadata.json.");
  }

  if (!/^[a-f0-9]{64}$/i.test(String(backupResult.checksum || ""))) {
    throw new Error("Invalid SHA256 checksum for checksum.sha256.");
  }

  return {
    schema_version: "1.0",
    backup_id: String(job.id),
    job_id: String(job.id),
    environment: storageContext.environment,
    database: {
      name: String(connection.databaseName),
      engine: databaseEngine(connection.engine),
      host,
      port,
    },
    backup: {
      type: backupType(job.backup_type),
      started_at: startedAt.toISOString(),
      completed_at: completedAt.toISOString(),
      status: "SUCCESS",
      artifact,
      size_bytes: sizeBytes,
    },
    integrity: {
      algorithm: "SHA256",
      checksum_file: "checksum.sha256",
    },
    storage: {
      bucket: storageContext.bucket,
      object_prefix: storageContext.objectPrefix,
    },
  };
}

export async function uploadVerificationReportToMinIO({
  connection,
  job,
  backupStartedAt,
  verificationReport,
}) {
  const context = resolveStorageContext(connection, job, backupStartedAt);
  const objectKey = `${context.objectPrefix}verification-report.json`;

  await ensureBucket(context.bucket);
  await uploadContent({
    content: `${JSON.stringify(verificationReport, null, 2)}\n`,
    bucket: context.bucket,
    objectKey,
    contentType: "application/json; charset=utf-8",
    metadata: {
      "backup-job-id": String(job.id),
      "verification-job-id": String(verificationReport.verification_job_id),
      "database-name": context.databaseName,
      "database-engine": context.engine,
    },
  });

  return {
    storageTargetId: context.storageTargetId,
    bucket: context.bucket,
    objectKey,
    objectPrefix: context.objectPrefix,
    uploadedAt: new Date().toISOString(),
  };
}

export async function uploadBackupPackageToMinIO({
  backupResult,
  backupStartedAt,
  connection,
  job,
  verificationReport,
}) {
  if (verificationReport?.status !== "PASSED") {
    throw new Error("Only a PASSED verification report can upload a backup package.");
  }

  const context = resolveStorageContext(connection, job, backupStartedAt);
  const artifactName = path.basename(backupResult.filePath);
  const artifactKey = `${context.objectPrefix}${artifactName}`;
  const checksumKey = `${context.objectPrefix}checksum.sha256`;
  const metadataKey = `${context.objectPrefix}metadata.json`;
  const reportKey = `${context.objectPrefix}verification-report.json`;
  const metadata = buildMetadata({
    backupResult,
    backupStartedAt,
    connection,
    job,
    storageContext: context,
  });
  const objectMetadata = {
    "backup-job-id": String(job.id),
    "database-name": context.databaseName,
    "database-engine": context.engine,
  };

  await ensureBucket(context.bucket);
  await uploadContent({
    content: `${JSON.stringify(verificationReport, null, 2)}\n`,
    bucket: context.bucket,
    objectKey: reportKey,
    contentType: "application/json; charset=utf-8",
    metadata: {
      ...objectMetadata,
      "verification-job-id": String(verificationReport.verification_job_id),
    },
  });
  await uploadFile({
    filePath: backupResult.filePath,
    bucket: context.bucket,
    objectKey: artifactKey,
    contentType: "application/octet-stream",
    metadata: {
      ...objectMetadata,
      checksum: String(backupResult.checksum),
    },
  });
  await uploadContent({
    content: `${backupResult.checksum}  ${artifactName}\n`,
    bucket: context.bucket,
    objectKey: checksumKey,
    contentType: "text/plain; charset=utf-8",
    metadata: objectMetadata,
  });
  await uploadContent({
    content: `${JSON.stringify(metadata, null, 2)}\n`,
    bucket: context.bucket,
    objectKey: metadataKey,
    contentType: "application/json; charset=utf-8",
    metadata: objectMetadata,
  });
  const uploadedAt = new Date().toISOString();

  return {
    storageTargetId: context.storageTargetId,
    bucket: context.bucket,
    objectKey: artifactKey,
    objectPrefix: context.objectPrefix,
    checksumObjectKey: checksumKey,
    metadataObjectKey: metadataKey,
    reportObjectKey: reportKey,
    uploadedAt,
  };
}
