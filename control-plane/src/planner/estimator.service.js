const MIN_SAMPLES_FOR_HISTORY = 3;

export const DEFAULT_ESTIMATE_CONFIG = {
  // Configurable via env (bytes per millisecond = MB/s * 1024 * 1024 / 1000)
  dumpMs: Number(process.env.ESTIMATE_DEFAULT_DUMP_MS || 180_000),
  checksumMs: Number(process.env.ESTIMATE_DEFAULT_CHECKSUM_MS || 15_000),
  verifyMs: Number(process.env.ESTIMATE_DEFAULT_VERIFY_MS || 180_000),
  uploadMs: Number(process.env.ESTIMATE_DEFAULT_UPLOAD_MS || 60_000),
  compressionRatio: Number(process.env.ESTIMATE_DEFAULT_COMPRESSION_RATIO || 0.35),
  inlineChecksumEngines: new Set(["MYSQL", "MONGODB"]),
};

export function median(values) {
  const clean = values
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  if (clean.length % 2 === 1) return clean[mid];
  return (clean[mid - 1] + clean[mid]) / 2;
}

function positiveRates(rows, sizeField, msField) {
  const rates = [];
  for (const row of rows) {
    const size = Number(row?.[sizeField]);
    const ms = Number(row?.[msField]);
    if (Number.isFinite(size) && size > 0 && Number.isFinite(ms) && ms > 0) {
      rates.push(size / ms); // bytes per ms
    }
  }
  return rates;
}

function filterByConfigSignature(rows, configSignature) {
  if (!Array.isArray(rows)) return [];
  if (!configSignature) return rows;
  return rows.filter(
    (row) => !row?.config_signature || row.config_signature === configSignature,
  );
}

function estimateFromSamples(samples, sourceSizeBytes, engine, defaults) {
  const cfg = { ...DEFAULT_ESTIMATE_CONFIG, ...(defaults || {}) };
  const normalizedEngine = String(engine || "").toUpperCase();

  // Detect whether checksum is computed in-flight during dump.
  const latestChecksumInDump =
    typeof samples[0]?.checksum_in_dump === "boolean"
      ? samples[0].checksum_in_dump
      : cfg.inlineChecksumEngines.has(normalizedEngine);

  const hasSourceSize = Number.isFinite(sourceSizeBytes) && sourceSizeBytes > 0;

  if (hasSourceSize) {
    const dumpRates = positiveRates(samples, "source_size_bytes", "dump_ms");
    const verifyRates = positiveRates(samples, "source_size_bytes", "verify_ms");
    const checksumRates = positiveRates(samples, "file_size_bytes", "checksum_ms");
    const uploadRates = positiveRates(samples, "file_size_bytes", "upload_ms");

    const ratios = samples
      .map((row) => {
        const src = Number(row?.source_size_bytes);
        const file = Number(row?.file_size_bytes);
        if (src > 0 && file > 0) return file / src;
        return null;
      })
      .filter((r) => r !== null && r > 0.001 && r <= 3);

    const medDumpRate = median(dumpRates);
    const medVerifyRate = median(verifyRates);
    const medChecksumRate = median(checksumRates);
    const medUploadRate = median(uploadRates);
    const medRatio = median(ratios) ?? cfg.compressionRatio;

    const estFileBytes = sourceSizeBytes * medRatio;

    const dumpMs = Math.round(
      medDumpRate && medDumpRate > 0 ? sourceSizeBytes / medDumpRate : cfg.dumpMs,
    );
    const verifyMs = Math.round(
      medVerifyRate && medVerifyRate > 0 ? sourceSizeBytes / medVerifyRate : cfg.verifyMs,
    );
    // Do NOT add checksum time separately when checksum is already computed inline during dump.
    const checksumMs = latestChecksumInDump
      ? 0
      : Math.round(
          medChecksumRate && medChecksumRate > 0
            ? estFileBytes / medChecksumRate
            : cfg.checksumMs,
        );
    const uploadMs = Math.round(
      medUploadRate && medUploadRate > 0 ? estFileBytes / medUploadRate : cfg.uploadMs,
    );

    const totalMs = dumpMs + checksumMs + verifyMs + uploadMs;

    // Derive min/max range from scaled historical totals (or fallback ±20%).
    const scaledTotals = samples
      .map((row) => {
        const src = Number(row?.source_size_bytes);
        const d = Number(row?.dump_ms || 0);
        const c = row?.checksum_in_dump ? 0 : Number(row?.checksum_ms || 0);
        const v = Number(row?.verify_ms || 0);
        const u = Number(row?.upload_ms || 0);
        const t = d + c + v + u;
        if (src > 0 && t > 0) return Math.round((t / src) * sourceSizeBytes);
        return null;
      })
      .filter((v) => v !== null && v > 0);

    const minMs =
      scaledTotals.length >= 2
        ? Math.min(...scaledTotals, totalMs)
        : Math.round(totalMs * 0.8);
    const maxMs =
      scaledTotals.length >= 2
        ? Math.max(...scaledTotals, totalMs)
        : Math.round(totalMs * 1.25);

    return {
      dumpMs,
      checksumMs,
      verifyMs,
      uploadMs,
      totalMs,
      minMs,
      maxMs,
      checksumInDump: latestChecksumInDump,
      estimatedFileSizeBytes: Math.round(estFileBytes),
      compressionRatio: Number(medRatio.toFixed(4)),
    };
  }

  // Fallback when sourceSizeBytes is not yet collected: use median raw durations.
  const dumpMs = Math.round(median(samples.map((r) => r.dump_ms).filter((v) => v > 0)) ?? cfg.dumpMs);
  const verifyMs = Math.round(median(samples.map((r) => r.verify_ms).filter((v) => v > 0)) ?? cfg.verifyMs);
  const checksumMs = latestChecksumInDump
    ? 0
    : Math.round(median(samples.map((r) => r.checksum_ms).filter((v) => v > 0)) ?? cfg.checksumMs);
  const uploadMs = Math.round(median(samples.map((r) => r.upload_ms).filter((v) => v > 0)) ?? cfg.uploadMs);
  const totalMs = dumpMs + checksumMs + verifyMs + uploadMs;

  return {
    dumpMs,
    checksumMs,
    verifyMs,
    uploadMs,
    totalMs,
    minMs: Math.round(totalMs * 0.8),
    maxMs: Math.round(totalMs * 1.25),
    checksumInDump: latestChecksumInDump,
    estimatedFileSizeBytes: null,
    compressionRatio: null,
  };
}

/**
 * Pure estimator function (easy to unit-test without a DB).
 */
export function computeEstimateFromHistory({
  dbHistory = [],
  engineWorkerHistory = [],
  sourceSizeBytes = null,
  engine = null,
  configSignature = null,
  defaults = {},
}) {
  const cfg = { ...DEFAULT_ESTIMATE_CONFIG, ...(defaults || {}) };
  const normalizedEngine = String(engine || "").toUpperCase();

  // Strictly exclude history produced with a different compression/parallelism config.
  const validDb = filterByConfigSignature(dbHistory, configSignature).filter(
    (r) => Number(r?.dump_ms) > 0 || Number(r?.verify_ms) > 0,
  );

  if (validDb.length >= MIN_SAMPLES_FOR_HISTORY) {
    const calc = estimateFromSamples(validDb, sourceSizeBytes, normalizedEngine, cfg);
    return {
      ...calc,
      backupDurationMs: calc.dumpMs + calc.checksumMs,
      verifyDurationMs: calc.verifyMs,
      source: "DB_HISTORY",
      confidence: validDb.length >= 5 && Number(sourceSizeBytes) > 0 ? "HIGH" : "MEDIUM",
      sampleCount: validDb.length,
      configSignature,
    };
  }

  const validEngineWorker = filterByConfigSignature(
    engineWorkerHistory,
    configSignature,
  ).filter((r) => Number(r?.dump_ms) > 0 || Number(r?.verify_ms) > 0);

  if (validEngineWorker.length >= MIN_SAMPLES_FOR_HISTORY) {
    const calc = estimateFromSamples(
      validEngineWorker,
      sourceSizeBytes,
      normalizedEngine,
      cfg,
    );
    return {
      ...calc,
      backupDurationMs: calc.dumpMs + calc.checksumMs,
      verifyDurationMs: calc.verifyMs,
      source: "ENGINE_AGENT_HISTORY",
      confidence: "MEDIUM",
      sampleCount: validEngineWorker.length,
      configSignature,
    };
  }

  // Final fallback: configurable default values, confidence LOW.
  const inlineChecksum = cfg.inlineChecksumEngines.has(normalizedEngine);
  const dumpMs = Math.round(cfg.dumpMs);
  const checksumMs = inlineChecksum ? 0 : Math.round(cfg.checksumMs);
  const verifyMs = Math.round(cfg.verifyMs);
  const uploadMs = Math.round(cfg.uploadMs);
  const totalMs = dumpMs + checksumMs + verifyMs + uploadMs;

  return {
    dumpMs,
    checksumMs,
    verifyMs,
    uploadMs,
    totalMs,
    minMs: Math.round(totalMs * 0.7),
    maxMs: Math.round(totalMs * 1.5),
    backupDurationMs: dumpMs + checksumMs,
    verifyDurationMs: verifyMs,
    checksumInDump: inlineChecksum,
    estimatedFileSizeBytes: null,
    compressionRatio: cfg.compressionRatio,
    source: "DEFAULT_FALLBACK",
    confidence: "LOW",
    sampleCount: validDb.length,
    configSignature,
  };
}

/**
 * Query metadata DB and compute a safe backup duration estimate.
 * Never throws so estimator issues cannot break planning or backup jobs.
 */
export async function estimateBackupForDatabase(
  metadataPool,
  { databaseId, backupType, engine = null, workerId = null, configSignature = null },
) {
  try {
    // 1. Respect manual Dashboard overrides first.
    const overrideRes = await metadataPool.query(
      `
      SELECT
        backup_duration_ms,
        verify_duration_ms,
        estimated_dump_ms,
        estimated_checksum_ms,
        estimated_verify_ms,
        estimated_upload_ms,
        estimated_total_ms,
        estimated_min_ms,
        estimated_max_ms,
        confidence,
        source,
        is_override
      FROM backup_duration_estimates
      WHERE database_id = $1 AND backup_type = $2::backup_type
      LIMIT 1
      `,
      [databaseId, backupType],
    );

    if (overrideRes.rowCount && overrideRes.rows[0].is_override) {
      const row = overrideRes.rows[0];
      const dumpMs = Number(row.estimated_dump_ms ?? row.backup_duration_ms ?? 0);
      const checksumMs = Number(row.estimated_checksum_ms ?? 0);
      const verifyMs = Number(row.estimated_verify_ms ?? row.verify_duration_ms ?? 0);
      const uploadMs = Number(row.estimated_upload_ms ?? 0);
      const totalMs = Number(row.estimated_total_ms ?? dumpMs + checksumMs + verifyMs + uploadMs);
      return {
        dumpMs,
        checksumMs,
        verifyMs,
        uploadMs,
        totalMs,
        minMs: Number(row.estimated_min_ms ?? Math.round(totalMs * 0.85)),
        maxMs: Number(row.estimated_max_ms ?? Math.round(totalMs * 1.15)),
        backupDurationMs: Number(row.backup_duration_ms ?? dumpMs + checksumMs),
        verifyDurationMs: Number(row.verify_duration_ms ?? verifyMs),
        source: row.source || "DASHBOARD_OVERRIDE",
        confidence: row.confidence || "HIGH",
        sampleCount: 0,
        configSignature,
      };
    }

    // 2. Latest known source size (excluding indexes) and last worker/engine/signature.
    const metaRes = await metadataPool.query(
      `
      SELECT
        j.source_size_bytes,
        j.executed_by_worker_id,
        j.config_signature,
        db.engine
      FROM db_connections db
      LEFT JOIN LATERAL (
        SELECT source_size_bytes, executed_by_worker_id, config_signature
        FROM backup_jobs
        WHERE connection_id = db.id
          AND status = 'SUCCESS'
        ORDER BY finished_at DESC NULLS LAST
        LIMIT 1
      ) j ON TRUE
      WHERE db.id = $1
      LIMIT 1
      `,
      [databaseId],
    );

    const meta = metaRes.rows[0] || {};
    const resolvedEngine = engine || meta.engine || null;
    const resolvedWorkerId = workerId || meta.executed_by_worker_id || null;
    const resolvedSignature = configSignature ?? meta.config_signature ?? null;
    const sourceSizeBytes =
      meta.source_size_bytes != null ? Number(meta.source_size_bytes) : null;

    // 3. DB-specific recent SUCCESS history with matching config_signature.
    const dbHistoryRes = await metadataPool.query(
      `
      SELECT
        source_size_bytes,
        file_size_bytes,
        dump_ms,
        checksum_ms,
        verify_ms,
        upload_ms,
        checksum_in_dump,
        config_signature
      FROM backup_jobs
      WHERE connection_id = $1
        AND backup_type = $2::backup_type
        AND status = 'SUCCESS'
        AND ($3::text IS NULL OR config_signature = $3::text)
        AND (dump_ms IS NOT NULL OR verify_ms IS NOT NULL)
      ORDER BY finished_at DESC NULLS LAST
      LIMIT 15
      `,
      [databaseId, backupType, resolvedSignature],
    );

    // 4. Fallback history: same engine on same worker agent with matching config_signature.
    let engineWorkerRows = [];
    if (dbHistoryRes.rowCount < MIN_SAMPLES_FOR_HISTORY && resolvedEngine) {
      const ewRes = await metadataPool.query(
        `
        SELECT
          j.source_size_bytes,
          j.file_size_bytes,
          j.dump_ms,
          j.checksum_ms,
          j.verify_ms,
          j.upload_ms,
          j.checksum_in_dump,
          j.config_signature
        FROM backup_jobs j
        JOIN db_connections db ON db.id = j.connection_id
        WHERE db.engine = $1::db_engine
          AND ($2::text IS NULL OR j.executed_by_worker_id = $2::text)
          AND ($3::text IS NULL OR j.config_signature = $3::text)
          AND j.status = 'SUCCESS'
          AND (j.dump_ms IS NOT NULL OR j.verify_ms IS NOT NULL)
        ORDER BY j.finished_at DESC NULLS LAST
        LIMIT 15
        `,
        [resolvedEngine, resolvedWorkerId, resolvedSignature],
      );
      engineWorkerRows = ewRes.rows;
    }

    const estimate = computeEstimateFromHistory({
      dbHistory: dbHistoryRes.rows,
      engineWorkerHistory: engineWorkerRows,
      sourceSizeBytes,
      engine: resolvedEngine,
      configSignature: resolvedSignature,
    });

    // Persist estimate into backup_duration_estimates without overwriting manual overrides.
    await metadataPool.query(
      `
      INSERT INTO backup_duration_estimates (
        id, database_id, backup_type,
        backup_duration_ms, verify_duration_ms,
        estimated_dump_ms, estimated_checksum_ms, estimated_verify_ms,
        estimated_upload_ms, estimated_total_ms,
        estimated_min_ms, estimated_max_ms,
        confidence, sample_count, config_signature,
        source, is_override, created_at, updated_at
      )
      VALUES (
        gen_random_uuid()::text, $1, $2::backup_type,
        $3, $4,
        $5, $6, $7,
        $8, $9,
        $10, $11,
        $12, $13, $14,
        $15, FALSE, NOW(), NOW()
      )
      ON CONFLICT (database_id, backup_type)
      DO UPDATE SET
        backup_duration_ms = EXCLUDED.backup_duration_ms,
        verify_duration_ms = EXCLUDED.verify_duration_ms,
        estimated_dump_ms = EXCLUDED.estimated_dump_ms,
        estimated_checksum_ms = EXCLUDED.estimated_checksum_ms,
        estimated_verify_ms = EXCLUDED.estimated_verify_ms,
        estimated_upload_ms = EXCLUDED.estimated_upload_ms,
        estimated_total_ms = EXCLUDED.estimated_total_ms,
        estimated_min_ms = EXCLUDED.estimated_min_ms,
        estimated_max_ms = EXCLUDED.estimated_max_ms,
        confidence = EXCLUDED.confidence,
        sample_count = EXCLUDED.sample_count,
        config_signature = EXCLUDED.config_signature,
        source = EXCLUDED.source,
        updated_at = NOW()
      WHERE backup_duration_estimates.is_override = FALSE
      `,
      [
        databaseId,
        backupType,
        estimate.backupDurationMs,
        estimate.verifyDurationMs,
        estimate.dumpMs,
        estimate.checksumMs,
        estimate.verifyMs,
        estimate.uploadMs,
        estimate.totalMs,
        estimate.minMs,
        estimate.maxMs,
        estimate.confidence,
        estimate.sampleCount,
        estimate.configSignature,
        estimate.source,
      ],
    ).catch((err) => {
      console.warn("[Estimator] Failed to persist estimate:", err.message);
    });

    return estimate;
  } catch (error) {
    console.warn("[Estimator] Estimation failed; using default fallback:", error.message);
    return computeEstimateFromHistory({ engine });
  }
}
