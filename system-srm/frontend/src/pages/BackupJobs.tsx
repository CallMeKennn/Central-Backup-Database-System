import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { getJson, postJson } from "../services/api";
import { statusStyle } from "../status-style";
type Db = {
  id: string;
  databaseName: string;
  environment: string;
  engine: string;
  hasCredentials?: boolean;
};
type Job = {
  id: string;
  status: string;
  verificationStatus?: string | null;
  backupType: string;
  progress: number;
  currentStep: string | null;
  createdAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  errorMessage?: string | null;
  sourceSizeBytes?: string | null;
  fileSizeBytes?: string | null;
  dumpMs?: number | null;
  checksumMs?: number | null;
  verifyMs?: number | null;
  uploadMs?: number | null;
  totalDurationMs?: number | null;
  elapsedMs?: number | null;
  estimatedDumpMs?: number | null;
  estimatedChecksumMs?: number | null;
  estimatedVerifyMs?: number | null;
  estimatedUploadMs?: number | null;
  estimatedTotalMs?: number | null;
  estimatedMinMs?: number | null;
  estimatedMaxMs?: number | null;
  estimateConfidence?: string | null;
  estimateSource?: string | null;
  slowerThanExpected?: boolean;
  retryStage?: string | null;
  database: Db;
};

function formatDurationMs(ms: number | null | undefined) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}g ${m}p`;
  if (m > 0) return `${m}p ${s}s`;
  return `${s}s`;
}

function formatBytes(value: string | null | undefined) {
  if (!value) return "—";
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function confidenceBadge(confidence: string | null | undefined) {
  const c = String(confidence || "").toUpperCase();
  if (c === "HIGH") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (c === "MEDIUM") return "border-blue-200 bg-blue-50 text-blue-700";
  return "border-amber-200 bg-amber-50 text-amber-700";
}
export function BackupJobs() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [dbs, setDbs] = useState<Db[]>([]);
  const [databaseId, setDatabaseId] = useState("");
  const [backupType, setBackupType] = useState("FULL");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    try {
      const [j, d] = await Promise.all([
        getJson<Job[]>("/backup-jobs"),
        getJson<Db[]>("/databases"),
      ]);
      setJobs(j);
      setDbs(d);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không thể tải danh sách job backup");
    }
  }
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, []);
  async function run(e: FormEvent) {
    e.preventDefault();
    if (!databaseId) return;
    setBusy(true);
    setError("");
    try {
      const j = await postJson<Job>("/backup-jobs", { databaseId, backupType });
      setMessage(`Job ${j.id} created with status ${j.status}.`);
      setShow(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backup request failed");
      await load();
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="mb-[25px] flex items-center justify-between max-[700px]:items-start max-[700px]:gap-3">
        <div>
          <p className="mb-2 text-[10px] font-bold tracking-[1.2px] text-[#6d8dc8]">VẬN HÀNH</p>
          <h1 className="mb-[7px] text-[25px] font-semibold tracking-[-0.6px] text-[#172235] max-[700px]:text-[21px]">Job backup</h1>
          <p className="m-0 text-xs text-[#8b97a8]">Theo dõi tiến trình, kết quả và trạng thái backup.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            className="cursor-pointer rounded-lg border border-[#d0d5dd] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#344054] disabled:cursor-not-allowed disabled:opacity-55"
            type="button"
            onClick={() => void load()}
          >
            Làm mới
          </button>
          <button
            className="cursor-pointer rounded-lg border-0 bg-blue-600 px-[15px] py-[11px] text-xs font-semibold text-white shadow-[0_2px_4px_#2563eb20] disabled:cursor-not-allowed disabled:opacity-55"
            onClick={() => setShow((v) => !v)}
            disabled={!dbs.some((d) => d.hasCredentials)}
          >
            {show ? "Đóng form" : "+ Chạy backup"}
          </button>
        </div>
      </div>
      {error && <div className="mb-[18px] rounded-lg border border-[#ffccc7] bg-[#fff1f0] px-[15px] py-3 text-xs text-[#a8071a]">{error}</div>}
      {message && <div className="mb-[18px] rounded-lg border border-[#f4dfb1] bg-[#fff7e6] px-[15px] py-3 text-xs text-[#946a16]">{message}</div>}
      {show && (
        <form className="mb-6 grid grid-cols-2 gap-x-5 gap-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm max-[640px]:grid-cols-1 max-[640px]:p-4" onSubmit={run}>
          <h2 className="col-span-full mb-1 border-b border-slate-100 pb-3 text-xl font-semibold text-slate-900">Submit backup job</h2>
          <label className="col-span-full flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            Database
            <select
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
              required
              value={databaseId}
              onChange={(e) => setDatabaseId(e.target.value)}
            >
              <option value="">Choose database</option>
              {dbs
                .filter((d) => d.hasCredentials)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.databaseName} · {d.environment} · {d.engine}
                  </option>
                ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            Backup type
            <select
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
              value={backupType}
              onChange={(e) => setBackupType(e.target.value)}
            >
              {["FULL", "INCREMENTAL", "DIFFERENTIAL"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <div className="col-span-full mt-2 flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
            <button className="cursor-pointer rounded-lg border border-blue-600 bg-blue-600 px-[18px] py-[9px] text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60" disabled={busy || !databaseId}>
              {busy ? "Submitting..." : "Submit backup"}
            </button>
            <button className="cursor-pointer rounded-lg border border-slate-300 bg-white px-[18px] py-[9px] text-sm font-medium text-slate-600 hover:bg-slate-100" type="button" onClick={() => setShow(false)}>
              Cancel
            </button>
          </div>
          <p className="col-span-full m-0 text-xs text-[#8b97a8]">
            The API will submit this job to the configured VM2 orchestrator. If
            VM2 is unavailable or not configured, the request will be marked
            failed with the reason.
          </p>
        </form>
      )}
      <section className="rounded-xl border border-[#e9edf3] bg-white shadow-[0_2px_5px_#1e293b04]">
        <div className="flex items-center justify-between border-b border-[#eef1f5] px-[21px] py-5">
          <h2 className="mb-1.5 text-sm font-semibold text-[#253247]">Job history</h2>
          <button className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent text-[11px] font-semibold text-[#3973dd]" onClick={() => void load()}>
            Refresh
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left whitespace-nowrap">
            <thead>
              <tr>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">DATABASE</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">LOẠI</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">MÔI TRƯỜNG</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">TRẠNG THÁI</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">TIẾN TRÌNH &amp; PHA</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">DỰ KIẾN</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">THỜI GIAN CHẠY / THỰC TẾ</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">DUNG LƯỢNG</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">CHI TIẾT</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => {
                const elapsed =
                  j.totalDurationMs != null
                    ? j.totalDurationMs
                    : j.elapsedMs != null
                      ? j.elapsedMs
                      : null;
                const estTotal = j.estimatedTotalMs ?? null;
                const slower =
                  Boolean(j.slowerThanExpected) ||
                  (elapsed != null && estTotal != null && estTotal > 0 && elapsed > estTotal);
                const phaseText = [
                  j.dumpMs != null ? `dump ${formatDurationMs(j.dumpMs)}` : null,
                  j.checksumMs != null ? `hash ${formatDurationMs(j.checksumMs)}` : null,
                  j.verifyMs != null ? `verify ${formatDurationMs(j.verifyMs)}` : null,
                  j.uploadMs != null ? `upload ${formatDurationMs(j.uploadMs)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ");

                return (
                  <tr key={j.id}>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      <b className="font-semibold text-[#2c394c]">{j.database.databaseName}</b>
                      <small className="mt-1 block text-[10px] text-[#9aa5b4]">{j.database.engine}</small>
                    </td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">{j.backupType}</td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      <span className="rounded-[5px] bg-[#f0f5ff] px-[7px] py-1 text-[9px] font-bold text-[#5278bd]">{j.database.environment}</span>
                    </td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      <span className={`inline-flex items-center gap-1.5 text-[10px] font-semibold ${statusStyle(j.status).text}`}>
                        <i className={`size-1.5 rounded-full ${statusStyle(j.status).dot}`} /> {j.status}
                      </span>
                      {j.verificationStatus && j.verificationStatus !== "PENDING" && (
                        <small className={`mt-1 block text-[9px] font-semibold ${statusStyle(j.verificationStatus).text}`}>
                          Verify: {j.verificationStatus}
                        </small>
                      )}
                    </td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      <div className="flex items-center">
                        <progress className="mr-2 inline-block h-1.5 w-[70px] align-middle accent-[#5688ec]" max={100} value={Math.min(100, Math.max(0, j.progress))} />
                        {j.progress}%
                      </div>
                      <small className="mt-1 block text-[10px] text-[#64748b]">
                        {j.currentStep || "—"}
                        {j.retryStage ? ` (retry: ${j.retryStage})` : ""}
                      </small>
                    </td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      <div className="font-semibold text-[#2c394c]">{formatDurationMs(estTotal)}</div>
                      {j.estimatedMinMs != null && j.estimatedMaxMs != null && (
                        <small className="block text-[10px] text-[#94a3b8]">
                          {formatDurationMs(j.estimatedMinMs)} – {formatDurationMs(j.estimatedMaxMs)}
                        </small>
                      )}
                      {j.estimateConfidence && (
                        <span className={`mt-1 inline-flex rounded border px-1.5 py-0.5 text-[9px] font-bold ${confidenceBadge(j.estimateConfidence)}`}>
                          {j.estimateConfidence}
                        </span>
                      )}
                    </td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      <div className="flex items-center gap-1.5">
                        <b className="text-[#2c394c]">{formatDurationMs(elapsed)}</b>
                        {slower && (
                          <span className="rounded border border-orange-300 bg-orange-50 px-1.5 py-0.5 text-[9px] font-bold text-orange-700">
                            lâu hơn dự kiến
                          </span>
                        )}
                      </div>
                      {phaseText && (
                        <small className="mt-1 block text-[10px] text-[#94a3b8]">{phaseText}</small>
                      )}
                    </td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      <div>Nguồn: {formatBytes(j.sourceSizeBytes)}</div>
                      <small className="block text-[10px] text-[#94a3b8]">File: {formatBytes(j.fileSizeBytes)}</small>
                    </td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      <div className="max-w-[220px] truncate" title={j.errorMessage || j.currentStep || ""}>
                        {j.errorMessage || j.currentStep || "—"}
                      </div>
                      <small className="mt-1 block text-[10px] text-[#94a3b8]">
                        {new Date(j.createdAt).toLocaleString()}
                      </small>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!jobs.length && !error && (
            <div className="p-[35px] text-center text-xs text-[#9aa5b4]">No backup jobs recorded.</div>
          )}
        </div>
      </section>
    </>
  );
}
