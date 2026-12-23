/**
 * Classify a verification error as either:
 * - "VERIFY_ERROR": infrastructure/environment failure (lost connection, disk full, timeout, tool missing)
 * - "FAILED": backup data/integrity failure (mismatch, corrupt archive, restore data error, table count mismatch)
 */

const INFRA_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENOSPC",
  "EDQUOT",
  "EMFILE",
  "ENFILE",
  "EAGAIN",
  "COMMAND_TIMEOUT",
  "COMMAND_NOT_FOUND",
  "COMMAND_START_FAILED",
  // PostgreSQL SQLSTATE codes for infra/resource/connection failures
  "08000",
  "08001",
  "08003",
  "08004",
  "08006",
  "08007",
  "53000",
  "53100",
  "53200",
  "53300",
  "57P01",
  "57P02",
  "57P03",
]);

const INFRA_MESSAGE_RE =
  /no space left on device|disk full|enospc|timed out|timeout|connection refused|connection reset|connection closed|server closed the connection|could not connect to server|can't connect to mysql|lost connection to mysql|too many connections|serverselectiontimeouterror|mongonetworkerror|network is unreachable|host is unreachable|broken pipe|enotfound|econnrefused|econnreset|etimedout|terminating connection due to administrator command|the database system is starting up|the database system is shutting down/i;

const DATA_CODES = new Set([
  "BACKUP_FILE_NOT_FOUND",
  "FILE_SIZE_MISMATCH",
  "CHECKSUM_MISMATCH",
  "TABLE_COUNT_CHECK_FAILED",
  "UNEXPECTED_USE_DATABASE",
  "UNSUPPORTED_DATABASE_ENGINE",
  "RESTORE_INCOMPLETE",
]);

export function classifyVerificationError(error) {
  if (!error) return "FAILED";

  const code = String(error?.code || "").toUpperCase();
  if (DATA_CODES.has(code)) {
    return "FAILED";
  }

  if (INFRA_CODES.has(code)) {
    return "VERIFY_ERROR";
  }

  const name = String(error?.name || "");
  if (
    name === "MongoServerSelectionError" ||
    name === "MongoNetworkError" ||
    name === "MongoNetworkTimeoutError"
  ) {
    return "VERIFY_ERROR";
  }

  const combined = `${error?.message || ""}\n${error?.stderr || ""}`;
  if (INFRA_MESSAGE_RE.test(combined)) {
    return "VERIFY_ERROR";
  }

  return "FAILED";
}
