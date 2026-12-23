import { useEffect, useState } from "react";
import {
  Activity,
  Database,
  HardDriveDownload,
  ShieldCheck,
  CircleAlert,
  ArrowUpRight,
} from "lucide-react";
import { getJson } from "../services/api";
import type { Page } from "../components/Sidebar";
import { statusStyle } from "../status-style";
type Summary = {
  databases: number;
  jobs: number;
  successful: number;
  failed: number;
  running: number;
  queued: number;
  successRate: number | null;
  skipped: number;
  batches?: any[];
};
type Job = {
  id: string;
  status: string;
  backupType: string;
  createdAt: string;
  database: { databaseName: string; environment: string; engine: string };
};
export function Dashboard({ navigate }: { navigate: (page: Page) => void }) {
  const [summary, setSummary] = useState<Summary>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [health, setHealth] = useState("Checking");
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(() => {
    let live = true;
    const refresh = () =>
      Promise.all([
        getJson<Summary>("/dashboard/summary"),
        getJson<Job[]>("/backup-jobs"),
        getJson<{ status: string }>("/health"),
      ])
        .then(([s, j, h]) => {
          if (!live) return;
          setSummary(s);
          setJobs(j.slice(0, 5));
          setHealth(h.status === "ok" ? "Operational" : "Unavailable");
          setError("");
        })
        .catch(
          (e) => live && setError(e.message || "Could not load dashboard"),
        );
    void refresh();
    const timer = window.setInterval(() => void refresh(), 10000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [refreshKey]);

  console.log("summary", summary);

  const metrics = [
    {
      label: "Registered databases",
      value: summary?.databases ?? "—",
      note: "Inventory records",
      icon: Database,
    },
    {
      label: "Backup jobs",
      value: summary?.jobs ?? "—",
      note: "Total recorded jobs",
      icon: HardDriveDownload,
    },
    {
      label: "Success rate",
      value: `${
        summary?.jobs
          ? Number(
              (((summary.successful ?? 0) / summary.jobs) * 100).toFixed(1),
            )
          : 0
      }%`,
      note: "Completed jobs",
      icon: ShieldCheck,
    },
    {
      label: "Needs attention",
      value: summary ? summary.failed : "—",
      note: "Failed jobs",
      icon: CircleAlert,
    },
  ];
  return (
    <>
      <div className="mb-[25px] flex items-center justify-between max-[700px]:items-start max-[700px]:gap-3">
        <div>
          <p className="mb-2 text-[10px] font-bold tracking-[1.2px] text-[#6d8dc8]">
            OVERVIEW
          </p>
          <h1 className="mb-[7px] text-[25px] font-semibold tracking-[-0.6px] text-[#172235] max-[700px]:text-[21px]">
            Tổng quan
          </h1>
          <p className="m-0 text-xs text-[#8b97a8]">
            Tổng quan trực tiếp từ cơ sở dữ liệu ứng dụng.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            className="cursor-pointer rounded-lg border border-[#d0d5dd] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#344054] disabled:cursor-not-allowed disabled:opacity-55"
            onClick={() => setRefreshKey((k) => k + 1)}
          >
            Refresh
          </button>
          <button
            className="cursor-pointer rounded-lg border-0 bg-blue-600 px-[15px] py-[11px] text-xs font-semibold text-white shadow-[0_2px_4px_#2563eb20] disabled:cursor-not-allowed disabled:opacity-55"
            onClick={() => navigate("Backup Jobs")}
          >
            + Chạy backup
          </button>
        </div>
      </div>
      {error && (
        <div className="mb-[18px] rounded-lg border border-[#f4dfb1] bg-[#fff7e6] px-[15px] py-3 text-xs text-[#946a16]">
          {error}
        </div>
      )}
      <div className="mb-5 grid grid-cols-4 gap-[17px] max-[1100px]:grid-cols-2 max-[700px]:gap-2.5">
        {metrics.map(({ label, value, note, icon: Icon }) => (
          <div
            className="rounded-xl border border-[#e9edf3] bg-white p-[19px_20px] shadow-[0_2px_5px_#1e293b04] max-[700px]:p-[14px]"
            key={label}
          >
            <div className="flex items-center justify-between text-xs text-[#77859a] [&_svg]:text-[#7b96c5]">
              <span>{label}</span>
              <Icon size={19} />
            </div>
            <strong className="my-[13px_0_5px] block text-[27px] tracking-[-0.7px] text-[#1c293c] max-[700px]:text-[23px]">
              {value}
            </strong>
            <small className="text-[11px] text-[#96a1b0]">{note}</small>
          </div>
        ))}
      </div>
      {summary?.batches?.length ? (
        <section className="mb-5 rounded-xl border border-[#e9edf3] bg-white shadow-[0_2px_5px_#1e293b04]">
          <div className="border-b border-[#eef1f5] px-[21px] py-5">
            <h2 className="text-sm font-semibold text-[#253247]">Weekly backup batches</h2>
          </div>
          <div className="grid grid-cols-2 gap-3 p-4 max-[700px]:grid-cols-1">
            {summary.batches.slice(0, 6).map((batch) => (
              <button
                key={batch.id}
                className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-left"
                onClick={() => navigate("Configuration")}
              >
                <div className="flex items-center justify-between text-xs">
                  <b>{batch.environment} · {batch.backupType}</b>
                  <span>{batch.status}</span>
                </div>
                <div className="mt-2 text-[11px] text-slate-500">
                  Run date: {new Date(batch.runDate).toISOString().slice(0, 10)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  Items: {batch.items?.length ?? 0}
                </div>
              </button>
            ))}
          </div>
        </section>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1.7fr)_minmax(270px,1fr)] gap-[19px] max-[1100px]:grid-cols-1">
        <section className="rounded-xl border border-[#e9edf3] bg-white shadow-[0_2px_5px_#1e293b04]">
          <div className="flex items-center justify-between border-b border-[#eef1f5] px-[21px] py-5">
            <div>
              <h2 className="mb-1.5 text-sm font-semibold text-[#253247]">
                Recent backup jobs
              </h2>
              <p className="m-0 text-xs text-[#8b97a8]">
                Latest jobs returned by the API
              </p>
            </div>
            <button
              className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent text-[11px] font-semibold text-[#3973dd]"
              onClick={() => navigate("Backup Jobs")}
            >
              View all <ArrowUpRight size={15} />
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left whitespace-nowrap">
              <thead>
                <tr>
                  <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">
                    ENV
                  </th>
                  <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">
                    ENGINE
                  </th>
                  <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">
                    DATABASE
                  </th>
                  <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">
                    STATUS
                  </th>
                  <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">
                    CREATED
                  </th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      {j.database.environment}
                    </td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      {j.database.engine}
                    </td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      {j.database.databaseName}
                    </td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      <span
                        className={`inline-flex items-center gap-1.5 text-[10px] font-semibold ${statusStyle(j.status).text}`}
                      >
                        <i
                          className={`size-1.5 rounded-full ${statusStyle(j.status).dot}`}
                        />{" "}
                        {j.status}
                      </span>
                    </td>
                    <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                      {new Date(j.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!jobs.length && !error && (
              <div className="p-[35px] text-center text-xs text-[#9aa5b4]">
                No backup jobs in database.
              </div>
            )}
          </div>
        </section>
        <section className="rounded-xl border border-[#e9edf3] bg-white pb-[15px] shadow-[0_2px_5px_#1e293b04]">
          <div className="flex items-center justify-between border-b border-[#eef1f5] px-[21px] py-5">
            <div>
              <h2 className="mb-1.5 text-sm font-semibold text-[#253247]">
                Application health
              </h2>
              <p className="m-0 text-xs text-[#8b97a8]">API health endpoint</p>
            </div>
            <Activity size={18} />
          </div>
          <div className="flex items-center justify-between border-b border-[#f0f3f7] px-5 py-4 text-[11px] text-[#5d6a7c]">
            <span className="flex items-center gap-2">
              <i
                className={`inline-block size-[7px] rounded-full ${health === "Operational" ? "bg-green-500" : "bg-amber-500"}`}
              />{" "}
              Backend API
            </span>
            <b className="text-[10px] text-[#16865d]">{health}</b>
          </div>
          <div className="flex items-center justify-between border-b border-[#f0f3f7] px-5 py-4 text-[11px] text-[#5d6a7c]">
            <span className="flex items-center gap-2">
              <i
                className={`inline-block size-[7px] rounded-full ${summary ? "bg-green-500" : "bg-amber-500"}`}
              />{" "}
              PostgreSQL metadata
            </span>
            <b className="text-[10px] text-[#16865d]">
              {summary ? "Connected" : "Unknown"}
            </b>
          </div>
          <div className="flex items-center justify-between border-b border-[#f0f3f7] px-5 py-4 text-[11px] text-[#5d6a7c]">
            <span className="flex items-center gap-2">
              <i
                className={`inline-block size-[7px] rounded-full ${summary?.running ? "bg-amber-500" : "bg-green-500"}`}
              />{" "}
              Running jobs
            </span>
            <b className="text-[10px] text-[#16865d]">
              {summary?.running ?? "—"}
            </b>
          </div>
          <div className="flex items-center justify-between border-b border-[#f0f3f7] px-5 py-4 text-[11px] text-[#5d6a7c]">
            <span className="flex items-center gap-2">
              <i
                className={`inline-block size-[7px] rounded-full ${summary?.queued ? "bg-amber-500" : "bg-green-500"}`}
              />{" "}
              Queued jobs
            </span>
            <b className="text-[10px] text-[#16865d]">
              {summary?.queued ?? "—"}
            </b>
          </div>
          <p className="m-0 px-[22px] pb-[22px] pt-4 text-xs text-[#8b97a8]">
            Backup storage metrics are not shown until VM2 exposes a real
            storage health endpoint.
          </p>
        </section>
      </div>
    </>
  );
}
