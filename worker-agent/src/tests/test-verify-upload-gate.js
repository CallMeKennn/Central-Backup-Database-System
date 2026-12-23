import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

// Populate required module-load env vars before importing handler/config modules.
process.env.WORKER_ID ||= "worker-test-01";
process.env.WORKER_NAME ||= "Worker Test";
process.env.RABBITMQ_HOST ||= "127.0.0.1";
process.env.RABBITMQ_PORT ||= "5672";
process.env.RABBITMQ_USERNAME ||= "test";
process.env.RABBITMQ_PASSWORD ||= "test";
process.env.RABBITMQ_VHOST ||= "/";
process.env.RABBITMQ_QUEUE ||= "test.queue";
process.env.DATABASE_HOST ||= "127.0.0.1";
process.env.DATABASE_PORT ||= "5432";
process.env.DATABASE_NAME ||= "test_db";
process.env.DATABASE_USER ||= "test";
process.env.DATABASE_PASSWORD ||= "test";
process.env.MINIO_ENDPOINT ||= "http://127.0.0.1:9000";
process.env.MINIO_ACCESS_KEY ||= "test-access";
process.env.MINIO_SECRET_KEY ||= "test-secret";

const { classifyVerificationError } = await import(
  "../utils/verify-error-classifier.js"
);
const { handleBackupJob, isBackupUploadAllowed } = await import(
  "../handlers/backup-job.handler.js"
);

function makeTempBackupFile(content = "backup-data-123") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "srm-gate-test-"));
  const filePath = path.join(dir, "job.sql");
  fs.writeFileSync(filePath, content);
  const checksum = createHash("sha256").update(content).digest("hex");
  return { dir, filePath, checksum, fileSizeBytes: Buffer.byteLength(content) };
}

function makeBaseDeps({
  filePath,
  checksum,
  fileSizeBytes,
  verificationResult,
  uploadImpl,
  reportImpl,
}) {
  const calls = {
    uploadBackup: 0,
    uploadReport: 0,
    failJob: [],
    requeueJob: [],
    completeJob: [],
    executeBackup: 0,
    executeVerification: 0,
    sleep: 0,
  };

  const deps = {
    workerConfig: {
      id: "worker-test-01",
      backup: { outputDir: path.dirname(filePath) },
      performance: {
        pgCompress: "1",
        pgRestoreJobs: 2,
        mongoParallelCollections: 2,
        mongoInsertionWorkers: 2,
        minioPartSizeBytes: 16 * 1024 * 1024,
        minioQueueSize: 4,
        uploadRetryCount: 3,
        uploadRetryDelayMs: 1,
      },
      verifyConnections: {},
      rabbitmq: { maxRetries: 3 },
    },
    claimJob: async () => ({
      claimed: true,
      executionToken: "tok-1",
      job: { id: "job-1", connection_id: "conn-1", backup_type: "FULL" },
    }),
    renewLease: async () => true,
    syncWorkerConfig: async () => ({ synced: false }),
    resolveConnection: async () => ({
      id: "conn-1",
      name: "test-db",
      databaseName: "test_db",
      engine: "MYSQL",
      environment: "UAT",
      connectionString: "mysql://user:pass@localhost:3306/test_db",
    }),
    collectSourceDataSize: async () => ({ sourceSizeBytes: 1024, error: null }),
    executeBackup: async () => {
      calls.executeBackup++;
      return {
        jobId: "job-1",
        filePath,
        fileName: path.basename(filePath),
        fileSizeBytes,
        checksum,
        engine: "MYSQL",
        format: "sql",
        dumpMs: 50,
        checksumMs: 0,
        checksumInDump: true,
        compressionConfig: "none",
        parallelismConfig: "dump=1",
        completedAt: new Date().toISOString(),
      };
    },
    saveBackupArtifact: async () => true,
    saveJobMetrics: async () => true,
    updateBackupStep: async () => true,
    updateStorageStatus: async () => true,
    createVerificationJob: async () => ({ id: "vjob-1" }),
    renewVerificationLease: async () => true,
    updateVerificationStep: async () => true,
    completeVerificationJob: async () => true,
    failVerificationJob: async () => true,
    saveVerificationReport: async (_pool, { checks }) => ({
      passed:
        verificationResult?.overallStatus === "PASSED" &&
        !checks.some((c) => c.status === "FAILED" || c.status === "VERIFY_ERROR"),
    }),
    executeVerification: async () => {
      calls.executeVerification++;
      return verificationResult;
    },
    uploadVerificationReportToMinIO: async (args) => {
      calls.uploadReport++;
      if (reportImpl) return reportImpl(args);
      return {
        storageTargetId: "st-1",
        bucket: "system-srm-uat",
        objectKey: "test_db/MYSQL/report.json",
        uploadedAt: new Date().toISOString(),
      };
    },
    uploadBackupPackageToMinIO: async (args) => {
      calls.uploadBackup++;
      if (uploadImpl) return uploadImpl(args);
      return {
        storageTargetId: "st-1",
        bucket: "system-srm-uat",
        objectKey: "test_db/MYSQL/job.sql",
        reportObjectKey: "test_db/MYSQL/report.json",
        objectPrefix: "test_db/MYSQL/",
        verifiedObjectSizeBytes: fileSizeBytes,
        uploadMs: 25,
        uploadedAt: new Date().toISOString(),
      };
    },
    completeJob: async (_pool, _id, _w, _t, _res, metrics) => {
      calls.completeJob.push(metrics);
      return true;
    },
    failJob: async (_pool, _id, _w, _t, msg, opts) => {
      calls.failJob.push({ msg, opts });
      return true;
    },
    requeueJobForRetry: async (_pool, _id, _w, _t, msg, opts) => {
      calls.requeueJob.push({ msg, opts });
      return true;
    },
    publishBackupVerifiedEvent: async () => {},
    sleep: async () => {
      calls.sleep++;
    },
  };

  return { deps, calls };
}

test("classifyVerificationError distinguishes infra VERIFY_ERROR from data FAILED", () => {
  assert.equal(classifyVerificationError({ code: "ECONNREFUSED" }), "VERIFY_ERROR");
  assert.equal(classifyVerificationError({ code: "ENOSPC" }), "VERIFY_ERROR");
  assert.equal(classifyVerificationError({ code: "COMMAND_TIMEOUT" }), "VERIFY_ERROR");
  assert.equal(classifyVerificationError({ code: "53100", message: "disk full" }), "VERIFY_ERROR");
  assert.equal(classifyVerificationError({ name: "MongoNetworkError" }), "VERIFY_ERROR");

  assert.equal(classifyVerificationError({ code: "CHECKSUM_MISMATCH" }), "FAILED");
  assert.equal(classifyVerificationError({ code: "FILE_SIZE_MISMATCH" }), "FAILED");
  assert.equal(classifyVerificationError({ code: "TABLE_COUNT_CHECK_FAILED" }), "FAILED");
  assert.equal(classifyVerificationError({ code: "UNEXPECTED_USE_DATABASE" }), "FAILED");
  assert.equal(
    classifyVerificationError({ message: "ERROR 1064: You have an error in your SQL syntax" }),
    "FAILED",
  );
});

test("isBackupUploadAllowed only returns true when overallStatus=PASSED and report passed", () => {
  assert.equal(isBackupUploadAllowed({ overallStatus: "PASSED" }, { passed: true }), true);
  assert.equal(isBackupUploadAllowed({ overallStatus: "FAILED" }, { passed: false }), false);
  assert.equal(isBackupUploadAllowed({ overallStatus: "VERIFY_ERROR" }, { passed: false }), false);
  assert.equal(isBackupUploadAllowed({ overallStatus: "PASSED" }, { passed: false }), false);
});

test("FAILED verification NEVER uploads backup package, uploads failure report, removes local file, and does not retry", async () => {
  const tmp = makeTempBackupFile();
  const { deps, calls } = makeBaseDeps({
    ...tmp,
    verificationResult: {
      engine: "MYSQL",
      overallStatus: "FAILED",
      durationMs: 40,
      checks: [{ name: "checksum_valid", status: "FAILED", evidence: {} }],
    },
  });

  try {
    const res = await handleBackupJob(
      { job: { id: "job-1", connection_id: "conn-1", backup_type: "FULL" } },
      {},
      null,
      deps,
    );

    assert.equal(res.success, false);
    assert.equal(res.overallStatus, "FAILED");
    assert.equal(res.retryRequested, undefined);
    assert.equal(calls.uploadBackup, 0, "Backup package MUST NOT be uploaded on FAILED");
    assert.equal(calls.uploadReport, 1, "Failure report MUST still be uploaded");
    assert.equal(calls.failJob.length, 1);
    assert.equal(calls.requeueJob.length, 0);
    assert.equal(fs.existsSync(tmp.filePath), false);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test("VERIFY_ERROR NEVER uploads backup package, retains local file, uploads report, and requests RabbitMQ retry", async () => {
  const tmp = makeTempBackupFile();
  const { deps, calls } = makeBaseDeps({
    ...tmp,
    verificationResult: {
      engine: "MYSQL",
      overallStatus: "VERIFY_ERROR",
      durationMs: 30,
      checks: [{ name: "restore_test", status: "VERIFY_ERROR", evidence: {} }],
    },
  });

  try {
    const res = await handleBackupJob(
      { job: { id: "job-1", connection_id: "conn-1", backup_type: "FULL" } },
      {},
      null,
      deps,
    );

    assert.equal(res.success, false);
    assert.equal(res.overallStatus, "VERIFY_ERROR");
    assert.equal(res.retryRequested, true);
    assert.equal(res.retryStage, "VERIFY");
    assert.equal(calls.uploadBackup, 0, "Backup package MUST NOT be uploaded on VERIFY_ERROR");
    assert.equal(calls.uploadReport, 1, "Failure report MUST still be uploaded");
    assert.equal(calls.requeueJob.length, 1);
    assert.equal(calls.requeueJob[0].opts.localFileRetained, true);
    assert.equal(fs.existsSync(tmp.filePath), true, "Local file MUST be retained on VERIFY_ERROR");
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test("MinIO upload retries 3 times in-process, then retains local file and requests UPLOAD retry", async () => {
  const tmp = makeTempBackupFile();
  const { deps, calls } = makeBaseDeps({
    ...tmp,
    verificationResult: {
      engine: "MYSQL",
      overallStatus: "PASSED",
      durationMs: 20,
      checks: [
        { name: "file_exists", status: "PASSED", evidence: {} },
        { name: "file_size", status: "PASSED", evidence: {} },
        { name: "checksum_valid", status: "PASSED", evidence: {} },
        { name: "restore_test", status: "PASSED", evidence: {} },
        { name: "table_count_check", status: "PASSED", evidence: {} },
      ],
    },
    uploadImpl: async () => {
      throw new Error("MinIO temporarily unreachable");
    },
  });

  try {
    const res = await handleBackupJob(
      { job: { id: "job-1", connection_id: "conn-1", backup_type: "FULL" } },
      {},
      null,
      deps,
    );

    assert.equal(res.success, false);
    assert.equal(res.retryRequested, true);
    assert.equal(res.retryStage, "UPLOAD");
    assert.equal(calls.uploadBackup, 3, "Must retry MinIO upload 3 times in-process");
    assert.equal(calls.sleep, 2, "Must wait between upload retries");
    assert.equal(calls.requeueJob[0].opts.retryStage, "UPLOAD");
    assert.equal(calls.requeueJob[0].opts.localFileRetained, true);
    assert.equal(fs.existsSync(tmp.filePath), true, "Local file MUST be kept when upload fails");
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test("UPLOAD retry skips dump and verify, uploads local file, and removes local file after verified upload", async () => {
  const tmp = makeTempBackupFile();
  const { deps, calls } = makeBaseDeps({
    ...tmp,
    verificationResult: {
      engine: "MYSQL",
      overallStatus: "PASSED",
      durationMs: 20,
      checks: [],
    },
  });

  deps.claimJob = async () => ({
    claimed: true,
    executionToken: "tok-2",
    job: {
      id: "job-1",
      connection_id: "conn-1",
      backup_type: "FULL",
      verification_status: "PASSED",
      file_path: tmp.filePath,
      file_size_bytes: String(tmp.fileSizeBytes),
      checksum: tmp.checksum,
      source_size_bytes: "1024",
      dump_ms: 50,
      checksum_ms: 0,
      verify_ms: 20,
    },
  });

  try {
    const res = await handleBackupJob(
      {
        job: { id: "job-1", connection_id: "conn-1", backup_type: "FULL" },
        retry_count: 1,
        retry_stage: "UPLOAD",
      },
      {},
      null,
      deps,
    );

    assert.equal(res.success, true);
    assert.equal(calls.executeBackup, 0, "UPLOAD retry MUST skip dump");
    assert.equal(calls.executeVerification, 0, "UPLOAD retry MUST skip verify");
    assert.equal(calls.uploadBackup, 1);
    assert.equal(calls.completeJob.length, 1);
    assert.equal(fs.existsSync(tmp.filePath), false, "Local file MUST be deleted after verified upload");
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});
