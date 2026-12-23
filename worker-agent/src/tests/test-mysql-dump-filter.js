import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { createMySQLDumpFilterStream } from "../utils/mysql-dump-filter.js";
import { createHashingPassThrough } from "../utils/hash-stream.js";

async function runFilterWithChunkSize(inputBuffer, options, chunkSize) {
  const { stream, getStats } = createMySQLDumpFilterStream(options);
  const chunks = [];
  for (let i = 0; i < inputBuffer.length; i += chunkSize) {
    chunks.push(inputBuffer.subarray(i, Math.min(i + chunkSize, inputBuffer.length)));
  }

  const out = [];
  stream.on("data", (chunk) => out.push(chunk));

  await new Promise((resolve, reject) => {
    stream.on("error", reject);
    stream.on("end", resolve);
    Readable.from(chunks).pipe(stream);
  });

  return {
    output: Buffer.concat(out),
    stats: getStats(),
  };
}

test("MySQL Buffer filter preserves Vietnamese UTF-8 and 4-byte emojis across 1-byte chunk boundaries", async () => {
  const sqlLines = [
    "CREATE DATABASE /*!32312 IF NOT EXISTS*/ `srm_mysql_demo` /*!40100 DEFAULT CHARACTER SET utf8mb4 */;",
    "DROP DATABASE IF EXISTS `srm_mysql_demo`;",
    "USE `srm_mysql_demo`;",
    "INSERT INTO `hoa_don` VALUES (1, 'Nguyễn Văn Ánh — Hóa đơn điện tử 🚀🔥🧾🎉', 'Tiếng Việt đầy đủ dấu: ằ ẵ ặ ề ệ ồ ổ ỗ ộ ử ữ ự đ Đ');",
    "USE srm_mysql_demo;",
    "-- Line without trailing newline with emoji: 💎✅",
  ];
  const input = Buffer.from(sqlLines.join("\n"), "utf8");

  // Test chunkSize = 1 (worst possible split: cuts every multi-byte UTF-8 character!)
  // plus odd sizes 3 and 7.
  for (const chunkSize of [1, 3, 7, 64]) {
    const { output, stats } = await runFilterWithChunkSize(
      input,
      { sourceDatabase: "srm_mysql_demo", tempDatabase: "srm_verify_abc123" },
      chunkSize,
    );

    const expected = Buffer.from(
      [
        "USE `srm_verify_abc123`;",
        "INSERT INTO `hoa_don` VALUES (1, 'Nguyễn Văn Ánh — Hóa đơn điện tử 🚀🔥🧾🎉', 'Tiếng Việt đầy đủ dấu: ằ ẵ ặ ề ệ ồ ổ ỗ ộ ử ữ ự đ Đ');",
        "USE `srm_verify_abc123`;",
        "-- Line without trailing newline with emoji: 💎✅",
      ].join("\n"),
      "utf8",
    );

    assert.deepEqual(output, expected, `Byte mismatch for chunkSize=${chunkSize}`);
    assert.equal(stats.create_database_statements_removed, 1);
    assert.equal(stats.drop_database_statements_removed, 1);
    assert.equal(stats.use_database_statements_rewritten, 2);
  }
});

test("MySQL Buffer filter preserves arbitrary non-UTF-8 binary bytes unchanged", async () => {
  const prefix = Buffer.from("USE `prod_db`;\nINSERT INTO blobs VALUES ('", "utf8");
  const rawBinary = Buffer.from([0xff, 0xfe, 0x80, 0x00, 0xc3, 0x28, 0xf0, 0x9f]);
  const suffix = Buffer.from("');\n", "utf8");
  const input = Buffer.concat([prefix, rawBinary, suffix]);

  const { output } = await runFilterWithChunkSize(
    input,
    { sourceDatabase: "prod_db", tempDatabase: "srm_verify_bin" },
    2,
  );

  const expected = Buffer.concat([
    Buffer.from("USE `srm_verify_bin`;\nINSERT INTO blobs VALUES ('", "utf8"),
    rawBinary,
    Buffer.from("');\n", "utf8"),
  ]);

  assert.deepEqual(output, expected);
});

test("MySQL Buffer filter preserves CRLF line endings on untouched lines", async () => {
  const input = Buffer.from("CREATE DATABASE `db1`;\r\nUSE `db1`;\r\nSELECT 'ok';\r\n", "utf8");
  const { output } = await runFilterWithChunkSize(
    input,
    { sourceDatabase: "db1", tempDatabase: "srm_verify_crlf" },
    5,
  );

  assert.equal(output.toString("utf8"), "USE `srm_verify_crlf`;\r\nSELECT 'ok';\r\n");
});

test("MySQL Buffer filter immediately rejects USE targeting an unexpected database", async () => {
  const input = Buffer.from(
    [
      "USE `source_db`;",
      "SELECT 1;",
      "USE `another_prod_db`;",
      "DROP TABLE critical_data;",
    ].join("\n"),
    "utf8",
  );

  await assert.rejects(
    () =>
      runFilterWithChunkSize(
        input,
        { sourceDatabase: "source_db", tempDatabase: "srm_verify_safe" },
        4,
      ),
    (error) => {
      assert.equal(error.code, "UNEXPECTED_USE_DATABASE");
      assert.match(error.message, /another_prod_db/);
      return true;
    },
  );
});

test("createHashingPassThrough matches crypto SHA-256 and counts exact bytes", async () => {
  const data = Buffer.from("Dữ liệu backup có tiếng Việt và emoji 🔐✨", "utf8");
  const expectedHash = createHash("sha256").update(data).digest("hex");
  const hasher = createHashingPassThrough("sha256");

  const collected = [];
  await new Promise((resolve, reject) => {
    hasher.stream.on("data", (chunk) => collected.push(chunk));
    hasher.stream.on("error", reject);
    hasher.stream.on("end", resolve);
    Readable.from([data.subarray(0, 7), data.subarray(7, 19), data.subarray(19)]).pipe(
      hasher.stream,
    );
  });

  assert.deepEqual(Buffer.concat(collected), data);
  assert.equal(hasher.getBytesWritten(), data.length);
  assert.equal(hasher.digest(), expectedHash);
});
