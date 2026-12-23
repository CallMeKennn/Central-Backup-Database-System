import { Transform } from "node:stream";

function quoteIdentifier(value) {
  return `\`${String(value).replace(/`/g, "``")}\``;
}

const CREATE_DB_RE = /^[ \t]*CREATE[ \t]+DATABASE\b/i;
const DROP_DB_RE = /^[ \t]*DROP[ \t]+DATABASE\b/i;
const USE_PREFIX_RE = /^[ \t]*USE[ \t]+/i;
const USE_FULL_RE = /^([ \t]*USE[ \t]+)(?:`((?:``|[^`])+)`|([a-zA-Z0-9_$.-]+))([ \t]*;.*)$/i;

/**
 * Byte-safe MySQL dump filter.
 *
 * Works purely on Buffer chunks split at newline (0x0A) so multi-byte UTF-8
 * characters (Vietnamese, 4-byte emojis, etc.) split across chunk boundaries
 * are NEVER corrupted. Only CREATE DATABASE, DROP DATABASE, and USE lines are
 * inspected/rewritten; every other line is emitted byte-for-byte unchanged.
 *
 * Throws immediately when encountering a USE statement targeting any database
 * other than `sourceDatabase`.
 */
export function createMySQLDumpFilterStream({
  sourceDatabase,
  tempDatabase,
  onStats = null,
}) {
  if (!sourceDatabase || !tempDatabase) {
    throw new Error("sourceDatabase and tempDatabase are required.");
  }

  const sourceIdentifier = String(sourceDatabase);
  const tempIdentifier = quoteIdentifier(tempDatabase);

  let remainder = Buffer.alloc(0);
  let createDatabaseCount = 0;
  let dropDatabaseCount = 0;
  let useDatabaseCount = 0;

  const stats = {
    create_database_statements_removed: 0,
    drop_database_statements_removed: 0,
    use_database_statements_rewritten: 0,
    target_database: tempDatabase,
  };

  function syncStats() {
    stats.create_database_statements_removed = createDatabaseCount;
    stats.drop_database_statements_removed = dropDatabaseCount;
    stats.use_database_statements_rewritten = useDatabaseCount;
    return stats;
  }

  /**
   * Process a single line buffer (without trailing LF).
   * Returns a Buffer to emit (including trailing LF if `hasNewline`), or null to drop.
   */
  function processLineBuffer(lineBuf, hasNewline) {
    // Fast-path: check leading non-whitespace ASCII byte before decoding anything.
    let i = 0;
    while (i < lineBuf.length && (lineBuf[i] === 0x20 || lineBuf[i] === 0x09)) {
      i++;
    }

    const firstByte = lineBuf[i];
    // 'C'/'c', 'D'/'d', 'U'/'u' are the only possible starts for CREATE/DROP/USE.
    const couldMatchKeyword =
      firstByte === 0x43 || firstByte === 0x63 ||
      firstByte === 0x44 || firstByte === 0x64 ||
      firstByte === 0x55 || firstByte === 0x75;

    if (!couldMatchKeyword) {
      return hasNewline
        ? Buffer.concat([lineBuf, Buffer.from([0x0a])])
        : lineBuf;
    }

    // Only decode the keyword candidate line as UTF-8.
    // Strip trailing \r for matching while keeping original bytes untouched on pass-through.
    const hasCR = lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d;
    const matchBuf = hasCR ? lineBuf.subarray(0, lineBuf.length - 1) : lineBuf;
    // Limit keyword check to short lines? CREATE/DROP/USE lines are normally short,
    // but guard by checking ASCII prefix via latin1 first so binary/huge INSERT lines
    // are never decoded as UTF-8.
    const prefix = matchBuf.subarray(0, Math.min(matchBuf.length, 32)).toString("latin1");
    if (!CREATE_DB_RE.test(prefix) && !DROP_DB_RE.test(prefix) && !USE_PREFIX_RE.test(prefix)) {
      return hasNewline
        ? Buffer.concat([lineBuf, Buffer.from([0x0a])])
        : lineBuf;
    }

    const lineText = matchBuf.toString("utf8");

    if (CREATE_DB_RE.test(lineText)) {
      createDatabaseCount++;
      return null;
    }

    if (DROP_DB_RE.test(lineText)) {
      dropDatabaseCount++;
      return null;
    }

    const useMatch = lineText.match(USE_FULL_RE);
    if (useMatch) {
      const databaseInDump =
        useMatch[2] !== undefined
          ? useMatch[2].replace(/``/g, "`")
          : useMatch[3];

      if (databaseInDump !== sourceIdentifier) {
        const error = new Error(
          `Unexpected USE database in MySQL dump: ${databaseInDump}. Expected: ${sourceIdentifier}.`,
        );
        error.code = "UNEXPECTED_USE_DATABASE";
        throw error;
      }

      useDatabaseCount++;
      const rewritten = `${useMatch[1]}${tempIdentifier}${useMatch[4]}${hasCR ? "\r" : ""}${hasNewline ? "\n" : ""}`;
      return Buffer.from(rewritten, "utf8");
    }

    // If a line starts with USE <something> but didn't match USE_FULL_RE (e.g. odd quoting/syntax),
    // treat as unsafe rather than letting it pass through.
    if (USE_PREFIX_RE.test(lineText) && /^[\t ]*USE[\t ]+[`a-zA-Z0-9_$.-]/i.test(lineText)) {
      const error = new Error(
        `Unsafe or unparseable USE statement in MySQL dump: ${lineText.slice(0, 120)}`,
      );
      error.code = "UNEXPECTED_USE_DATABASE";
      throw error;
    }

    return hasNewline
      ? Buffer.concat([lineBuf, Buffer.from([0x0a])])
      : lineBuf;
  }

  const stream = new Transform({
    transform(chunk, _encoding, callback) {
      try {
        const input = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const combined =
          remainder.length > 0 ? Buffer.concat([remainder, input]) : input;

        let start = 0;
        const outParts = [];

        while (start < combined.length) {
          const newlineIdx = combined.indexOf(0x0a, start);
          if (newlineIdx === -1) {
            break;
          }

          const lineBuf = combined.subarray(start, newlineIdx);
          const emitted = processLineBuffer(lineBuf, true);
          if (emitted !== null) {
            outParts.push(emitted);
          }
          start = newlineIdx + 1;
        }

        // Copy leftover slice so we don't retain the entire previous chunk Buffer in memory.
        remainder =
          start < combined.length
            ? Buffer.from(combined.subarray(start))
            : Buffer.alloc(0);

        if (outParts.length > 0) {
          this.push(outParts.length === 1 ? outParts[0] : Buffer.concat(outParts));
        }

        callback();
      } catch (error) {
        callback(error);
      }
    },

    flush(callback) {
      try {
        if (remainder.length > 0) {
          const emitted = processLineBuffer(remainder, false);
          remainder = Buffer.alloc(0);
          if (emitted !== null) {
            this.push(emitted);
          }
        }
        const finalStats = syncStats();
        onStats?.(finalStats);
        callback();
      } catch (error) {
        callback(error);
      }
    },
  });

  return {
    stream,
    getStats: syncStats,
  };
}
