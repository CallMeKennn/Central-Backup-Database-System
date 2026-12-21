import os from "node:os";
import path from "node:path";

import {
  claimJob,
  renewLease,
  completeJob,
  failJob,
  saveBackupArtifact,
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

import { workerConfig } from "../config/worker.config.js";
import { resolveConnection } from "../connections/connection.resolver.js";

import { executeBackup } from "../executors/backup-executor.dispatcher.js";
import { executeVerification } from "../executors/verification-executor.dispatcher.js";
import {
  uploadBackupPackageToMinIO,
  uploadVerificationReportToMinIO,
} from "../storage/minio-uploader.js";

import { publishBackupVerifiedEvent } from "../notification/notification.publisher.js";
import { syncWorkerConfig } from "../config/centralized-config.js";

const HEARTBEAT_INTERVAL_MS = 20_000;

function createVerificationReport({
  job,
  jobId,
  verificationJob,
  connection,
  verificationResult,
}) {
  const status =
    verificationResult.overallStatus === "PASSED" ? "PASSED" : "FAILED";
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

export async function handleBackupJob(payload, dbPool, rabbitChannel = null) {
  const job = payload?.job;

  if (!job?.id) {
    throw new Error("Invalid message: missing job.id");
  }

  const claim = await claimJob(dbPool, job.id, workerConfig.id);

  if (!claim.claimed) {
    return {
      acknowledged: true,
      claimed: false,
      reason: claim.reason,
    };
  }

  const executionToken = claim.executionToken;

  await syncWorkerConfig();

  let leaseLost = false;
  let heartbeatRunning = false;

  let verificationJob = null;
  let verificationCompleted = false;
  let verificationFailed = false;
  let verificationReportSaved = false;
  let verificationReportUploaded = false;
  let notificationSent = false;

  let storageOperationStarted = false;

  let connection = null;
  let backupResult = null;
  let verificationResult = null;
  let verificationReport = null;
  let backupStartedAt = null;

  const heartbeat = setInterval(async () => {
    if (heartbeatRunning || leaseLost) return;

    heartbeatRunning = true;

    try {
      const renewed = await renewLease(
        dbPool,
        job.id,
        workerConfig.id,
        executionToken,
      );

      if (!renewed) {
        leaseLost = true;
        return;
      }

      if (verificationJob && !verificationCompleted && !verificationFailed) {
        const verificationRenewed = await renewVerificationLease(
          dbPool,
          verificationJob.id,
          workerConfig.id,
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
    const updated = await updateBackupStep(
      dbPool,
      job.id,
      workerConfig.id,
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
    const updated = await updateVerificationStep(
      dbPool,
      verificationJob.id,
      workerConfig.id,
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

    const reportStorageStarted = await updateStorageStatus(
      dbPool,
      job.id,
      workerConfig.id,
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

    const reportUploadResult = await uploadVerificationReportToMinIO({
      connection,
      job,
      backupStartedAt,
      verificationReport: report,
    });

    verificationReportUploaded = true;

    await saveVerificationReport(dbPool, {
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

    const reportStorageFailed = await updateStorageStatus(
      dbPool,
      job.id,
      workerConfig.id,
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
    message,
    errorMsg = null,
    storage = null,
  }) {
    if (notificationSent) return;
    notificationSent = true;

    await publishBackupVerifiedEvent({
      channel: rabbitChannel,
      job,
      connection,
      backupResult,
      verificationResult,
      storageResult: storage,
      verifyResult: {
        passed,
        artifactKey:
          storage?.objectKey ||
          backupResult?.objectKey ||
          backupResult?.artifactKey ||
          null,
        sizeBytes: backupResult?.sizeBytes ?? backupResult?.size ?? null,
        durationMs: verificationResult?.durationMs ?? null,
        message,
        error: errorMsg,
      },
    });
  }

  try {
    // --------------------------------------------------
    // 1. RESOLVE CONNECTION
    // --------------------------------------------------

    await updateBackupStepOrThrow("RESOLVING_CONNECTION", 5);

    connection = await resolveConnection(dbPool, job.connection_id);

    if (leaseLost) {
      throw new Error("Worker lost Job ownership");
    }

    // --------------------------------------------------
    // 2. BACKUP
    // --------------------------------------------------

    await updateBackupStepOrThrow("BACKUP_RUNNING", 10);

    backupStartedAt = new Date().toISOString();
    const backupOutputDir =
      workerConfig?.backup?.outputDir ||
      process.env.BACKUP_OUTPUT_DIR ||
      path.join(os.tmpdir(), "system-srm-backups");

    backupResult = await executeBackup(connection, {
      jobId: job.id,
      outputDir: backupOutputDir,
      timeoutMs: 3600000,
    });

    if (leaseLost) {
      throw new Error("Worker lost Job ownership after backup");
    }

    const artifactSaved = await saveBackupArtifact(
      dbPool,
      job.id,
      workerConfig.id,
      executionToken,
      backupResult,
    );

    if (!artifactSaved) {
      leaseLost = true;
      throw new Error("Cannot save backup artifact: ownership lost");
    }

    // --------------------------------------------------
    // 3. CREATE VERIFICATION JOB
    // --------------------------------------------------

    verificationJob = await createVerificationJob(
      dbPool,
      job.id,
      workerConfig.id,
      executionToken,
    );

    await updateBackupStepOrThrow("VERIFY_RUNNING", 40);
    await updateVerificationStepOrThrow("VERIFY_INTEGRITY", 10);

    // --------------------------------------------------
    // 4. VERIFY ON THE SAME WORKER AGENT
    // --------------------------------------------------

    verificationResult = await executeVerification(connection, backupResult, {
      jobId: job.id,
      verificationJobId: verificationJob.id,
    });

    if (leaseLost) {
      throw new Error("Worker lost Job ownership during verification");
    }

    await updateVerificationStepOrThrow("VERIFY_COMPLETED", 80);
    verificationReport = createVerificationReport({
      job,
      jobId: job.id,
      verificationJob,
      connection,
      verificationResult,
    });

    // Persist verification evidence before deciding whether upload is allowed.
    const savedReport = await saveVerificationReport(dbPool, {
      verificationJobId: verificationJob.id,
      backupJobId: job.id,
      engine: verificationResult.engine,
      checks: verificationResult.checks,
    });

    verificationReportSaved = true;

    // --------------------------------------------------
    // 5. VERIFICATION FAILED -> UPLOAD THE FAILURE REPORT ONLY
    // --------------------------------------------------

    if (verificationResult.overallStatus !== "PASSED" || !savedReport.passed) {
      const failed = await failVerificationJob(
        dbPool,
        verificationJob.id,
        workerConfig.id,
        executionToken,
        "Verification checks failed",
      );

      console.log("[Verification] Execution result:", {
        engine: verificationResult?.engine,
        overallStatus: verificationResult?.overallStatus,
        checks: verificationResult?.checks,
      });

      console.log("[Verification] Saved report result:", savedReport);

      console.log("[Verification] Decision:", {
        executorPassed: verificationResult?.overallStatus === "PASSED",
        reportPassed: savedReport?.passed === true,
      });

      if (!failed) {
        leaseLost = true;
        throw new Error(
          "Cannot mark Verification Job as FAILED: ownership lost",
        );
      }

      verificationFailed = true;
      await uploadReportWithoutBackup(
        verificationReport,
        verificationResult.checks,
        verificationResult.engine,
        "Backup verification failed; backup package was not uploaded",
      );

      await notifyVerificationOutcome({
        passed: false,
        message: "Verification checks failed",
        errorMsg: "Verification checks failed",
      });

      throw new Error(
        "Verification FAILED. Backup package upload skipped; failure report uploaded to MinIO.",
      );
    }

    // --------------------------------------------------
    // 6. COMPLETE VERIFICATION JOB
    // --------------------------------------------------

    const verificationDone = await completeVerificationJob(
      dbPool,
      verificationJob.id,
      workerConfig.id,
      executionToken,
    );

    if (!verificationDone) {
      leaseLost = true;
      throw new Error("Cannot complete Verification Job: ownership lost");
    }

    verificationCompleted = true;

    if (leaseLost) {
      throw new Error("Worker lost Job ownership before MinIO upload");
    }

    // --------------------------------------------------
    // 7. UPLOAD VERIFIED BACKUP PACKAGE TO MINIO
    // --------------------------------------------------

    storageOperationStarted = true;

    const storageStarted = await updateStorageStatus(
      dbPool,
      job.id,
      workerConfig.id,
      executionToken,
      {
        status: "UPLOADING",
      },
    );

    if (!storageStarted) {
      leaseLost = true;
      throw new Error("Cannot start MinIO upload: ownership lost");
    }

    await updateBackupStepOrThrow("UPLOADING_BACKUP", 85);

    const storageResult = await uploadBackupPackageToMinIO({
      backupResult,
      backupStartedAt,
      connection,
      job,
      verificationReport,
    });
    verificationReportUploaded = true;

    if (leaseLost) {
      throw new Error("Worker lost Job ownership after MinIO upload");
    }

    await updateBackupStepOrThrow("MINIO_UPLOAD_COMPLETED", 90);

    const reportMetadataSaved = await saveVerificationReport(dbPool, {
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

    // --------------------------------------------------
    // 8. UPDATE MINIO STORAGE STATUS
    // --------------------------------------------------

    const storageCompleted = await updateStorageStatus(
      dbPool,
      job.id,
      workerConfig.id,
      executionToken,
      {
        status: "SUCCESS",
        storageTargetId: storageResult.storageTargetId,
        bucket: storageResult.bucket,
        objectKey: storageResult.objectKey,
        sizeBytes: backupResult?.sizeBytes ?? backupResult?.size ?? null,
      },
    );

    if (!storageCompleted) {
      leaseLost = true;
      throw new Error("Cannot update MinIO storage status: ownership lost");
    }

    // --------------------------------------------------
    // 10. COMPLETE BACKUP JOB
    // --------------------------------------------------

    const completed = await completeJob(
      dbPool,
      job.id,
      workerConfig.id,
      executionToken,
      backupResult,
    );

    if (!completed) {
      leaseLost = true;
      throw new Error("Cannot complete Backup Job: ownership lost");
    }

    await notifyVerificationOutcome({
      passed: true,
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
      verificationReport: {
        bucket: storageResult.bucket,
        objectKey: storageResult.reportObjectKey,
        objectPrefix: storageResult.objectPrefix,
        uploadedAt: storageResult.uploadedAt,
      },
    };
  } catch (error) {
    console.error("[Pipeline] Backup Job failed:", error);

    // Do not update database records using an expired or lost execution token.
    if (leaseLost) {
      throw error;
    }

    // If Verification started but the executor threw unexpectedly,
    // persist and upload a failure report with evidence.
    if (verificationJob && !verificationReportSaved) {
      const fallbackChecks = verificationResult?.checks
        ? [...verificationResult.checks]
        : [];
      if (!fallbackChecks.some((check) => check.status === "FAILED")) {
        fallbackChecks.push({
          name: "verification_execution",
          status: "FAILED",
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
        overallStatus: "FAILED",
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
        await saveVerificationReport(dbPool, {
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
          verificationReport.checks.some((check) => check.status === "FAILED")
            ? connection.engine || backupResult?.engine || "UNKNOWN"
            : verificationResult?.engine || connection.engine || "UNKNOWN",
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
      const verificationFailedUpdated = await failVerificationJob(
        dbPool,
        verificationJob.id,
        workerConfig.id,
        executionToken,
        error.message,
      ).catch((failure) => {
        console.error("[Pipeline] Cannot update Verification Job:", failure);

        return false;
      });

      if (!verificationFailedUpdated) {
        console.error(
          "[Pipeline] Verification Job failure update was not accepted",
        );
      }
    }

    if (storageOperationStarted) {
      await updateStorageStatus(
        dbPool,
        job.id,
        workerConfig.id,
        executionToken,
        {
          status: "FAILED",
          error: error.message,
        },
      ).catch((failure) => {
        console.error(
          "[Pipeline] Cannot update MinIO storage status:",
          failure,
        );
      });
    }

    const failed = await failJob(
      dbPool,
      job.id,
      workerConfig.id,
      executionToken,
      error.message,
    );

    if (!failed) {
      console.error(
        "[Pipeline] Cannot update Backup Job as FAILED: ownership lost",
      );
    }

    if (verificationJob && !notificationSent) {
      await notifyVerificationOutcome({
        passed: false,
        message: error.message,
        errorMsg: error.message,
      });
    }

    return {
      acknowledged: true,
      claimed: true,
      success: false,
      error: error.message,
    };
  } finally {
    clearInterval(heartbeat);
  }
}
