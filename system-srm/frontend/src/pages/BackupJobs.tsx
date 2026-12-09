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
  backupType: string;
  progress: number;
  currentStep: string | null;
  createdAt: string;
  errorMessage?: string | null;
  database: Db;
};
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
      setError(e instanceof Error ? e.message : "Cannot load backup jobs");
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
          <p className="mb-2 text-[10px] font-bold tracking-[1.2px] text-[#6d8dc8]">OPERATIONS</p>
          <h1 className="mb-[7px] text-[25px] font-semibold tracking-[-0.6px] text-[#172235] max-[700px]:text-[21px]">Backup Jobs</h1>
          <p className="m-0 text-xs text-[#8b97a8]">Track execution, progress and backup results.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            className="cursor-pointer rounded-lg border border-[#d0d5dd] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#344054] disabled:cursor-not-allowed disabled:opacity-55"
            type="button"
            onClick={() => void load()}
          >
            Refresh
          </button>
          <button
            className="cursor-pointer rounded-lg border-0 bg-blue-600 px-[15px] py-[11px] text-xs font-semibold text-white shadow-[0_2px_4px_#2563eb20] disabled:cursor-not-allowed disabled:opacity-55"
            onClick={() => setShow((v) => !v)}
            disabled={!dbs.some((d) => d.hasCredentials)}
          >
            {show ? "Close form" : "+ Run backup"}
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
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">TYPE</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">ENV</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">STATUS</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">PROGRESS</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">CREATED</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">DETAIL</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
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
                  </td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <progress className="mr-2 inline-block h-1.5 w-[70px] align-middle accent-[#5688ec]" max={100} value={Math.min(100, Math.max(0, j.progress))} />
                    {j.progress}%
                  </td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">{new Date(j.createdAt).toLocaleString()}</td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">{j.errorMessage || j.currentStep || "—"}</td>
                </tr>
              ))}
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
