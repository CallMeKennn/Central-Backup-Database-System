import fs from "node:fs";
import crypto from "node:crypto";

import { verifyPostgresRestore } from "./verification-postgresql.executor.dispatcher.js";
import { verifyMongoRestore } from "./verification-mongodb.executor.dispatcher.js";
import { verifyMySQLRestore } from "./verification-mysql.executor.dispatcher.js";
import { classifyVerificationError } from "../utils/verify-error-classifier.js";

const RESTORE_EXECUTORS = {
  POSTGRESQL: verifyPostgresRestore,
  MONGODB: verifyMongoRestore,
  MYSQL: verifyMySQLRestore,
};

const REQUIRED_CHECKS = [
  "file_exists",
  "file_size",
  "checksum_valid",
  "restore_test",
  "table_count_check",
];

async function calculateSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);

    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function errorRecord(error, fallbackCode) {
  const details = error?.details ?? null;

  return {
    code: String(error?.code || fallbackCode),
    message: String(error?.message || "Verification check failed"),
    details:
      details !== null
        ? typeof details === "string" || typeof details === "object"
          ? details
          : String(details)
        : error?.stderr
        ? {
            exit_code: error.exitCode ?? null,
            stderr: error.stderr,
          }
        : null,
  };
}

function addPassed(checks, name, evidence) {
  checks.push({ name, status: "PASSED", evidence, error: null });
}

function addFailed(checks, name, evidence, error) {
  checks.push({
    name,
    status: "FAILED",
    evidence: evidence && typeof evidence === "object" ? evidence : {},
    error,
  });
}

function addNotRun(checks, name, previousCheck) {
  checks.push({
    name,
    status: "NOT_RUN",
    evidence: null,
    error: {
      code: "PREVIOUS_CHECK_FAILED",
      message: `Skipped because ${previousCheck} failed`,
      details: null,
    },
  });
}

function addNotConfigured(checks, name, reason) {
  checks.push({
    name,
    status: "NOT_RUN",
    evidence: null,
    error: {
      code: "CHECK_NOT_CONFIGURED",
      message: reason,
      details: null,
    },
  });
}

function resultFor(engine, checks, startedAtMs, overallOverride = null) {
  const passedRequiredChecks = REQUIRED_CHECKS.every((name) =>
    checks.some((check) => check.name === name && check.status === "PASSED"),
  );
  const hasVerifyError = checks.some((check) => check.status === "VERIFY_ERROR");
  const hasFailedCheck = checks.some((check) => check.status === "FAILED");

  let overallStatus = "FAILED";
  if (overallOverride) {
    overallStatus = overallOverride;
  } else if (passedRequiredChecks && !hasFailedCheck && !hasVerifyError) {
    overallStatus = "PASSED";
  } else if (hasVerifyError && !hasFailedCheck) {
    overallStatus = "VERIFY_ERROR";
  }

  return {
    engine,
    overallStatus,
    checks,
    durationMs: Math.max(0, Date.now() - startedAtMs),
  };
}

function addVerifyError(checks, name, evidence, error) {
  checks.push({
    name,
    status: "VERIFY_ERROR",
    evidence: evidence && typeof evidence === "object" ? evidence : {},
    error,
  });
}

function temporaryDatabaseName(engine, jobId) {
  const safeId = String(jobId || "").replace(/[^a-zA-Z0-9]/g, "");

  if (!safeId) {
    return null;
  }

  const name = `srm_verify_${safeId.slice(-20)}`;
  return engine === "MYSQL" ? name.toLowerCase() : name;
}

export async function executeVerification(
  connection,
  backupResult,
  options = {},
) {
  const startedAtMs = Date.now();
  const checks = [];
  const engine = String(connection?.engine || backupResult?.engine || "")
    .trim()
    .toUpperCase();
  const filePath = backupResult?.filePath || null;
  const expectedSize = Number(backupResult?.fileSizeBytes);
  const expectedChecksum = String(backupResult?.checksum || "")
    .trim()
    .toLowerCase();
  const fileCheckedAt = new Date().toISOString();
  const exists = Boolean(filePath && fs.existsSync(filePath));

  if (exists) {
    addPassed(checks, "file_exists", {
      file_path: filePath,
      exists: true,
      checked_at: fileCheckedAt,
    });
  } else {
    addFailed(
      checks,
      "file_exists",
      {
        file_path: filePath,
        exists: false,
        checked_at: fileCheckedAt,
      },
      {
        code: "BACKUP_FILE_NOT_FOUND",
        message: "Backup artifact does not exist",
        details: { file_path: filePath },
      },
    );
    addNotRun(checks, "file_size", "file_exists");
    addNotRun(checks, "checksum_valid", "file_exists");
    addNotRun(checks, "restore_test", "file_exists");
    addNotRun(checks, "table_count_check", "file_exists");
    addNotRun(checks, "record_count_check", "file_exists");
    addNotRun(checks, "random_record_check", "file_exists");
    return resultFor(engine, checks, startedAtMs);
  }

  let fileStat;
  try {
    fileStat = fs.statSync(filePath);
  } catch (error) {
    const classification = classifyVerificationError(error);
    const recorder = classification === "VERIFY_ERROR" ? addVerifyError : addFailed;
    recorder(
      checks,
      "file_size",
      {
        file_path: filePath,
        expected_bytes: Number.isSafeInteger(expectedSize) ? expectedSize : null,
        actual_bytes: null,
        is_file: false,
        matched: false,
      },
      errorRecord(error, "FILE_STAT_FAILED"),
    );
  }

  if (fileStat) {
    const sizeValid =
      fileStat.isFile() &&
      Number.isSafeInteger(expectedSize) &&
      expectedSize > 0 &&
      fileStat.size === expectedSize;
    const sizeEvidence = {
      file_path: filePath,
      expected_bytes: Number.isSafeInteger(expectedSize) ? expectedSize : null,
      actual_bytes: fileStat.size,
      is_file: fileStat.isFile(),
      matched: sizeValid,
    };

    if (sizeValid) {
      addPassed(checks, "file_size", sizeEvidence);
    } else {
      addFailed(checks, "file_size", sizeEvidence, {
        code: "FILE_SIZE_MISMATCH",
        message: "Backup artifact size does not match expected size",
        details: sizeEvidence,
      });
    }
  }

  const failedSizeCheck = checks.find(
    (check) =>
      check.name === "file_size" &&
      (check.status === "FAILED" || check.status === "VERIFY_ERROR"),
  );
  if (failedSizeCheck) {
    addNotRun(checks, "checksum_valid", "file_size");
    addNotRun(checks, "restore_test", "file_size");
    addNotRun(checks, "table_count_check", "file_size");
    addNotRun(checks, "record_count_check", "file_size");
    addNotRun(checks, "random_record_check", "file_size");
    return resultFor(engine, checks, startedAtMs);
  }

  let actualChecksum = null;
  let checksumVerifyMs = 0;
  try {
    const checksumStartedAt = Date.now();
    actualChecksum = await calculateSha256(filePath);
    checksumVerifyMs = Date.now() - checksumStartedAt;
  } catch (error) {
    const classification = classifyVerificationError(error);
    const recorder = classification === "VERIFY_ERROR" ? addVerifyError : addFailed;
    recorder(
      checks,
      "checksum_valid",
      {
        algorithm: "SHA256",
        expected: expectedChecksum || null,
        actual: null,
        matched: false,
      },
      errorRecord(error, "CHECKSUM_CALCULATION_FAILED"),
    );
  }

  if (actualChecksum !== null) {
    const checksumValid =
      /^[a-f0-9]{64}$/.test(expectedChecksum) &&
      actualChecksum === expectedChecksum;
    const checksumEvidence = {
      algorithm: "SHA256",
      expected: expectedChecksum || null,
      actual: actualChecksum,
      matched: checksumValid,
      duration_ms: checksumVerifyMs,
    };

    if (checksumValid) {
      addPassed(checks, "checksum_valid", checksumEvidence);
    } else {
      addFailed(checks, "checksum_valid", checksumEvidence, {
        code: "CHECKSUM_MISMATCH",
        message: "Backup artifact checksum does not match expected checksum",
        details: checksumEvidence,
      });
    }
  }

  const failedChecksumCheck = checks.find(
    (check) =>
      check.name === "checksum_valid" &&
      (check.status === "FAILED" || check.status === "VERIFY_ERROR"),
  );
  if (failedChecksumCheck) {
    addNotRun(checks, "restore_test", "checksum_valid");
    addNotRun(checks, "table_count_check", "checksum_valid");
    addNotRun(checks, "record_count_check", "checksum_valid");
    addNotRun(checks, "random_record_check", "checksum_valid");
    return resultFor(engine, checks, startedAtMs);
  }

  const restoreExecutors = options.restoreExecutors || RESTORE_EXECUTORS;
  const restoreExecutor = restoreExecutors[engine];
  const restoreStartedAt = new Date().toISOString();
  let restoreEvidence = {
    target_database: temporaryDatabaseName(engine, options.jobId),
    restore_started_at: restoreStartedAt,
    restore_completed_at: null,
    exit_code: null,
    stderr: "",
    restore_completed: false,
    restore_status: "FAILED",
  };

  if (!restoreExecutor) {
    restoreEvidence = {
      ...restoreEvidence,
      restore_completed_at: new Date().toISOString(),
    };
    const error = {
      code: "UNSUPPORTED_DATABASE_ENGINE",
      message: `Unsupported database engine: ${engine}`,
      details: { engine },
    };
    addFailed(checks, "restore_test", restoreEvidence, error);
    addNotRun(checks, "table_count_check", "restore_test");
    addNotRun(checks, "record_count_check", "restore_test");
    addNotRun(checks, "random_record_check", "restore_test");
    return resultFor(engine, checks, startedAtMs);
  }

  try {
    const result = await restoreExecutor(
      connection,
      backupResult,
      options.jobId,
      options,
    );
    restoreEvidence = {
      ...result,
      target_database:
        result.target_database || result.restore_database || null,
      restore_started_at: restoreStartedAt,
      restore_completed_at: new Date().toISOString(),
      exit_code: result.exit_code ?? 0,
      stderr: result.stderr ?? "",
      restore_completed: result.restore_completed === true,
      restore_status: result.restore_completed === true ? "PASSED" : "FAILED",
    };

    if (restoreEvidence.restore_completed) {
      addPassed(checks, "restore_test", restoreEvidence);
    } else {
      addFailed(checks, "restore_test", restoreEvidence, {
        code: "RESTORE_INCOMPLETE",
        message: "Restore executor did not confirm a completed restore",
        details: restoreEvidence,
      });
    }
  } catch (error) {
    const classification = classifyVerificationError(error);
    restoreEvidence = {
      ...restoreEvidence,
      target_database:
        error?.targetDatabase || restoreEvidence.target_database,
      restore_completed_at: new Date().toISOString(),
      exit_code: error?.exitCode ?? null,
      stderr: error?.stderr || "",
      restore_completed: false,
      restore_status: classification,
    };
    const recorder = classification === "VERIFY_ERROR" ? addVerifyError : addFailed;
    recorder(
      checks,
      "restore_test",
      restoreEvidence,
      errorRecord(error, classification === "VERIFY_ERROR" ? "VERIFY_INFRA_ERROR" : "RESTORE_FAILED"),
    );
  }

  const restoreCheck = checks.find((check) => check.name === "restore_test");
  if (restoreCheck.status !== "PASSED") {
    addNotRun(checks, "table_count_check", "restore_test");
    addNotRun(checks, "record_count_check", "restore_test");
    addNotRun(checks, "random_record_check", "restore_test");
    return resultFor(engine, checks, startedAtMs);
  }

  const expectedCount = Number(restoreEvidence.expected_table_count);
  const actualCount = Number(
    restoreEvidence.table_count ?? restoreEvidence.collection_count,
  );
  const countEvidence = {
    expected_count: Number.isFinite(expectedCount) ? expectedCount : null,
    actual_count: Number.isFinite(actualCount) ? actualCount : null,
    matched:
      Number.isFinite(expectedCount) &&
      Number.isFinite(actualCount) &&
      expectedCount === actualCount,
    tables: restoreEvidence.tables || null,
    collections: restoreEvidence.collections || null,
  };

  if (countEvidence.matched) {
    addPassed(checks, "table_count_check", countEvidence);
    addNotConfigured(
      checks,
      "record_count_check",
      "Exact record-count comparison is not configured for this engine",
    );
    addNotConfigured(
      checks,
      "random_record_check",
      "Random-record comparison is not configured for this engine",
    );
  } else {
    addFailed(checks, "table_count_check", countEvidence, {
      code: "TABLE_COUNT_CHECK_FAILED",
      message: "Source and restored table or collection counts do not match",
      details: countEvidence,
    });
    addNotRun(checks, "record_count_check", "table_count_check");
    addNotRun(checks, "random_record_check", "table_count_check");
  }

  const finalResult = resultFor(engine, checks, startedAtMs);
  return {
    ...finalResult,
    checksumVerifyMs,
  };
}
