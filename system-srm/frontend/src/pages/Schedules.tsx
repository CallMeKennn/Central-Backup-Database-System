import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { CalendarClock } from "lucide-react";
import { getJson, postJson, patchJson, deleteJson } from "../services/api";
type Db = {
  id: string;
  databaseName: string;
  environment: string;
  engine: string;
  hasCredentials?: boolean;
};
type Schedule = {
  id: string;
  name: string;
  databaseId: string;
  database?: Db;
  cron: string;
  backupType: string;
  enabled: boolean;
  createdAt: string;
};
const emptyForm = {
  name: "",
  databaseId: "",
  cron: "0 2 * * *",
  backupType: "FULL",
};
export function Schedules() {
  const [items, setItems] = useState<Schedule[]>([]);
  const [dbs, setDbs] = useState<Db[]>([]);
  const [show, setShow] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState("");
  async function load() {
    setRefreshing(true);
    try {
      const [s, d] = await Promise.all([
        getJson<Schedule[]>("/schedules"),
        getJson<Db[]>("/databases"),
      ]);
      setItems(s);
      setDbs(d);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load schedules");
    } finally {
      setRefreshing(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await postJson<Schedule>("/schedules", form);
      setMessage(
        `Schedule “${result.name}” created and submitted to VM2 scheduler.`,
      );
      setShow(false);
      setForm(emptyForm);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Create schedule failed");
    } finally {
      setBusy(false);
    }
  }
  async function toggle(s: Schedule) {
    setBusyId(s.id);
    setError("");
    try {
      await patchJson(`/schedules/${s.id}`, { enabled: !s.enabled });
      setMessage(`Schedule ${s.enabled ? "disabled" : "enabled"}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update schedule failed");
    } finally {
      setBusyId("");
    }
  }
  async function remove(s: Schedule) {
    if (!window.confirm(`Delete schedule '${s.name}' from VM2 and system-srm?`))
      return;
    setBusyId(s.id);
    setError("");
    try {
      await deleteJson(`/schedules/${s.id}`);
      setMessage("Schedule deleted from system-srm and VM2.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete schedule failed");
    } finally {
      setBusyId("");
    }
  }
  return (
    <>
      <div className="mb-[25px] flex items-center justify-between max-[700px]:items-start max-[700px]:gap-3">
        <div>
          <p className="mb-2 text-[10px] font-bold tracking-[1.2px] text-[#6d8dc8]">AUTOMATION</p>
          <h1 className="mb-[7px] text-[25px] font-semibold tracking-[-0.6px] text-[#172235] max-[700px]:text-[21px]">Schedules</h1>
          <p className="m-0 text-xs text-[#8b97a8]">
            Create and synchronize recurring backup policies with VM2.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            className="cursor-pointer rounded-lg border border-[#d0d5dd] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#344054] disabled:cursor-not-allowed disabled:opacity-55"
            type="button"
            disabled={refreshing}
            onClick={() => void load()}
          >
            {refreshing ? "Refreshing..." : "Refresh"}
          </button>
          <button
            className="cursor-pointer rounded-lg border-0 bg-blue-600 px-[15px] py-[11px] text-xs font-semibold text-white shadow-[0_2px_4px_#2563eb20] disabled:cursor-not-allowed disabled:opacity-55"
            onClick={() => setShow((v) => !v)}
            disabled={!dbs.some((d) => d.hasCredentials)}
          >
            {show ? "Close form" : "+ Create schedule"}
          </button>
        </div>
      </div>
      {error && <div className="mb-[18px] rounded-lg border border-[#ffccc7] bg-[#fff1f0] px-[15px] py-3 text-xs text-[#a8071a]">{error}</div>}
      {message && <div className="mb-[18px] rounded-lg border border-[#f4dfb1] bg-[#fff7e6] px-[15px] py-3 text-xs text-[#946a16]">{message}</div>}
      {show && (
        <form className="mb-6 grid grid-cols-2 gap-x-5 gap-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm max-[640px]:grid-cols-1 max-[640px]:p-4" onSubmit={submit}>
          <h2 className="col-span-full mb-1 border-b border-slate-100 pb-3 text-xl font-semibold text-slate-900">Create schedule</h2>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            Schedule name
            <input
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            Database
            <select
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
              required
              value={form.databaseId}
              onChange={(e) => setForm({ ...form, databaseId: e.target.value })}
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
            Cron expression
            <input
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
              required
              value={form.cron}
              onChange={(e) => setForm({ ...form, cron: e.target.value })}
              placeholder="0 2 * * *"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            Backup type
            <select
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
              value={form.backupType}
              onChange={(e) => setForm({ ...form, backupType: e.target.value })}
            >
              {["FULL", "INCREMENTAL", "DIFFERENTIAL"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <p className="col-span-full m-0 text-xs text-[#8b97a8]">
            Cron uses five fields: minute hour day-of-month month day-of-week.
            The API saves the schedule and sends it to the configured VM2
            scheduler.
          </p>
          <div className="col-span-full mt-2 flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
            <button className="cursor-pointer rounded-lg border border-blue-600 bg-blue-600 px-[18px] py-[9px] text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60" disabled={busy || !form.databaseId}>
              {busy ? "Creating and syncing..." : "Create schedule"}
            </button>
            <button className="cursor-pointer rounded-lg border border-slate-300 bg-white px-[18px] py-[9px] text-sm font-medium text-slate-600 hover:bg-slate-100" type="button" onClick={() => setShow(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <section className="rounded-xl border border-[#e9edf3] bg-white shadow-[0_2px_5px_#1e293b04]">
        <div className="flex items-center justify-between border-b border-[#eef1f5] px-[21px] py-5">
          <h2 className="mb-1.5 text-sm font-semibold text-[#253247]">Schedules</h2>
          <span className="m-0 text-[11px] text-[#8b97a8]">{items.length} records</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left whitespace-nowrap">
            <thead>
              <tr>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">NAME</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">DATABASE</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">CRON</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">TYPE</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">STATE</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id}>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <b className="font-semibold text-[#2c394c]">{s.name}</b>
                  </td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">{s.database?.databaseName || s.databaseId}</td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <code className="font-mono text-[11px] text-[#5b687a]">{s.cron}</code>
                  </td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">{s.backupType}</td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">{s.enabled ? "Enabled" : "Disabled"}</td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <div className="flex items-center gap-3 whitespace-nowrap">
                      <button
                        className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent text-[11px] font-semibold text-[#3973dd] disabled:cursor-not-allowed disabled:opacity-55"
                        disabled={busyId === s.id}
                        onClick={() => void toggle(s)}
                      >
                        {busyId === s.id
                          ? "Working..."
                          : s.enabled
                            ? "Disable"
                            : "Enable"}
                      </button>
                      <button
                        className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent text-[11px] font-semibold text-red-600 disabled:cursor-not-allowed disabled:opacity-55"
                        disabled={busyId === s.id}
                        onClick={() => void remove(s)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!items.length && !error && (
            <div className="flex flex-col items-center p-[35px] text-center text-xs text-[#9aa5b4]">
              <CalendarClock size={28} />
              <p>No schedules configured.</p>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
