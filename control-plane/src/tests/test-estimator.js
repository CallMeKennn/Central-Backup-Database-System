import test from "node:test";
import assert from "node:assert/strict";
import {
  computeEstimateFromHistory,
  median,
} from "../planner/estimator.service.js";

test("median handles odd, even, and empty arrays", () => {
  assert.equal(median([]), null);
  assert.equal(median([10]), 10);
  assert.equal(median([30, 10, 20]), 20);
  assert.equal(median([10, 20, 30, 40]), 25);
});

test("uses DB median speed rates when >= 3 matching history jobs exist (non-inline checksum)", () => {
  const dbHistory = [
    {
      source_size_bytes: 1_000_000_000,
      file_size_bytes: 300_000_000,
      dump_ms: 100_000,
      checksum_ms: 10_000,
      verify_ms: 200_000,
      upload_ms: 30_000,
      checksum_in_dump: false,
      config_signature: "pg:compress=zstd:3:jobs=2",
    },
    {
      source_size_bytes: 1_000_000_000,
      file_size_bytes: 300_000_000,
      dump_ms: 110_000,
      checksum_ms: 12_000,
      verify_ms: 220_000,
      upload_ms: 35_000,
      checksum_in_dump: false,
      config_signature: "pg:compress=zstd:3:jobs=2",
    },
    {
      source_size_bytes: 1_000_000_000,
      file_size_bytes: 300_000_000,
      dump_ms: 90_000,
      checksum_ms: 8_000,
      verify_ms: 180_000,
      upload_ms: 25_000,
      checksum_in_dump: false,
      config_signature: "pg:compress=zstd:3:jobs=2",
    },
  ];

  // Double source size -> all median-rate phase estimates should scale 2x.
  const est = computeEstimateFromHistory({
    dbHistory,
    sourceSizeBytes: 2_000_000_000,
    engine: "POSTGRESQL",
    configSignature: "pg:compress=zstd:3:jobs=2",
  });

  assert.equal(est.source, "DB_HISTORY");
  assert.equal(est.confidence, "MEDIUM");
  assert.equal(est.sampleCount, 3);
  assert.equal(est.dumpMs, 200_000);
  assert.equal(est.checksumMs, 20_000);
  assert.equal(est.verifyMs, 400_000);
  assert.equal(est.uploadMs, 60_000);
  assert.equal(est.totalMs, 680_000);
  assert.ok(est.minMs <= est.totalMs);
  assert.ok(est.maxMs >= est.totalMs);
});

test("does not add checksum duration separately when checksumInDump is true", () => {
  const dbHistory = Array.from({ length: 5 }, (_, i) => ({
    source_size_bytes: 500_000_000,
    file_size_bytes: 250_000_000,
    dump_ms: 50_000 + i * 1_000,
    checksum_ms: 9_999, // must be ignored when checksum_in_dump === true
    verify_ms: 80_000,
    upload_ms: 20_000,
    checksum_in_dump: true,
    config_signature: "mysql:inline_hash=1:stream_filter=1",
  }));

  const est = computeEstimateFromHistory({
    dbHistory,
    sourceSizeBytes: 500_000_000,
    engine: "MYSQL",
    configSignature: "mysql:inline_hash=1:stream_filter=1",
  });

  assert.equal(est.source, "DB_HISTORY");
  assert.equal(est.confidence, "HIGH");
  assert.equal(est.checksumMs, 0);
  assert.equal(est.dumpMs, 52_000);
  assert.equal(est.verifyMs, 80_000);
  assert.equal(est.uploadMs, 20_000);
  assert.equal(est.totalMs, 52_000 + 80_000 + 20_000);
});

test("excludes history with a different configSignature and falls back cleanly", () => {
  const oldConfigDbHistory = Array.from({ length: 5 }, () => ({
    source_size_bytes: 1_000_000_000,
    file_size_bytes: 500_000_000,
    dump_ms: 500_000,
    checksum_ms: 20_000,
    verify_ms: 500_000,
    upload_ms: 100_000,
    checksum_in_dump: false,
    config_signature: "pg:compress=1:jobs=1",
  }));

  const newConfigEngineWorkerHistory = Array.from({ length: 3 }, () => ({
    source_size_bytes: 1_000_000_000,
    file_size_bytes: 300_000_000,
    dump_ms: 100_000,
    checksum_ms: 10_000,
    verify_ms: 120_000,
    upload_ms: 30_000,
    checksum_in_dump: false,
    config_signature: "pg:compress=zstd:3:jobs=4",
  }));

  const estFromEngine = computeEstimateFromHistory({
    dbHistory: oldConfigDbHistory,
    engineWorkerHistory: newConfigEngineWorkerHistory,
    sourceSizeBytes: 1_000_000_000,
    engine: "POSTGRESQL",
    configSignature: "pg:compress=zstd:3:jobs=4",
  });

  assert.equal(estFromEngine.source, "ENGINE_AGENT_HISTORY");
  assert.equal(estFromEngine.confidence, "MEDIUM");
  assert.equal(estFromEngine.dumpMs, 100_000);

  const estFallback = computeEstimateFromHistory({
    dbHistory: oldConfigDbHistory,
    engineWorkerHistory: [],
    sourceSizeBytes: 1_000_000_000,
    engine: "POSTGRESQL",
    configSignature: "pg:compress=zstd:3:jobs=4",
    defaults: { dumpMs: 60_000, checksumMs: 5_000, verifyMs: 90_000, uploadMs: 30_000 },
  });

  assert.equal(estFallback.source, "DEFAULT_FALLBACK");
  assert.equal(estFallback.confidence, "LOW");
  assert.equal(estFallback.totalMs, 185_000);
});
