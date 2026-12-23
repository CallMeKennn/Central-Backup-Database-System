import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { getJson, postJson, patchJson, deleteJson } from "../services/api";
import { statusStyle } from "../status-style";

enum DB_STATUS {
  UNKNOWN = "UNKNOWN",
  UP = "UP",
  DOWN = "DOWN",
}

type Db = {
  id: string;
  name: string;
  project: string;
  environment: string;
  engine: string;
  host: string;
  port: number;
  databaseName: string;
  runtime: string;
  status: DB_STATUS;
  hasCredentials?: boolean;
  secretRef?: string | null;
};
type Mode = "FORM" | "URI";
const blank = {
  name: "",
  project: "",
  environment: "UAT",
  engine: "POSTGRESQL",
  host: "",
  port: "5432",
  databaseName: "",
  runtime: "CONTAINER",
  username: "",
  password: "",
  connectionString: "",
  secretRef: "",
};
const defaultPort: Record<string, string> = {
  POSTGRESQL: "5432",
  MYSQL: "3306",
  MONGODB: "27017",
};
export function Databases({ initialSearch = "" }: { initialSearch?: string }) {
  const [items, setItems] = useState<Db[]>([]);
  const [form, setForm] = useState(blank);
  const [mode, setMode] = useState<Mode>("FORM");
  const [show, setShow] = useState(false);
  const [editingId, setEditingId] = useState("");
  const [updateConnection, setUpdateConnection] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  async function load() {
    setBusyId("refresh");
    try {
      setItems(await getJson<Db[]>("/databases"));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load databases");
    } finally {
      setBusyId("");
    }
  }
  useEffect(() => {
    void load();
  }, []);
  useEffect(() => {
    setQuery(initialSearch);
  }, [initialSearch]);
  function changeEngine(engine: string) {
    setForm((v) => ({ ...v, engine, port: defaultPort[engine] ?? "5432" }));
  }
  function closeForm() {
    setShow(false);
    setEditingId("");
    setUpdateConnection(false);
    setMode("FORM");
    setForm(blank);
  }
  function editDatabase(db: Db) {
    setForm({
      ...blank,
      name: db.name,
      project: db.project,
      environment: db.environment,
      engine: db.engine,
      host: db.host,
      port: String(db.port),
      databaseName: db.databaseName,
      runtime: db.runtime,
      secretRef: db.secretRef ?? "",
    });
    setEditingId(db.id);
    setUpdateConnection(false);
    setMode("FORM");
    setShow(true);
    setError("");
    setMessage("");
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const common = {
        name: form.name,
        project: form.project,
        environment: form.environment,
        engine: form.engine,
        runtime: form.runtime,
        secretRef: form.secretRef,
      };
      const includeConnection = !editingId || updateConnection;
      const payload = {
        ...common,
        ...(includeConnection
          ? mode === "URI"
            ? {
                connectionMode: "URI",
                connectionString: form.connectionString,
              }
            : {
                connectionMode: "FORM",
                host: form.host,
                port: Number(form.port),
                databaseName: form.databaseName,
                username: form.username,
                password: form.password,
              }
          : {}),
      };
      if (editingId) {
        await patchJson<Db>(`/databases/${editingId}`, payload);
        setMessage("Database details updated.");
      } else {
        await postJson<Db>("/databases", payload);
        setMessage("Database registered with encrypted credentials.");
      }
      closeForm();
      await load();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : editingId
            ? "Update database failed"
            : "Create database failed",
      );
    } finally {
      setBusy(false);
    }
  }
  async function test(id: string) {
    setBusyId(id);
    setError("");
    setMessage("Testing database authentication...");
    try {
      const r = await postJson<{ reachable: boolean; message: string }>(
        `/databases/${id}/test-connection`,
        {},
      );
      setMessage(r.message);
      await load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Database connection test failed",
      );
    } finally {
      setBusyId("");
    }
  }
  async function remove(d: Db) {
    if (
      !window.confirm(
        `Delete database registration '${d.databaseName}'? Databases with backup job history cannot be deleted.`,
      )
    )
      return;
    setBusyId(d.id);
    setError("");
    try {
      await deleteJson(`/databases/${d.id}`);
      setMessage("Database registration deleted.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setBusyId("");
    }
  }
  const filtered = items.filter((d) =>
    [d.name, d.project, d.environment, d.engine, d.host, d.databaseName].some(
      (v) => v.toLowerCase().includes(query.toLowerCase()),
    ),
  );
  return (
    <>
      <div className="mb-[25px] flex items-center justify-between max-[700px]:items-start max-[700px]:gap-3">
        <div>
          <p className="mb-2 text-[10px] font-bold tracking-[1.2px] text-[#6d8dc8]">DANH MỤC</p>
          <h1 className="mb-[7px] text-[25px] font-semibold tracking-[-0.6px] text-[#172235] max-[700px]:text-[21px]">Cơ sở dữ liệu</h1>
          <p className="m-0 text-xs text-[#8b97a8]">
            Manage database instances and authenticated connection status.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            className="cursor-pointer rounded-lg border border-[#d0d5dd] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#344054] disabled:cursor-not-allowed disabled:opacity-55"
            disabled={busyId === "refresh"}
            onClick={() => void load()}
          >
            {busyId === "refresh" ? "Refreshing..." : "Refresh"}
          </button>
          <button
            className="cursor-pointer rounded-lg border-0 bg-blue-600 px-[15px] py-[11px] text-xs font-semibold text-white shadow-[0_2px_4px_#2563eb20]"
            onClick={() => {
              if (show) closeForm();
              else {
                setForm(blank);
                setEditingId("");
                setUpdateConnection(false);
                setMode("FORM");
                setShow(true);
              }
            }}
          >
            {show ? "Close form" : "+ Add database"}
          </button>
        </div>
      </div>
      {error && <div className="mb-[18px] rounded-lg border border-[#ffccc7] bg-[#fff1f0] px-[15px] py-3 text-xs text-[#a8071a]">{error}</div>}
      {message && <div className="mb-[18px] rounded-lg border border-[#f4dfb1] bg-[#fff7e6] px-[15px] py-3 text-xs text-[#946a16]">{message}</div>}
      {show && (
        <form className="mb-6 grid grid-cols-2 gap-x-5 gap-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm max-[640px]:grid-cols-1 max-[640px]:p-4" onSubmit={submit}>
          <h2 className="col-span-full mb-1 border-b border-slate-100 pb-3 text-xl font-semibold text-slate-900">
            {editingId ? "Edit database" : "Register database"}
          </h2>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            Display name
            <input
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            Project
            <input
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
              required
              value={form.project}
              onChange={(e) => setForm({ ...form, project: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            Environment
            <select
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
              value={form.environment}
              onChange={(e) =>
                setForm({ ...form, environment: e.target.value })
              }
            >
              {["PROD", "UAT", "STAGING", "DEV"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            Engine
            <select
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15 disabled:cursor-not-allowed disabled:opacity-60"
              value={form.engine}
              disabled={Boolean(editingId && !updateConnection)}
              onChange={(e) => changeEngine(e.target.value)}
            >
              {["POSTGRESQL", "MYSQL", "MONGODB"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            Runtime
            <select
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
              value={form.runtime}
              onChange={(e) => setForm({ ...form, runtime: e.target.value })}
            >
              {["SYSTEMD", "CONTAINER"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          {editingId && (
            <label className="col-span-full text-sm font-medium text-slate-700">
              <span className="flex items-center gap-2">
                <input
                  className="size-4 accent-blue-600"
                  type="checkbox"
                  checked={updateConnection}
                  onChange={(e) => setUpdateConnection(e.target.checked)}
                />{" "}
                Update connection details and credentials
              </span>
            </label>
          )}
          {(!editingId || updateConnection) && (
            <>
              <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
                Connection method
                <select
                  className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as Mode)}
                >
                  <option value="FORM">Form inputs</option>
                  <option value="URI">Connection string</option>
                </select>
              </label>
              {mode === "URI" ? (
                <label className="col-span-full flex flex-col gap-1.5 text-sm font-medium text-slate-700">
                  Connection string
                  <input
                    className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
                    required
                    type="password"
                    autoComplete="new-password"
                    value={form.connectionString}
                    onChange={(e) =>
                      setForm({ ...form, connectionString: e.target.value })
                    }
                    placeholder={
                      form.engine === "POSTGRESQL"
                        ? "postgresql://user:password@host:5432/database"
                        : form.engine === "MYSQL"
                          ? "mysql://user:password@host:3306/database"
                          : "mongodb://user:password@host:27017/database"
                    }
                  />
                  <small className="text-[11px] font-normal leading-relaxed text-[#667085]">
                    Connection string is encrypted before it is saved. It will
                    not be returned by the API.
                  </small>
                </label>
              ) : (
                <>
                  <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
                    Host / IP
                    <input
                      className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
                      required
                      value={form.host}
                      onChange={(e) =>
                        setForm({ ...form, host: e.target.value })
                      }
                      placeholder="172.16.1.x or hostname"
                    />
                  </label>
                  <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
                    Port
                    <input
                      className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
                      required
                      type="number"
                      min="1"
                      max="65535"
                      value={form.port}
                      onChange={(e) =>
                        setForm({ ...form, port: e.target.value })
                      }
                    />
                  </label>
                  <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
                    Database / instance name
                    <input
                      className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
                      required
                      value={form.databaseName}
                      onChange={(e) =>
                        setForm({ ...form, databaseName: e.target.value })
                      }
                    />
                  </label>
                  <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-700">
                    Username
                    <input
                      className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
                      autoComplete="username"
                      value={form.username}
                      onChange={(e) =>
                        setForm({ ...form, username: e.target.value })
                      }
                    />
                  </label>
                  <label className="col-span-full flex flex-col gap-1.5 text-sm font-medium text-slate-700">
                    Password
                    <input
                      className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
                      type="password"
                      autoComplete="new-password"
                      value={form.password}
                      onChange={(e) =>
                        setForm({ ...form, password: e.target.value })
                      }
                    />
                    <small className="text-[11px] font-normal leading-relaxed text-[#667085]">
                      Password is encrypted using AES-256-GCM before saving.
                      Configure CREDENTIAL_ENCRYPTION_KEY in backend
                      environment.
                      {editingId &&
                        " Leave username and password blank to keep the saved credentials."}
                    </small>
                  </label>
                </>
              )}
            </>
          )}
          <label className="col-span-full flex flex-col gap-1.5 text-sm font-medium text-slate-700">
            Credential reference (optional)
            <input
              className="box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-[9px] text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-blue-600/15"
              value={form.secretRef}
              onChange={(e) => setForm({ ...form, secretRef: e.target.value })}
              placeholder="External secret reference, if used"
            />
          </label>
          <div className="col-span-full mt-2 flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
            <button className="cursor-pointer rounded-lg border border-blue-600 bg-blue-600 px-[18px] py-[9px] text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60" disabled={busy}>
              {busy
                ? "Saving..."
                : editingId
                  ? "Save changes"
                  : "Register database"}
            </button>
            <button className="cursor-pointer rounded-lg border border-slate-300 bg-white px-[18px] py-[9px] text-sm font-medium text-slate-600 hover:bg-slate-100" type="button" onClick={closeForm}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <section className="rounded-xl border border-[#e9edf3] bg-white shadow-[0_2px_5px_#1e293b04]">
        <div className="flex items-center justify-between border-b border-[#eef1f5] px-[21px] py-5">
          <h2 className="mb-1.5 text-sm font-semibold text-[#253247]">Database inventory</h2>
          <span className="m-0 text-[11px] text-[#8b97a8]">{filtered.length} records</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left whitespace-nowrap">
            <thead>
              <tr>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">DATABASE</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">PROJECT</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">ENV</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">ENGINE</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">ENDPOINT</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">STATUS</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((d) => (
                <tr key={d.id}>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <b className="font-semibold text-[#2c394c]">{d.databaseName}</b>
                    <small className="mt-1 block text-[10px] text-[#9aa5b4]">{d.name}</small>
                  </td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">{d.project}</td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <span className="rounded-[5px] bg-[#f0f5ff] px-[7px] py-1 text-[9px] font-bold text-[#5278bd]">{d.environment}</span>
                  </td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">{d.engine}</td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    {d.host}:{d.port}
                  </td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <span className={`inline-flex items-center gap-1.5 text-[10px] font-semibold ${statusStyle(d.status).text}`}>
                      <i className={`size-1.5 rounded-full ${statusStyle(d.status).dot}`} /> {d.status}
                    </span>
                  </td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <div className="flex items-center gap-3 whitespace-nowrap">
                      <button
                        className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent text-[11px] font-semibold text-[#3973dd] disabled:cursor-not-allowed disabled:opacity-55"
                        disabled={busyId === d.id}
                        onClick={() => editDatabase(d)}
                      >
                        Edit
                      </button>
                      <button
                        className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent text-[11px] font-semibold text-[#3973dd] disabled:cursor-not-allowed disabled:opacity-55"
                        disabled={busyId === d.id || !d.hasCredentials}
                        onClick={() => void test(d.id)}
                      >
                        {busyId === d.id ? "Testing..." : "Test connect"}
                      </button>
                      <button
                        className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent text-[11px] font-semibold text-red-600 disabled:cursor-not-allowed disabled:opacity-55"
                        disabled={busyId === d.id}
                        onClick={() => void remove(d)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!filtered.length && !error && (
            <div className="p-[35px] text-center text-xs text-[#9aa5b4]">
              {query
                ? "No database matches your search."
                : "No databases registered. Select “Add database” to create the first record."}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
