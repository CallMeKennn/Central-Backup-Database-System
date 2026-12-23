import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { rm } from "node:fs/promises";

import {
  claimJob,
  renewLease,
  completeJob,
  failJob,
  requeueJobForRetry,
  saveBackupArtifact,
  saveJobMetrics,
  updateBackupStep,
  updateStorageStatus,
} from "../jobs/job.repository.js";

import {
  createVerificationJob,
  renewVerificationLease,
  updateVerificationStep,
  completeVerificationJob,
  failVerificationJob,
} from "../jobs/verification-job.repository.js";

import { saveVerificationReport } from "../jobs/verification-report.repository.js";

import { workerConfig, buildConfigSignature } from "../config/worker.config.js";
import { resolveConnection } from "../connections/connection.resolver.js";

import { executeBackup } from "../executors/backup-executor.dispatcher.js";
import { executeVerification } from "../executors/verification-executor.dispatcher.js";
import {
  uploadBackupPackageToMinIO,
  uploadVerificationReportToMinIO,
} from "../storage/minio-uploader.js";

import { publishBackupVerifiedEvent } from "../notification/notification.publisher.js";
import { syncWorkerConfig } from "../config/centralized-config.js";
import { collectSourceDataSize } from "../utils/source-size.collector.js";
import { classifyVerificationError } from "../utils/verify-error-classifier.js";

const HEARTBEAT_INTERVAL_MS = 20_000;

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function createVerificationReport({
  job,
  jobId,
  verificationJob,
  connection,
  verificationResult,
}) {
  const rawStatus = String(verificationResult.overallStatus || "FAILED").toUpperCase();
  const status =
    rawStatus === "PASSED"
      ? "PASSED"
      : rawStatus === "VERIFY_ERROR"
        ? "VERIFY_ERROR"
        : "FAILED";
  const backupType = String(job.backup_type || "FULL").toUpperCase();
  const backupJobName =
    job.name ||
    job.job_name ||
    `${connection.name || connection.databaseName} ${backupType} Backup (${jobId})`;

  return {
    verification_job_id: String(verificationJob.id),
    verification_job_status: status,
    backup_job_id: String(jobId),
    backup_job_name: String(backupJobName),
    backup_status: status,
    status,
    checks: verificationResult.checks,
  };
}

/**
 * Only PASSED verification results may ever trigger backup package upload.
 */
export function isBackupUploadAllowed(verificationResult, savedReport) {
  return (
    verificationResult?.overallStatus === "PASSED" &&
    savedReport?.passed === true
  );
}

/**
 * Check whether an upload retry payload can resume straight from the local file
 * without re-running dump and verification.
 */
function canResumeUploadOnly(payload, claimedJob) {
  if (payload?.retry_stage !== "UPLOAD") return false;
  if (claimedJob?.verification_status !== "PASSED") return false;
  if (!claimedJob?.file_path || !claimedJob?.checksum) return false;
  if (!fs.existsSync(claimedJob.file_path)) return false;

  const expectedSize = Number(claimedJob.file_size_bytes);
  if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) return false;

  try {
    const stat = fs.statSync(claimedJob.file_path);
    return stat.isFile() && stat.size === expectedSize;
  } catch {
    return false;
  }
}

export async function handleBackupJob(
  payload,
  dbPool,
  rabbitChannel = null,
  deps = {},
) {
  const fn = {
    claimJob: deps.claimJob || claimJob,
    renewLease: deps.renewLease || renewLease,
    completeJob: deps.completeJob || completeJob,
    failJob: deps.failJob || failJob,
    requeueJobForRetry: deps.requeueJobForRetry || requeueJobForRetry,
    saveBackupArtifact: deps.saveBackupArtifact || saveBackupArtifact,
    saveJobMetrics: deps.saveJobMetrics || saveJobMetrics,
    updateBackupStep: deps.updateBackupStep || updateBackupStep,
    updateStorageStatus: deps.updateStorageStatus || updateStorageStatus,
    createVerificationJob: deps.createVerificationJob || createVerificationJob,
    renewVerificationLease: deps.renewVerificationLease || renewVerificationLease,
    updateVerificationStep: deps.updateVerificationStep || updateVerificationStep,
    completeVerificationJob: deps.completeVerificationJob || completeVerificationJob,
    failVerificationJob: deps.failVerificationJob || failVerificationJob,
    saveVerificationReport: deps.saveVerificationReport || saveVerificationReport,
    syncWorkerConfig: deps.syncWorkerConfig || syncWorkerConfig,
    resolveConnection: deps.resolveConnection || resolveConnection,
    collectSourceDataSize: deps.collectSourceDataSize || collectSourceDataSize,
    executeBackup: deps.executeBackup || executeBackup,
    executeVerification: deps.executeVerification || executeVerification,
    uploadBackupPackageToMinIO:
      deps.uploadBackupPackageToMinIO || uploadBackupPackageToMinIO,
    uploadVerificationReportToMinIO:
      deps.uploadVerificationReportToMinIO || uploadVerificationReportToMinIO,
    publishBackupVerifiedEvent:
      deps.publishBackupVerifiedEvent || publishBackupVerifiedEvent,
    sleep: deps.sleep || sleep,
  };

  const config = deps.workerConfig || workerConfig;
  const maxRetries = Number(config?.rabbitmq?.maxRetries ?? 3);
  const uploadRetryCount = Number(config?.performance?.uploadRetryCount ?? 3);
  const uploadRetryDelayMs = Number(config?.performance?.uploadRetryDelayMs ?? 5_000);
  const currentRetryCount = Number(payload?.retry_count ?? 0);

  const job = payload?.job;
  if (!job?.id) {
    throw new Error("Invalid message: missing job.id");
  }

  const claim = await fn.claimJob(dbPool, job.id, config.id);
  if (!claim.claimed) {
    return {
      acknowledged: true,
      claimed: false,
      reason: claim.reason,
    };
  }

  const claimedJob = claim.job || job;
  const executionToken = claim.executionToken;
  const pipelineStartedAtMs = Date.now();

  await fn.syncWorkerConfig();

  let leaseLost = false;
  let heartbeatRunning = false;

  let verificationJob = null;
  let verificationCompleted = false;
  let verificationFailed = false;
  let verificationReportSaved = false;
  let verificationReportUploaded = false;
  let notificationSent = false;
  let storageOperationStarted = false;
  let keepLocalFileOnFailure = false;
  let localFileDeleted = false;

  let connection = null;
  let backupResult = null;
  let verificationResult = null;
  let verificationReport = null;
  let backupStartedAt = null;
  let sourceSizeBytes = null;
  let dumpMs = null;
  let checksumMs = null;
  let verifyMs = null;
  let uploadMs = null;
  let configSignature = null;
  let currentStage = "INIT";

  const heartbeat = setInterval(async () => {
    if (heartbeatRunning || leaseLost) return;
    heartbeatRunning = true;

    try {
      const renewed = await fn.renewLease(
        dbPool,
        job.id,
        config.id,
        executionToken,
      );
      if (!renewed) {
        leaseLost = true;
        return;
      }

      if (verificationJob && !verificationCompleted && !verificationFailed) {
        const verificationRenewed = await fn.renewVerificationLease(
          dbPool,
          verificationJob.id,
          config.id,
          executionToken,
        );
        if (
          !verificationRenewed &&
          !verificationCompleted &&
          !verificationFailed
        ) {
          leaseLost = true;
        }
      }
    } catch (error) {
      console.error("[Pipeline] Heartbeat failed:", error);
      leaseLost = true;
    } finally {
      heartbeatRunning = false;
    }
  }, HEARTBEAT_INTERVAL_MS);

  heartbeat.unref?.();

  async function updateBackupStepOrThrow(step, progress) {
    const updated = await fn.updateBackupStep(
      dbPool,
      job.id,
      config.id,
      executionToken,
      step,
      progress,
    );
    if (!updated) {
      leaseLost = true;
      throw new Error(
        `Cannot update Backup Job step: ${step}. Ownership lost.`,
      );
    }
  }

  async function updateVerificationStepOrThrow(step, progress) {
    const updated = await fn.updateVerificationStep(
      dbPool,
      verificationJob.id,
      config.id,
      executionToken,
      step,
      progress,
    );
    if (!updated) {
      leaseLost = true;
      throw new Error(
        `Cannot update Verification Job step: ${step}. Ownership lost.`,
      );
    }
  }

  async function uploadReportWithoutBackup(report, checks, engine, reason) {
    storageOperationStarted = true;

    const reportStorageStarted = await fn.updateStorageStatus(
      dbPool,
      job.id,
      config.id,
      executionToken,
      { status: "UPLOADING" },
    );
    if (!reportStorageStarted) {
      leaseLost = true;
      throw new Error(
        "Cannot start verification report upload: ownership lost",
      );
    }

    await updateBackupStepOrThrow("UPLOADING_VERIFICATION_REPORT", 85);

    const reportUploadResult = await fn.uploadVerificationReportToMinIO({
      connection,
      job,
      backupStartedAt,
      verificationReport: report,
    });

    verificationReportUploaded = true;

    await fn.saveVerificationReport(dbPool, {
      verificationJobId: verificationJob.id,
      backupJobId: job.id,
      engine,
      checks,
      reportStorage: {
        bucket: reportUploadResult.bucket,
        object_key: reportUploadResult.objectKey,
        uploaded_at: reportUploadResult.uploadedAt,
      },
    });

    const reportStorageFailed = await fn.updateStorageStatus(
      dbPool,
      job.id,
      config.id,
      executionToken,
      {
        status: "FAILED",
        storageTargetId: reportUploadResult.storageTargetId,
        bucket: reportUploadResult.bucket,
        objectKey: reportUploadResult.objectKey,
        error: reason,
      },
    );
    if (!reportStorageFailed) {
      leaseLost = true;
      throw new Error(
        "Cannot record failed verification report storage: ownership lost",
      );
    }

    storageOperationStarted = false;
  }

  async function notifyVerificationOutcome({
    passed,
    overallStatus = null,
    message,
    errorMsg = null,
    storage = null,
  }) {
    if (notificationSent) return;
    notificationSent = true;

    await fn.publishBackupVerifiedEvent({
      channel: rabbitChannel,
      job,
      connection,
      backupResult,
      verificationResult,
      storageResult: storage,
      verifyResult: {
        passed,
        overallStatus:
          overallStatus ||
          verificationResult?.overallStatus ||
          (passed ? "PASSED" : "FAILED"),
        artifactKey:
          storage?.objectKey ||
          backupResult?.objectKey ||
          backupResult?.artifactKey ||
          null,
        sizeBytes:
          backupResult?.fileSizeBytes ??
          backupResult?.sizeBytes ??
          backupResult?.size ??
          null,
        sourceSizeBytes,
        durationMs: verifyMs ?? verificationResult?.durationMs ?? null,
        dumpMs,
        checksumMs,
        verifyMs,
        uploadMs,
        totalDurationMs: Math.max(0, Date.now() - pipelineStartedAtMs),
        message,
        error: errorMsg,
      },
    });
  }

  async function safeRemoveLocalBackup(reason) {
    if (!backupResult?.filePath || localFileDeleted) return;
    try {
      await rm(backupResult.filePath, { force: true });
      localFileDeleted = true;
      console.log(`[Pipeline] Removed local backup file (${reason}):`, backupResult.filePath);
    } catch (rmErr) {
      console.warn(`[Pipeline] Could not remove local backup file:`, rmErr.message);
    }
  }

  try {
    // --------------------------------------------------
    // 1. RESOLVE CONNECTION
    // --------------------------------------------------
    currentStage = "RESOLVING_CONNECTION";
    await updateBackupStepOrThrow("RESOLVING_CONNECTION", 5);
    connection = await fn.resolveConnection(dbPool, job.connection_id);
    if (leaseLost) {
      throw new Error("Worker lost Job ownership");
    }

    configSignature = buildConfigSignature(connection.engine);
    const resumeUploadOnly = canResumeUploadOnly(payload, claimedJob);

    if (resumeUploadOnly) {
      // Skip dump & verify on UPLOAD retry when verified local artifact is still intact.
      console.log(`[Pipeline] Resuming upload-only retry for job ${job.id}`);
      backupStartedAt = claimedJob.started_at
        ? new Date(claimedJob.started_at).toISOString()
        : new Date().toISOString();
      sourceSizeBytes =
        claimedJob.source_size_bytes != null
          ? Number(claimedJob.source_size_bytes)
          : null;
      dumpMs = claimedJob.dump_ms != null ? Number(claimedJob.dump_ms) : null;
      checksumMs =
        claimedJob.checksum_ms != null ? Number(claimedJob.checksum_ms) : null;
      verifyMs =
        claimedJob.verify_ms != null ? Number(claimedJob.verify_ms) : null;
      backupResult = {
        jobId: job.id,
        filePath: claimedJob.file_path,
        fileName: path.basename(claimedJob.file_path),
        fileSizeBytes: Number(claimedJob.file_size_bytes),
        checksum: claimedJob.checksum,
        engine: connection.engine,
        completedAt: new Date().toISOString(),
      };
      verificationResult = {
        engine: connection.engine,
        overallStatus: "PASSED",
        checks: [],
        durationMs: verifyMs ?? 0,
      };
      verificationReport = {
        verification_job_id: String(claimedJob.verification_job_id || job.id),
        verification_job_status: "PASSED",
        backup_job_id: String(job.id),
        backup_job_name: String(
          job.name || `${connection.name || connection.databaseName} Backup (${job.id})`,
        ),
        backup_status: "PASSED",
        status: "PASSED",
        checks: [],
      };
      verificationCompleted = true;
      verificationReportSaved = true;
    } else {
      // --------------------------------------------------
      // 2. COLLECT SOURCE DATA SIZE (non-fatal)
      // --------------------------------------------------
      currentStage = "COLLECTING_SOURCE_SIZE";
      const sizeInfo = await fn.collectSourceDataSize(connection);
      sourceSizeBytes = sizeInfo?.sourceSizeBytes ?? null;

      // --------------------------------------------------
      // 3. DUMP + SHA-256
      // --------------------------------------------------
      currentStage = "BACKUP";
      await updateBackupStepOrThrow("BACKUP_RUNNING", 10);

      backupStartedAt = new Date().toISOString();
      const backupOutputDir =
        config?.backup?.outputDir ||
        process.env.BACKUP_OUTPUT_DIR ||
        path.join(os.tmpdir(), "system-srm-backups");

      const dumpWallStart = Date.now();
      backupResult = await fn.executeBackup(connection, {
        jobId: job.id,
        outputDir: backupOutputDir,
        timeoutMs: 3600000,
        pgCompress: config?.performance?.pgCompress,
        mongoParallelCollections: config?.performance?.mongoParallelCollections,
      });
      dumpMs =
        typeof backupResult?.dumpMs === "number"
          ? backupResult.dumpMs
          : Date.now() - dumpWallStart;
      checksumMs =
        typeof backupResult?.checksumMs === "number"
          ? backupResult.checksumMs
          : 0;

      if (leaseLost) {
        throw new Error("Worker lost Job ownership after backup");
      }

      const artifactSaved = await fn.saveBackupArtifact(
        dbPool,
        job.id,
        config.id,
        executionToken,
        backupResult,
        {
          sourceSizeBytes,
          configSignature,
        },
      );
      if (!artifactSaved) {
        leaseLost = true;
        throw new Error("Cannot save backup artifact: ownership lost");
      }

      // --------------------------------------------------
      // 4. CREATE VERIFICATION JOB & VERIFY
      // --------------------------------------------------
      currentStage = "VERIFY";
      verificationJob = await fn.createVerificationJob(
        dbPool,
        job.id,
        config.id,
        executionToken,
      );

      await updateBackupStepOrThrow("VERIFY_RUNNING", 40);
      await updateVerificationStepOrThrow("VERIFY_INTEGRITY", 10);

      const verifyWallStart = Date.now();
      const verifyConnectionString =
        config?.verifyConnections?.[String(connection.engine).toUpperCase()] || null;

      verificationResult = await fn.executeVerification(connection, backupResult, {
        jobId: job.id,
        verificationJobId: verificationJob.id,
        verifyConnectionString,
        pgRestoreJobs: config?.performance?.pgRestoreJobs,
        mongoParallelCollections: config?.performance?.mongoParallelCollections,
        mongoInsertionWorkers: config?.performance?.mongoInsertionWorkers,
      });
      verifyMs =
        typeof verificationResult?.durationMs === "number"
          ? verificationResult.durationMs
          : Date.now() - verifyWallStart;

      if (leaseLost) {
        throw new Error("Worker lost Job ownership during verification");
      }

      await fn.saveJobMetrics(dbPool, job.id, config.id, executionToken, {
        sourceSizeBytes,
        dumpMs,
        checksumMs,
        verifyMs,
      });

      await updateVerificationStepOrThrow("VERIFY_COMPLETED", 80);
      verificationReport = createVerificationReport({
        job,
        jobId: job.id,
        verificationJob,
        connection,
        verificationResult,
      });

      const savedReport = await fn.saveVerificationReport(dbPool, {
        verificationJobId: verificationJob.id,
        backupJobId: job.id,
        engine: verificationResult.engine,
        checks: verificationResult.checks,
      });
      verificationReportSaved = true;

      // --------------------------------------------------
      // 5. ENFORCE STRICT VERIFY GATE (NEVER upload backup package unless PASSED)
      // --------------------------------------------------
      if (!isBackupUploadAllowed(verificationResult, savedReport)) {
        const isVerifyError = verificationResult?.overallStatus === "VERIFY_ERROR";
        const outcomeStatus = isVerifyError ? "VERIFY_ERROR" : "FAILED";
        const outcomeReason = isVerifyError
          ? "Verification infrastructure error (VERIFY_ERROR); backup package was not uploaded"
          : "Backup verification failed; backup package was not uploaded";

        keepLocalFileOnFailure = isVerifyError;

        const marked = await fn.failVerificationJob(
          dbPool,
          verificationJob.id,
          config.id,
          executionToken,
          outcomeReason,
          outcomeStatus,
        );
        if (!marked) {
          leaseLost = true;
          throw new Error(
            `Cannot mark Verification Job as ${outcomeStatus}: ownership lost`,
          );
        }
        verificationFailed = true;

        // Per user decision #3: always upload verification-report.json so failure step is visible.
        try {
          await uploadReportWithoutBackup(
            verificationReport,
            verificationResult.checks,
            verificationResult.engine,
            outcomeReason,
          );
        } catch (reportUploadError) {
          console.error(
            "[Pipeline] Failed to upload failure verification report:",
            reportUploadError.message,
          );
        }

        if (isVerifyError) {
          // Per user decision #4: push VERIFY_ERROR directly to RabbitMQ Retry Queue
          // (keeping local file on disk per Task 7 Bước 2).
          if (currentRetryCount < maxRetries) {
            await fn.requeueJobForRetry(
              dbPool,
              job.id,
              config.id,
              executionToken,
              outcomeReason,
              {
                verificationStatus: "VERIFY_ERROR",
                currentStep: "VERIFY_RETRY_QUEUED",
                sourceSizeBytes,
                dumpMs,
                checksumMs,
                verifyMs,
                localFileRetained: true,
                retryStage: "VERIFY",
              },
            );
            return {
              acknowledged: true,
              claimed: true,
              success: false,
              retryRequested: true,
              retryStage: "VERIFY",
              overallStatus: "VERIFY_ERROR",
              error: outcomeReason,
            };
          }

          await fn.failJob(dbPool, job.id, config.id, executionToken, outcomeReason, {
            verificationStatus: "VERIFY_ERROR",
            currentStep: "VERIFY_ERROR",
            sourceSizeBytes,
            dumpMs,
            checksumMs,
            verifyMs,
            totalDurationMs: Math.max(0, Date.now() - pipelineStartedAtMs),
            localFileRetained: true,
            retryStage: "VERIFY",
          });
          await notifyVerificationOutcome({
            passed: false,
            overallStatus: "VERIFY_ERROR",
            message: outcomeReason,
            errorMsg: outcomeReason,
          });
          return {
            acknowledged: true,
            claimed: true,
            success: false,
            overallStatus: "VERIFY_ERROR",
            error: outcomeReason,
          };
        }

        // Definitive FAILED (data corruption / size or checksum mismatch / table count mismatch).
        // Do NOT retry, do NOT upload backup package, remove local backup artifact.
        await safeRemoveLocalBackup("verification FAILED");
        await fn.failJob(dbPool, job.id, config.id, executionToken, outcomeReason, {
          verificationStatus: "FAILED",
          currentStep: "VERIFY_FAILED",
          sourceSizeBytes,
          dumpMs,
          checksumMs,
          verifyMs,
          totalDurationMs: Math.max(0, Date.now() - pipelineStartedAtMs),
          localFileRetained: false,
          retryStage: null,
        });
        await notifyVerificationOutcome({
          passed: false,
          overallStatus: "FAILED",
          message: "Verification checks failed",
          errorMsg: "Verification checks failed",
        });
        return {
          acknowledged: true,
          claimed: true,
          success: false,
          overallStatus: "FAILED",
          error: outcomeReason,
        };
      }

      // --------------------------------------------------
      // 6. COMPLETE VERIFICATION JOB
      // --------------------------------------------------
      const verificationDone = await fn.completeVerificationJob(
        dbPool,
        verificationJob.id,
        config.id,
        executionToken,
      );
      if (!verificationDone) {
        leaseLost = true;
        throw new Error("Cannot complete Verification Job: ownership lost");
      }
      verificationCompleted = true;
    }

    if (leaseLost) {
      throw new Error("Worker lost Job ownership before MinIO upload");
    }

    // --------------------------------------------------
    // 7. UPLOAD VERIFIED BACKUP PACKAGE TO MINIO (with in-process retry)
    // --------------------------------------------------
    currentStage = "UPLOAD";
    keepLocalFileOnFailure = true; // Never delete local file if upload fails!
    storageOperationStarted = true;

    const storageStarted = await fn.updateStorageStatus(
      dbPool,
      job.id,
      config.id,
      executionToken,
      { status: "UPLOADING" },
    );
    if (!storageStarted) {
      leaseLost = true;
      throw new Error("Cannot start MinIO upload: ownership lost");
    }

    await updateBackupStepOrThrow("UPLOADING_BACKUP", 85);

    const maxUploadAttempts = Math.max(1, uploadRetryCount);
    let storageResult = null;
    let lastUploadError = null;
    const uploadStartedWall = Date.now();

    for (let attempt = 1; attempt <= maxUploadAttempts; attempt++) {
      try {
        storageResult = await fn.uploadBackupPackageToMinIO({
          backupResult,
          backupStartedAt,
          connection,
          job,
          verificationReport,
          partSizeBytes: config?.performance?.minioPartSizeBytes,
          queueSize: config?.performance?.minioQueueSize,
        });
        lastUploadError = null;
        break;
      } catch (uploadErr) {
        lastUploadError = uploadErr;
        console.error(
          `[Pipeline] MinIO upload attempt ${attempt}/${maxUploadAttempts} failed:`,
          uploadErr.message,
        );
        if (attempt < maxUploadAttempts && !leaseLost) {
          await fn.sleep(uploadRetryDelayMs);
        }
      }
    }

    uploadMs =
      typeof storageResult?.uploadMs === "number"
        ? storageResult.uploadMs
        : Date.now() - uploadStartedWall;

    if (lastUploadError || !storageResult) {
      const uploadErrMsg =
        lastUploadError?.message || "MinIO upload failed after in-process retries";

      await fn.updateStorageStatus(dbPool, job.id, config.id, executionToken, {
        status: "FAILED",
        error: uploadErrMsg,
      });

      // Keep local file on disk and push to RabbitMQ Retry Queue with retry_stage = 'UPLOAD'
      // so the retry only re-runs upload instead of re-dumping the DB.
      if (currentRetryCount < maxRetries) {
        await fn.requeueJobForRetry(
          dbPool,
          job.id,
          config.id,
          executionToken,
          uploadErrMsg,
          {
            verificationStatus: "PASSED",
            currentStep: "UPLOAD_RETRY_QUEUED",
            sourceSizeBytes,
            dumpMs,
            checksumMs,
            verifyMs,
            uploadMs,
            localFileRetained: true,
            retryStage: "UPLOAD",
          },
        );
        return {
          acknowledged: true,
          claimed: true,
          success: false,
          retryRequested: true,
          retryStage: "UPLOAD",
          overallStatus: "PASSED",
          error: uploadErrMsg,
        };
      }

      await fn.failJob(dbPool, job.id, config.id, executionToken, uploadErrMsg, {
        verificationStatus: "PASSED",
        currentStep: "UPLOAD_FAILED",
        sourceSizeBytes,
        dumpMs,
        checksumMs,
        verifyMs,
        uploadMs,
        totalDurationMs: Math.max(0, Date.now() - pipelineStartedAtMs),
        localFileRetained: true,
        retryStage: "UPLOAD",
      });
      return {
        acknowledged: true,
        claimed: true,
        success: false,
        overallStatus: "PASSED",
        error: uploadErrMsg,
      };
    }

    verificationReportUploaded = true;
    if (leaseLost) {
      throw new Error("Worker lost Job ownership after MinIO upload");
    }

    await updateBackupStepOrThrow("MINIO_UPLOAD_COMPLETED", 90);

    if (verificationJob) {
      const reportMetadataSaved = await fn.saveVerificationReport(dbPool, {
        verificationJobId: verificationJob.id,
        backupJobId: job.id,
        engine: verificationResult.engine,
        checks: verificationResult.checks,
        reportStorage: {
          bucket: storageResult.bucket,
          object_key: storageResult.reportObjectKey,
          uploaded_at: storageResult.uploadedAt,
        },
      });
      if (!reportMetadataSaved.passed) {
        throw new Error("Cannot update Verification Report storage metadata");
      }
    }

    // --------------------------------------------------
    // 8. UPDATE MINIO STORAGE STATUS
    // --------------------------------------------------
    const verifiedSizeBytes =
      storageResult.verifiedObjectSizeBytes ?? backupResult?.fileSizeBytes ?? null;
    const storageCompleted = await fn.updateStorageStatus(
      dbPool,
      job.id,
      config.id,
      executionToken,
      {
        status: "SUCCESS",
        storageTargetId: storageResult.storageTargetId,
        bucket: storageResult.bucket,
        objectKey: storageResult.objectKey,
        sizeBytes: verifiedSizeBytes,
      },
    );
    if (!storageCompleted) {
      leaseLost = true;
      throw new Error("Cannot update MinIO storage status: ownership lost");
    }

    // --------------------------------------------------
    // 9. COMPLETE BACKUP JOB & REMOVE LOCAL FILE ONLY AFTER VERIFIED UPLOAD
    // --------------------------------------------------
    const totalDurationMs = Math.max(0, Date.now() - pipelineStartedAtMs);
    const completed = await fn.completeJob(
      dbPool,
      job.id,
      config.id,
      executionToken,
      backupResult,
      {
        sourceSizeBytes,
        dumpMs,
        checksumMs,
        verifyMs,
        uploadMs,
        totalDurationMs,
        checksumInDump: backupResult?.checksumInDump ?? false,
        compressionConfig: backupResult?.compressionConfig ?? null,
        parallelismConfig: backupResult?.parallelismConfig ?? null,
        configSignature,
        localFileRetained: false,
      },
    );
    if (!completed) {
      leaseLost = true;
      throw new Error("Cannot complete Backup Job: ownership lost");
    }

    // Only delete the local backup file AFTER MinIO object size was verified and job completed.
    if (
      verifiedSizeBytes != null &&
      Number(verifiedSizeBytes) === Number(backupResult?.fileSizeBytes)
    ) {
      await safeRemoveLocalBackup("MinIO upload verified");
    }

    await notifyVerificationOutcome({
      passed: true,
      overallStatus: "PASSED",
      message: "Backup verification PASSED",
      storage: storageResult,
    });

    return {
      acknowledged: true,
      claimed: true,
      success: true,
      backup: backupResult,
      verification: verificationResult,
      storage: storageResult,
      metrics: {
        sourceSizeBytes,
        dumpMs,
        checksumMs,
        verifyMs,
        uploadMs,
        totalDurationMs,
      },
      verificationReport: {
        bucket: storageResult.bucket,
        objectKey: storageResult.reportObjectKey,
        objectPrefix: storageResult.objectPrefix,
        uploadedAt: storageResult.uploadedAt,
      },
    };
  } catch (error) {
    console.error("[Pipeline] Backup Job failed:", error);

    if (leaseLost) {
      throw error;
    }

    const unexpectedVerifyError =
      currentStage === "VERIFY" &&
      classifyVerificationError(error) === "VERIFY_ERROR";
    if (unexpectedVerifyError) {
      keepLocalFileOnFailure = true;
    }

    if (verificationJob && !verificationReportSaved) {
      const checkStatus = unexpectedVerifyError ? "VERIFY_ERROR" : "FAILED";
      const fallbackChecks = verificationResult?.checks
        ? [...verificationResult.checks]
        : [];
      if (!fallbackChecks.some((check) => check.status === "FAILED" || check.status === "VERIFY_ERROR")) {
        fallbackChecks.push({
          name: "verification_execution",
          status: checkStatus,
          evidence: {
            error: error.message,
            reason: "Verification execution did not complete normally",
          },
          error: {
            code: error.code || "VERIFICATION_EXECUTION_FAILED",
            message: error.message,
            details:
              error.details == null ||
              typeof error.details === "string" ||
              typeof error.details === "object"
                ? (error.details ?? null)
                : String(error.details),
          },
        });
      }
      const fallbackResult = {
        engine: connection?.engine || backupResult?.engine || "UNKNOWN",
        overallStatus: checkStatus,
        checks: fallbackChecks,
      };
      verificationReport = createVerificationReport({
        job,
        jobId: job.id,
        verificationJob,
        connection: connection || { databaseName: "unknown" },
        verificationResult: fallbackResult,
      });

      try {
        await fn.saveVerificationReport(dbPool, {
          verificationJobId: verificationJob.id,
          backupJobId: job.id,
          engine: fallbackResult.engine,
          checks: fallbackChecks,
        });
        verificationReportSaved = true;
      } catch (reportError) {
        console.error(
          "[Pipeline] Cannot save fallback Verification Report:",
          reportError,
        );
      }
    }

    if (
      verificationJob &&
      verificationReport &&
      !verificationReportUploaded &&
      connection &&
      backupStartedAt
    ) {
      try {
        await uploadReportWithoutBackup(
          verificationReport,
          verificationReport.checks,
          verificationResult?.engine || connection.engine || backupResult?.engine || "UNKNOWN",
          "Backup package was not uploaded",
        );
      } catch (uploadError) {
        console.error(
          "[Pipeline] Cannot upload Verification Report to MinIO:",
          uploadError,
        );
      }
    }

    if (verificationJob && !verificationCompleted && !verificationFailed) {
      await fn.failVerificationJob(
        dbPool,
        verificationJob.id,
        config.id,
        executionToken,
        error.message,
        unexpectedVerifyError ? "VERIFY_ERROR" : "FAILED",
      ).catch((failure) => {
        console.error("[Pipeline] Cannot update Verification Job:", failure);
        return false;
      });
    }

    if (storageOperationStarted) {
      await fn.updateStorageStatus(dbPool, job.id, config.id, executionToken, {
        status: "FAILED",
        error: error.message,
      }).catch((failure) => {
        console.error(
          "[Pipeline] Cannot update MinIO storage status:",
          failure,
        );
      });
    }

    if (unexpectedVerifyError && currentRetryCount < maxRetries) {
      await fn.requeueJobForRetry(
        dbPool,
        job.id,
        config.id,
        executionToken,
        error.message,
        {
          verificationStatus: "VERIFY_ERROR",
          currentStep: "VERIFY_RETRY_QUEUED",
          sourceSizeBytes,
          dumpMs,
          checksumMs,
          verifyMs,
          localFileRetained: true,
          retryStage: "VERIFY",
        },
      );
      return {
        acknowledged: true,
        claimed: true,
        success: false,
        retryRequested: true,
        retryStage: "VERIFY",
        overallStatus: "VERIFY_ERROR",
        error: error.message,
      };
    }

    if (!keepLocalFileOnFailure) {
      await safeRemoveLocalBackup("job failed");
    }

    await fn.failJob(dbPool, job.id, config.id, executionToken, error.message, {
      verificationStatus: unexpectedVerifyError ? "VERIFY_ERROR" : null,
      currentStep: unexpectedVerifyError ? "VERIFY_ERROR" : "FAILED",
      sourceSizeBytes,
      dumpMs,
      checksumMs,
      verifyMs,
      uploadMs,
      totalDurationMs: Math.max(0, Date.now() - pipelineStartedAtMs),
      localFileRetained: keepLocalFileOnFailure,
      retryStage: unexpectedVerifyError ? "VERIFY" : null,
    });

    if (verificationJob && !notificationSent) {
      await notifyVerificationOutcome({
        passed: false,
        overallStatus: unexpectedVerifyError ? "VERIFY_ERROR" : "FAILED",
        message: error.message,
        errorMsg: error.message,
      });
    }

    return {
      acknowledged: true,
      claimed: true,
      success: false,
      overallStatus: unexpectedVerifyError ? "VERIFY_ERROR" : "FAILED",
      error: error.message,
    };
  } finally {
    clearInterval(heartbeat);
  }
}
