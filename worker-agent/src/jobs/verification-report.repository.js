
import { randomUUID } from "node:crypto";

export async function saveVerificationReport(
  dbPool,
  {
    verificationJobId,
    backupJobId,
    checks,
    engine,
    reportStorage = null,
  },
) {
  if (!Array.isArray(checks) || checks.length === 0) {
    throw new Error("Verification report must contain at least one check");
  }

  for (const check of checks) {
    if (!check.name || !check.status || check.evidence === undefined) {
      throw new Error(
        "Every verification check must contain name, status and evidence",
      );
    }
  }

  const requiredChecks = [
    "file_exists",
    "file_size",
    "checksum_valid",
    "restore_test",
    "table_count_check",
  ];
  const hasVerifyErrorCheck = checks.some(
    (check) => check.status === "VERIFY_ERROR",
  );
  const hasFailedCheck = checks.some((check) => check.status === "FAILED");
  const allRequiredChecksPassed = requiredChecks.every(
    (name) =>
      checks.find((check) => check.name === name)?.status === "PASSED",
  );
  const overallStatus =
    !hasFailedCheck && !hasVerifyErrorCheck && allRequiredChecksPassed
      ? "PASSED"
      : hasVerifyErrorCheck && !hasFailedCheck
        ? "VERIFY_ERROR"
        : "FAILED";

  const checkStatus = (name) =>
    checks.find((check) => check.name === name)?.status === "PASSED";
  const optionalCheckStatus = (name) => {
    const status = checks.find((check) => check.name === name)?.status;

    if (status === undefined || status === "NOT_RUN") {
      return null;
    }

    return status === "PASSED";
  };

  const details = {
    schema_version: 1,
    engine,
    overall_status: overallStatus,
    checks,
    report_storage: reportStorage,
  };

  const result = await dbPool.query(
    `
    INSERT INTO verification_reports (
      id,
      backup_job_id,
      verification_job_id,
      file_exists,
      file_size_valid,
      checksum_valid,
      restore_test,
      table_count_check,
      record_count_check,
      random_record_check,
      status,
      details,
      created_at,
      updated_at
    )
    VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, NOW(), NOW()
    )
    ON CONFLICT (backup_job_id)
    DO UPDATE SET
      verification_job_id = EXCLUDED.verification_job_id,
      file_exists = EXCLUDED.file_exists,
      file_size_valid = EXCLUDED.file_size_valid,
      checksum_valid = EXCLUDED.checksum_valid,
      restore_test = EXCLUDED.restore_test,
      table_count_check = EXCLUDED.table_count_check,
      record_count_check = EXCLUDED.record_count_check,
      random_record_check = EXCLUDED.random_record_check,
      status = EXCLUDED.status,
      details = EXCLUDED.details,
      updated_at = NOW()
    RETURNING *
    `,
    [
      randomUUID(),
      backupJobId,
      verificationJobId,
      checkStatus("file_exists"),
      checkStatus("file_size"),
      checkStatus("checksum_valid") || checkStatus("checksum"),
      checkStatus("restore_test"),
      optionalCheckStatus("table_count_check"),
      optionalCheckStatus("record_count_check"),
      optionalCheckStatus("random_record_check"),
      overallStatus,
      JSON.stringify(details),
    ],
  );

  return {
    report: result.rows[0],
    passed: overallStatus === "PASSED",
  };
}
