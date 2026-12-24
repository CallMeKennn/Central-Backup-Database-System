import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { deleteJson, getJson, patchJson, postJson, putJson } from "../services/api";

type Tab = "Storage" | "Workers" | "Policies";
type Env = "UAT" | "PROD";
type ModalState =
  | { type: "storage"; row: any }
  | { type: "worker"; row: any }
  | { type: "policy"; row: any }
  | { type: "weekly"; row: any }
  | { type: "estimate"; row: any }
  | null;

const dayOptions = [
  ["MON", "Thứ 2"],
  ["TUE", "Thứ 3"],
  ["WED", "Thứ 4"],
  ["THU", "Thứ 5"],
  ["FRI", "Thứ 6"],
  ["SAT", "Thứ 7"],
  ["SUN", "Chủ nhật"],
] as const;

const primaryButton =
  "cursor-pointer rounded-lg border border-blue-700 bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700";
const editButton =
  "cursor-pointer rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100";
const toggleButton =
  "cursor-pointer rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100";
const syncButton =
  "cursor-pointer rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-xs font-semibold text-violet-700 hover:bg-violet-100";
const deleteButton =
  "cursor-pointer rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100";
const secondaryButton =
  "cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50";
const inputClass =
  "box-border w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none";

function normalizeTime(value: FormDataEntryValue | null, fallback: string) {
  if (typeof value !== "string" || value.trim() === "") return fallback;
  return value;
}

function timeToMinutes(time: string) {
  const [hours, minutes] = String(time || "00:00").split(":").map(Number);
  return hours * 60 + minutes;
}

function rangesOverlap(startA: number, endA: number, startB: number, endB: number) {
  if (startA <= endA) {
    return startB <= endB
      ? startA < endB && startB < endA
      : startA < endB || startB < endA;
  }
  return startA < endB || startB < endA;
}

function backupRangeWarning(startTime: string, endTime: string) {
  const start = timeToMinutes(startTime);
  const end = timeToMinutes(endTime);
  const overlaps = rangesOverlap(start, end, 7 * 60 + 30, 17 * 60 + 30);
  return overlaps
    ? "Khoảng backup giao với khung giờ 07:30–17:30. Backup có thể ảnh hưởng giờ làm việc."
    : "";
}

function scheduleOrderError({ sameDay, planStart, planEnd, report, reminder, backupStart, reminderEnabled }: {
  sameDay: boolean;
  planStart: string;
  planEnd: string;
  report: string;
  reminder: string;
  backupStart: string;
  reminderEnabled: boolean;
}) {
  const start = timeToMinutes(planStart);
  const end = timeToMinutes(planEnd);
  const reportMinutes = timeToMinutes(report);
  const reminderMinutes = timeToMinutes(reminder);
  const backupMinutes = timeToMinutes(backupStart);
  if (start >= end || end > reportMinutes) return "Thứ tự phải là planStart < planEnd <= reportTime.";
  if (reminderEnabled && sameDay && (reportMinutes > reminderMinutes || reminderMinutes > backupMinutes)) {
    return "Chế độ cùng ngày yêu cầu reportTime <= reminderTime <= backupStartTime.";
  }
  if (reminderEnabled && !sameDay && reminderMinutes < start && reminderMinutes >= backupMinutes) {
    return "Ở chế độ D+1, reminderTime sau nửa đêm phải trước backupStartTime.";
  }
  return "";
}

function DatabaseMultiSelect({
  databases,
  value,
  onChange,
  placeholder = "Chọn Database",
}: {
  databases: any[];
  value: string[];
  onChange: (ids: string[]) => void;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = databases.filter((database) => value.includes(database.id));

  return (
    <div className="relative">
      <button
        type="button"
        className={`${inputClass} flex min-h-9 cursor-pointer items-center justify-between gap-2 text-left`}
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
      >
        <span className="flex flex-wrap gap-1">
          {selected.length ? (
            selected.map((database) => (
              <span
                key={database.id}
                className="rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[10px] font-semibold text-blue-700"
              >
                {database.databaseName}
              </span>
            ))
          ) : (
            <span className="text-slate-400">{placeholder}</span>
          )}
        </span>
        <span className="text-slate-500">{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="absolute z-20 mt-1 max-h-48 w-full overflow-y-auto rounded-lg border border-slate-300 bg-white p-2 shadow-lg">
          {databases.length ? (
            databases.map((database) => (
              <label
                key={database.id}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-xs hover:bg-slate-50"
              >
                <input
                  type="checkbox"
                  checked={value.includes(database.id)}
                  onChange={(event) => {
                    onChange(
                      event.target.checked
                        ? [...value, database.id]
                        : value.filter((id) => id !== database.id),
                    );
                  }}
                />
                <span>{database.databaseName}</span>
                <span className="ml-auto text-[10px] text-slate-400">
                  {database.engine}
                </span>
              </label>
            ))
          ) : (
            <p className="px-2 py-2 text-xs text-slate-400">
              Không có Database phù hợp với môi trường.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <h2 className="font-semibold text-slate-900">{title}</h2>
          <button type="button" className={secondaryButton} onClick={onClose}>Đóng</button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function Configuration() {
  const [tab, setTab] = useState<Tab>("Storage");
  const [selectedEnv, setSelectedEnv] = useState<Env>("UAT");
  const [targets, setTargets] = useState<any[]>([]);
  const [workers, setWorkers] = useState<any[]>([]);
  const [policies, setPolicies] = useState<any[]>([]);
  const [weeklyPolicies, setWeeklyPolicies] = useState<any[]>([]);
  const [estimates, setEstimates] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [databases, setDatabases] = useState<any[]>([]);
  const [policyDays, setPolicyDays] = useState<string[]>(["MON", "TUE", "WED", "THU", "FRI"]);
  const [policyDatabaseIds, setPolicyDatabaseIds] = useState<string[]>([]);
  const [policyName, setPolicyName] = useState("");
  const [reminderEnabled, setReminderEnabled] = useState(true);
  const [sundayFullBackup, setSundayFullBackup] = useState(true);
  const [backupStartTime, setBackupStartTime] = useState("23:00");
  const [backupEndTime, setBackupEndTime] = useState("07:00");
  const [sameDayExecution, setSameDayExecution] = useState(false);
  const [selectedPolicyId, setSelectedPolicyId] = useState("");
  const storageFormRef = useRef<HTMLFormElement>(null);
  const workerFormRef = useRef<HTMLFormElement>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function load() {
    try {
      const [storage, agent, policy, weekly, estimate, batch, dbRows] = await Promise.all([
        getJson<any[]>("/config/storage-targets"),
        getJson<any[]>("/config/workers"),
        getJson<any[]>("/config/schedule-policies"),
        getJson<any[]>("/config/weekly-policies"),
        getJson<any[]>("/config/backup-estimates"),
        getJson<any[]>("/config/backup-batches"),
        getJson<any[]>("/databases"),
      ]);
      setTargets(storage);
      setWorkers(agent);
      setPolicies(policy);
      setWeeklyPolicies(weekly);
      setEstimates(estimate);
      setBatches(batch);
      setDatabases(dbRows);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không thể tải cấu hình");
    }
  }

  useEffect(() => { void load(); }, []);

  function resetNotice() {
    setError("");
    setMessage("");
  }

  function normalizeTime(value: FormDataEntryValue | null, fallback: string) {
    if (typeof value !== "string" || value.trim() === "") return fallback;
    return value;
  }

  async function createTarget(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    resetNotice();
    const form = new FormData(e.currentTarget);
    const orderError = scheduleOrderError({
      sameDay: sameDayExecution,
      planStart: normalizeTime(form.get("planStartTime"), "08:30"),
      planEnd: normalizeTime(form.get("planEndTime"), "15:00"),
      report: normalizeTime(form.get("reportTime"), "16:00"),
      reminder: normalizeTime(form.get("reminderTime"), "23:00"),
      backupStart: backupStartTime,
      reminderEnabled,
    });
    if (orderError) {
      setError(orderError);
      return;
    }
    try {
      await postJson("/config/storage-targets", {
        code: form.get("code"),
        name: form.get("name"),
        environment: form.get("environment"),
        endpoint: form.get("endpoint"),
        port: Number(form.get("port")),
        useSsl: form.get("useSsl") === "on",
        bucket: form.get("bucket"),
        region: form.get("region") || "us-east-1",
        accessKey: form.get("accessKey"),
        secretKey: form.get("secretKey"),
        isActive: true,
      });
      setMessage("Đã tạo storage target.");
      storageFormRef.current?.reset();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Tạo storage target thất bại");
    }
  }

  async function createWorker(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    resetNotice();
    const form = new FormData(e.currentTarget);
    try {
      await postJson("/config/workers", {
        workerId: form.get("workerId"),
        name: form.get("name"),
        environment: form.get("environment"),
        storageTargetId: form.get("storageTargetId"),
        queueName: form.get("queueName"),
        routingKey: form.get("routingKey"),
        prefetch: Number(form.get("prefetch") || 1),
        isEnabled: true,
      });
      setMessage("Đã tạo worker agent.");
      workerFormRef.current?.reset();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Tạo worker thất bại");
    }
  }

  async function createPolicy(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    resetNotice();
    const overlapWarning = backupRangeWarning(backupStartTime, backupEndTime);
    if (
      overlapWarning &&
      !window.confirm(`${overlapWarning}\nBạn có chắc chắn muốn lưu chính sách này?`)
    ) {
      return;
    }
    if (policyDatabaseIds.length === 0) {
      setError("Vui lòng chọn ít nhất một Database.");
      return;
    }
    if (policyDays.length === 0) {
      setError("Vui lòng chọn ít nhất một ngày Incremental.");
      return;
    }
    const form = new FormData(e.currentTarget);
    try {
      await postJson("/config/schedule-policies", {
        name: policyName,
        environment: form.get("environment"),
        databaseIds: policyDatabaseIds,
        incrementalDays: policyDays,
        mondaySkipIncremental: sundayFullBackup,
        planStartTime: normalizeTime(form.get("planStartTime"), "08:30"),
        planEndTime: normalizeTime(form.get("planEndTime"), "15:00"),
        reportTime: normalizeTime(form.get("reportTime"), "16:00"),
        saturdayPlanEndTime: sundayFullBackup
          ? normalizeTime(form.get("saturdayPlanEndTime"), "10:00")
          : "10:00",
        saturdayReportTime: sundayFullBackup
          ? normalizeTime(form.get("saturdayReportTime"), "11:00")
          : "11:00",
        reminderEnabled,
        reminderTime: reminderEnabled
          ? normalizeTime(form.get("reminderTime"), "23:00")
          : "23:00",
        weekdayExecutionEnd: normalizeTime(backupEndTime, "07:00"),
        backupStartTime: normalizeTime(backupStartTime, "23:00"),
        backupEndTime: normalizeTime(backupEndTime, "07:00"),
        sameDayExecution,
        sundayFullBackup,
        sundayFullDayWindow: true,
        timezone: "Asia/Ho_Chi_Minh",
        isEnabled: true,
      });
      setMessage("Đã tạo chính sách lịch.");
      setPolicyName("");
      setPolicyDays(["MON", "TUE", "WED", "THU", "FRI"]);
      setPolicyDatabaseIds([]);
      setReminderEnabled(true);
      setSundayFullBackup(true);
      setBackupStartTime("23:00");
      setBackupEndTime("07:00");
      setSameDayExecution(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Tạo chính sách lịch thất bại");
    }
  }

  async function syncWeeklyPolicy(environment: Env) {
    resetNotice();
    try {
      await postJson(`/config/weekly-policies/${environment}/sync-schedule-policies`, {});
      setMessage(`Đã đồng bộ lịch tuần sang chính sách ${environment}.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Đồng bộ lịch tuần thất bại");
    }
  }

  async function toggleMonday(row: any) {
    resetNotice();
    try {
      await putJson(`/config/weekly-policies/${row.environment}`, {
        ...row,
        timezone: row.timezone || "Asia/Ho_Chi_Minh",
        mondaySkipIncremental: !row.mondaySkipIncremental,
      });
      setMessage("Đã cập nhật chế độ bỏ Incremental Thứ 2.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cập nhật chính sách thất bại");
    }
  }

  const weeklyPolicy = weeklyPolicies.find((row) => row.environment === selectedEnv);
  const envPolicies = policies.filter((row) => row.environment === selectedEnv);

  function policyMatch(row: any) {
    if (!weeklyPolicy) return false;
    const active = Array.isArray(row.activeDays) ? row.activeDays : [];
    const expected =
      row.componentType === "PLANNER"
        ? ["MON", "TUE", "WED", "THU", "FRI", "SAT"]
        : ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
    const expectedStart =
      row.componentType === "PLANNER"
        ? weeklyPolicy.planStartTime
        : weeklyPolicy.executionStartTime;
    const expectedEnd =
      row.componentType === "PLANNER"
        ? weeklyPolicy.planEndTime
        : weeklyPolicy.sundayExecutionEnd;
    return (
      row.startTime === expectedStart &&
      row.endTime === expectedEnd &&
      expected.every((day) => active.includes(day)) &&
      active.every((day: string) => expected.includes(day))
    );
  }

  return (
    <>
      <div className="mb-6 flex items-end justify-between gap-4 max-[700px]:flex-col max-[700px]:items-start">
        <div>
          <p className="mb-2 text-[10px] font-bold tracking-[1.2px] text-[#6d8dc8]">CẤU HÌNH TẬP TRUNG</p>
          <h1 className="mb-2 text-[25px] font-semibold text-[#172235]">Cấu hình hệ thống</h1>
          <p className="text-xs text-[#8b97a8]">Quản lý storage, worker, chính sách lịch và batch backup.</p>
        </div>
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          Môi trường
          <select
            className={inputClass}
            value={selectedEnv}
            onChange={(e) => setSelectedEnv(e.target.value as Env)}
          >
            <option value="UAT">UAT</option>
            <option value="PROD">PROD</option>
          </select>
        </label>
      </div>

      {error && <div className="mb-4 rounded-lg border border-[#ffccc7] bg-[#fff1f0] px-4 py-3 text-xs text-[#a8071a]">{error}</div>}
      {message && <div className="mb-4 rounded-lg border border-[#b7eb8f] bg-[#f6ffed] px-4 py-3 text-xs text-[#389e0d]">{message}</div>}

      <div className="mb-4 flex gap-2">
        {(["Storage", "Workers", "Policies"] as Tab[]).map((item) => (
          <button
            key={item}
            type="button"
            className={`cursor-pointer rounded-lg border px-3 py-2 text-xs font-semibold ${
              tab === item
                ? "border-blue-700 bg-blue-600 text-white"
                : "border-slate-200 bg-white text-slate-600"
            }`}
            onClick={() => { resetNotice(); setTab(item); }}
          >
            {{ Storage: "Kho lưu trữ", Workers: "Worker", Policies: "Chính sách" }[item]}
          </button>
        ))}
      </div>

      {tab === "Storage" && (
        <section className="grid gap-5 lg:grid-cols-[360px_1fr]">
          <form ref={storageFormRef} onSubmit={createTarget} className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-semibold">Tạo storage target</h2>
            <input name="code" required placeholder="Mã storage" className={inputClass} />
            <input name="name" required placeholder="Tên storage" className={inputClass} />
            <input name="endpoint" required placeholder="Endpoint" className={inputClass} />
            <input name="port" required type="number" min="1" max="65535" defaultValue="9000" className={inputClass} />
            <input name="bucket" required placeholder="Bucket" className={inputClass} />
            <input name="region" placeholder="Region" defaultValue="us-east-1" className={inputClass} />
            <input name="accessKey" required placeholder="Access key" className={inputClass} />
            <input name="secretKey" required type="password" placeholder="Secret key" className={inputClass} />
            <select name="environment" required className={inputClass}><option>UAT</option><option>PROD</option></select>
            <label className="text-xs"><input name="useSsl" type="checkbox" defaultChecked /> Bật SSL</label>
            <button type="submit" className={primaryButton}>Tạo mới</button>
          </form>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead><tr>{["Mã","Môi trường","Endpoint","Bucket","Secret","Thao tác"].map((h)=><th key={h} className="px-3 py-3">{h}</th>)}</tr></thead>
              <tbody>{targets.map((row)=><tr key={row.id} className="border-t">
                <td className="px-3 py-3">{row.code}</td><td className="px-3 py-3">{row.environment}</td>
                <td className="px-3 py-3">{row.endpoint}:{row.port}</td><td className="px-3 py-3">{row.bucket}</td>
                <td className="px-3 py-3">{row.accessKeyConfigured && row.secretKeyConfigured ? "Đã cấu hình" : "Thiếu"}</td>
                <td className="px-3 py-3 whitespace-nowrap">
                  <button type="button" className={`${editButton} mr-2`} onClick={() => setModal({ type: "storage", row })}>Sửa</button>
                  <button type="button" className={deleteButton} onClick={async()=>{resetNotice();try{await deleteJson(`/config/storage-targets/${row.id}`);setMessage("Đã xóa storage target.");await load();}catch(e){setError(String(e));}}}>Xóa</button>
                </td>
              </tr>)}</tbody>
            </table>
          </div>
        </section>
      )}

      {tab === "Workers" && (
        <section className="grid gap-5 lg:grid-cols-[360px_1fr]">
          <form ref={workerFormRef} onSubmit={createWorker} className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-semibold">Tạo worker agent</h2>
            <input name="workerId" required placeholder="Worker ID" className={inputClass} />
            <input name="name" required placeholder="Tên worker" className={inputClass} />
            <select name="environment" required className={inputClass}><option>UAT</option><option>PROD</option></select>
            <select name="storageTargetId" required className={inputClass}><option value="">Chọn storage target</option>{targets.map((target)=><option key={target.id} value={target.id}>{target.code} · {target.environment}</option>)}</select>
            <input name="queueName" required placeholder="Tên queue" className={inputClass} />
            <input name="routingKey" required placeholder="Routing key" className={inputClass} />
            <input name="prefetch" required type="number" min="1" max="100" defaultValue="1" className={inputClass} />
            <button type="submit" className={primaryButton}>Tạo mới</button>
          </form>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead><tr>{["Worker","Môi trường","Storage","Prefetch","Phiên bản","Thao tác"].map((h)=><th key={h} className="px-3 py-3">{h}</th>)}</tr></thead>
              <tbody>{workers.map((row)=><tr key={row.id} className="border-t">
                <td className="px-3 py-3">{row.workerId}</td><td className="px-3 py-3">{row.environment}</td>
                <td className="px-3 py-3">{row.storageTarget?.code}</td><td className="px-3 py-3">{row.prefetch}</td><td className="px-3 py-3">{row.configVersion}</td>
                <td className="px-3 py-3 whitespace-nowrap">
                  <button type="button" className={`${editButton} mr-2`} onClick={() => setModal({ type: "worker", row })}>Sửa</button>
                  <button type="button" className={`${toggleButton} mr-2`} onClick={async()=>{resetNotice();try{await patchJson(`/config/workers/${row.id}`,{isEnabled:!row.isEnabled});setMessage(row.isEnabled?"Đã tắt worker.":"Đã bật worker.");await load();}catch(e){setError(String(e));}}}>{row.isEnabled?"Tắt":"Bật"}</button>
                  <button type="button" className={deleteButton} onClick={async()=>{resetNotice();try{await deleteJson(`/config/workers/${row.id}`);setMessage("Đã xóa worker.");await load();}catch(e){setError(String(e));}}}>Xóa</button>
                </td>
              </tr>)}</tbody>
            </table>
          </div>
        </section>
      )}

      {tab === "Policies" && (
        <section className="grid gap-5">
          <section className="grid gap-5 lg:grid-cols-[420px_1fr]">
            <form onSubmit={createPolicy} className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="font-semibold">Tạo chính sách</h2>
              <label className="grid gap-1 text-xs font-medium text-slate-700">
                Tên chính sách
                <input name="name" required value={policyName} onChange={(e) => setPolicyName(e.target.value)} placeholder="Ví dụ: Chính sách backup hệ thống chính" className={inputClass} />
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-700">
                Môi trường
                <select name="environment" required value={selectedEnv} onChange={(e) => { setSelectedEnv(e.target.value as Env); setPolicyDatabaseIds([]); }} className={inputClass}><option>UAT</option><option>PROD</option></select>
              </label>
              <div>
                <b className="mb-2 block text-xs">Database áp dụng</b>
                <DatabaseMultiSelect
                  databases={databases
                    .filter((db) => db.environment === selectedEnv)
                    .filter((db) =>
                      !policies.some((policy) =>
                        policy.environment === selectedEnv &&
                        policy.databaseLinks?.some((link: any) => link.databaseId === db.id),
                      ) || policyDatabaseIds.includes(db.id),
                    )}
                  value={policyDatabaseIds}
                  onChange={setPolicyDatabaseIds}
                  placeholder="Chọn Database áp dụng"
                />
              </div>
              <div>
                <b className="mb-2 block text-xs">Ngày backup trong tuần (Incremental)</b>
                <div className="grid grid-cols-2 gap-2">
                {dayOptions.filter(([day]) => day !== "SUN").map(([day, label]) => (
                  <label key={day} className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      disabled={day === "MON" && sundayFullBackup}
                      checked={day === "MON" && sundayFullBackup ? false : policyDays.includes(day)}
                      onChange={(e) => setPolicyDays((current) => e.target.checked ? [...current, day] : current.filter((item) => item !== day))}
                    />
                    {label}
                  </label>
                ))}
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs">
                <input
                  name="sundayFullBackup"
                  type="checkbox"
                  checked={sundayFullBackup}
                  onChange={(e) => {
                    setSundayFullBackup(e.target.checked);
                    if (e.target.checked) {
                      setPolicyDays((current) => current.filter((day) => day !== "MON"));
                    }
                  }}
                />
                Backup Full Chủ nhật
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input
                  name="sameDayExecution"
                  type="checkbox"
                  checked={sameDayExecution}
                  onChange={(e) => setSameDayExecution(e.target.checked)}
                />
                Chạy backup cùng ngày lập plan (D); bỏ chọn để chạy D+1
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input
                  name="reminderEnabled"
                  type="checkbox"
                  checked={reminderEnabled}
                  onChange={(e) => setReminderEnabled(e.target.checked)}
                />
                Bật nhắc trước backup
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="grid gap-1 text-xs font-medium text-slate-700">
                  Bắt đầu lập kế hoạch
                  <input name="planStartTime" required type="time" defaultValue="08:30" className={inputClass} />
                </label>
                <label className="grid gap-1 text-xs font-medium text-slate-700">
                  Kết thúc lập kế hoạch
                  <input name="planEndTime" required type="time" defaultValue="15:00" className={inputClass} />
                </label>
                <label className="grid gap-1 text-xs font-medium text-slate-700">
                  Gửi plan ngày thường
                  <input name="reportTime" required type="time" defaultValue="16:00" className={inputClass} />
                </label>
                {sundayFullBackup && (
                  <label className="grid gap-1 text-xs font-medium text-slate-700">
                    Thời gian lập kế hoạch Thứ 7
                    <input name="saturdayPlanEndTime" required type="time" defaultValue="10:00" className={inputClass} />
                  </label>
                )}
                {sundayFullBackup && (
                  <label className="grid gap-1 text-xs font-medium text-slate-700">
                    Gửi plan Thứ 7
                    <input name="saturdayReportTime" required type="time" defaultValue="11:00" className={inputClass} />
                  </label>
                )}
                {reminderEnabled && (
                  <label className="grid gap-1 text-xs font-medium text-slate-700">
                    Nhắc trước backup
                    <input name="reminderTime" required type="time" defaultValue="23:00" className={inputClass} />
                  </label>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="grid gap-1 text-xs font-medium text-slate-700">
                  Giờ bắt đầu backup
                  <input
                    name="backupStartTime"
                    required
                    type="time"
                    value={backupStartTime}
                    onChange={(e) => setBackupStartTime(e.target.value)}
                    className={inputClass}
                  />
                </label>
                <label className="grid gap-1 text-xs font-medium text-slate-700">
                  Giờ kết thúc backup
                  <input
                    name="backupEndTime"
                    required
                    type="time"
                    value={backupEndTime}
                    onChange={(e) => setBackupEndTime(e.target.value)}
                    className={inputClass}
                  />
                </label>
              </div>
              {backupRangeWarning(backupStartTime, backupEndTime) && (
                <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                  <span aria-hidden="true">⚠</span>
                  <span>{backupRangeWarning(backupStartTime, backupEndTime)}</span>
                </div>
              )}
              <button type="submit" className={primaryButton}>Tạo chính sách</button>
            </form>
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead><tr>{["Tên chính sách","Môi trường","Database","Ngày Incremental","Khung kế hoạch","Gửi plan","Nhắc trước backup","Khoảng backup","Trạng thái","Thao tác"].map((h)=><th key={h} className="px-3 py-3 whitespace-nowrap">{h}</th>)}</tr></thead>
                <tbody>{envPolicies.map((row)=><tr key={row.id} className="border-t">
                  <td className="px-3 py-3">{row.name}</td>
                  <td className="px-3 py-3">{row.environment}</td>
                  <td className="px-3 py-3">{row.databaseLinks?.map((link:any)=>link.database?.databaseName).join(", ") || "-"}</td>
                  <td className="px-3 py-3">{row.activeDays?.join(", ")}</td>
                  <td className="px-3 py-3 whitespace-nowrap">{row.planStartTime}-{row.planEndTime}</td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    {row.reportTime || "16:00"}
                    <span className="block text-[10px] text-slate-400">Thứ 7: {row.saturdayReportTime || "11:00"}</span>
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap">{row.reminderEnabled ? (row.reminderTime || "23:00") : "Tắt"}</td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    {row.backupStartTime || "23:00"}–{row.backupEndTime || row.weekdayExecutionEnd || "07:00"}
                  </td>
                  <td className="px-3 py-3">{row.isEnabled ? "Đang bật" : "Đang tắt"}</td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    <button type="button" className={`${editButton} mr-2`} onClick={() => setModal({ type: "policy", row })}>Sửa</button>
                    <button type="button" className={deleteButton} onClick={async()=>{resetNotice();try{await deleteJson(`/config/schedule-policies/${row.id}`);setMessage("Đã xóa chính sách.");await load();}catch(e){setError(String(e));}}}>Xóa</button>
                  </td>
                </tr>)}</tbody>
              </table>
            </div>
          </section>
        </section>
      )}

      {(tab as string) === "Weekly" && (
        <section className="grid gap-5">
          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <label className="text-xs font-semibold text-slate-700">Chọn chính sách / lịch tuần</label>
            <select className={inputClass} value={selectedPolicyId} onChange={(e) => setSelectedPolicyId(e.target.value)}>
              <option value="">Chọn chính sách</option>
              {envPolicies.map((row) => <option key={row.id} value={row.id}>{row.name} — {row.environment}</option>)}
            </select>
          </div>
          {(() => {
            const policy = envPolicies.find((row) => row.id === selectedPolicyId);
            if (!policy) return <div className="rounded-xl border border-slate-200 bg-white p-5 text-xs text-slate-500">Vui lòng chọn một chính sách.</div>;
            const policyDbIds = policy.databaseLinks?.map((link:any) => link.databaseId) || [];
            const policyBatches = batches.filter((row) => row.policyId === policy.id);
            const policyEstimates = estimates.filter((row) => policyDbIds.includes(row.databaseId));
            return (
              <>
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="font-semibold">Thông tin lịch tuần — {policy.name}</h2>
                    <button type="button" className={editButton} onClick={() => setModal({ type: "policy", row: policy })}>Sửa chính sách</button>
                  </div>
                  <div className="grid gap-2 text-xs text-slate-600 md:grid-cols-3">
                    <span>Lập kế hoạch: <b>{policy.planStartTime}-{policy.planEndTime}</b></span>
                    <span>Báo cáo thường: <b>{policy.reportTime}</b></span>
                    <span>Báo cáo Thứ 7: <b>{policy.saturdayReportTime}</b></span>
                    <span>Nhắc trước: <b>{policy.reminderEnabled ? policy.reminderTime : "Tắt"}</b></span>
                    <span>Khoảng backup: <b>{policy.backupStartTime || "23:00"}–{policy.backupEndTime || policy.weekdayExecutionEnd || "07:00"}</b></span>
                    <span>Full Chủ nhật: <b>{policy.sundayFullBackup ? "Có" : "Không"}</b></span>
                    <span>Cả ngày Chủ nhật: <b>{policy.sundayFullDayWindow ? "Có" : "Không"}</b></span>
                    <span>Ngày Incremental: <b>{policy.activeDays?.join(", ")}</b></span>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <div className="border-b border-slate-100 px-5 py-4"><h2 className="font-semibold">Bảng ước lượng thời gian</h2></div>
                  <table className="w-full text-left text-xs">
                    <thead><tr>{["Database","Môi trường","Loại","Backup","Ngày backup","Verify","Nguồn","Thao tác"].map((h)=><th key={h} className="px-3 py-3">{h}</th>)}</tr></thead>
                    <tbody>{policyDbIds.flatMap((databaseId:any) => {
                      const db = databases.find((item) => item.id === databaseId);
                      const types = policy.sundayFullBackup ? ["INCREMENTAL","FULL"] : ["INCREMENTAL"];
                      return types.map((type) => {
                        const estimate = policyEstimates.find((item) => item.databaseId === databaseId && item.backupType === type);
                        return (
                          <tr key={`${databaseId}-${type}`} className="border-t">
                            <td className="px-3 py-3">{db?.databaseName || databaseId}</td>
                            <td className="px-3 py-3">{db?.environment || policy.environment}</td>
                            <td className="px-3 py-3">{type === "FULL" ? "Full" : "Incremental"}</td>
                            <td className="px-3 py-3">{estimate ? `${Math.round(estimate.backupDurationMs/60000)} phút` : "-"}</td>
                            <td className="px-3 py-3">Theo lịch tuần</td>
                            <td className="px-3 py-3">{estimate ? `${Math.round(estimate.verifyDurationMs/60000)} phút` : "-"}</td>
                            <td className="px-3 py-3">{estimate?.source || "Mặc định"}</td>
                            <td className="px-3 py-3"><button type="button" className={editButton} onClick={() => setModal({ type:"estimate", row: estimate || { databaseId, backupType:type, backupDurationMs:3600000, verifyDurationMs:300000, source:"DASHBOARD_OVERRIDE" } })}>Sửa</button></td>
                          </tr>
                        );
                      });
                    })}</tbody>
                  </table>
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <div className="border-b border-slate-100 px-5 py-4"><h2 className="font-semibold">Batch backup trong tuần</h2></div>
                  <table className="w-full text-left text-xs">
                    <thead><tr>{["Ngày chạy","Môi trường","Loại","Trạng thái","Lý do","Thao tác"].map((h)=><th key={h} className="px-3 py-3">{h}</th>)}</tr></thead>
                    <tbody>{policyBatches.map((row)=><tr key={row.id} className="border-t">
                      <td className="px-3 py-3">{new Date(row.runDate).toISOString().slice(0,10)}</td>
                      <td className="px-3 py-3">{row.environment}</td>
                      <td className="px-3 py-3">{row.backupType}</td>
                      <td className="px-3 py-3">{row.status}</td>
                      <td className="px-3 py-3">{row.status==="SKIPPED" ? (row.skipReason || row.overrideReason || "Đánh dấu bỏ qua") : "-"}</td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <button type="button" className={`${toggleButton} mr-2`} onClick={async()=>{resetNotice();try{await patchJson(`/config/backup-batches/${row.id}`,{status:row.status==="SKIPPED"?"READY":"SKIPPED",reason:"Ghi đè thủ công"});setMessage("Đã cập nhật batch.");await load();}catch(e){setError(String(e));}}}>{row.status==="SKIPPED"?"Bật":"Skip"}</button>
                        <button type="button" className={`${editButton} mr-2`} onClick={async()=>{resetNotice();try{await postJson(`/config/backup-batches/${row.id}/resend`,{notificationType:"PLAN_REPORT"});setMessage("Đã gửi lại báo cáo.");await load();}catch(e){setError(String(e));}}}>Gửi lại báo cáo</button>
                        <button type="button" className={syncButton} onClick={async()=>{resetNotice();try{await postJson(`/config/backup-batches/${row.id}/resend`,{notificationType:"DAILY_SUMMARY"});setMessage("Đã gửi lại tổng kết.");await load();}catch(e){setError(String(e));}}}>Gửi lại tổng kết</button>
                      </td>
                    </tr>)}</tbody>
                  </table>
                </div>
              </>
            );
          })()}
        </section>
      )}

      {modal?.type === "storage" && (
        <Modal title="Sửa storage target" onClose={() => setModal(null)}>
          <form className="grid gap-3" onSubmit={async (e) => {
            e.preventDefault(); resetNotice();
            const form = new FormData(e.currentTarget);
            try {
              await patchJson(`/config/storage-targets/${modal.row.id}`, {
                code: form.get("code"), name: form.get("name"), environment: form.get("environment"),
                endpoint: form.get("endpoint"), port: Number(form.get("port")), useSsl: form.get("useSsl") === "on",
                bucket: form.get("bucket"), region: form.get("region"),
                ...(form.get("accessKey") ? { accessKey: form.get("accessKey") } : {}),
                ...(form.get("secretKey") ? { secretKey: form.get("secretKey") } : {}),
              });
              setMessage("Đã lưu storage target."); setModal(null); await load();
            } catch (e) { setError(String(e)); }
          }}>
            <input name="code" required defaultValue={modal.row.code} className={inputClass} />
            <input name="name" required defaultValue={modal.row.name} className={inputClass} />
            <input name="endpoint" required defaultValue={modal.row.endpoint} className={inputClass} />
            <input name="port" required type="number" min="1" max="65535" defaultValue={modal.row.port} className={inputClass} />
            <input name="bucket" required defaultValue={modal.row.bucket} className={inputClass} />
            <input name="region" required defaultValue={modal.row.region || "us-east-1"} className={inputClass} />
            <select name="environment" required defaultValue={modal.row.environment} className={inputClass}><option>UAT</option><option>PROD</option></select>
            <input name="accessKey" type="password" placeholder="Access key mới (để trống nếu giữ nguyên)" className={inputClass} />
            <input name="secretKey" type="password" placeholder="Secret key mới (để trống nếu giữ nguyên)" className={inputClass} />
            <label className="text-xs"><input name="useSsl" type="checkbox" defaultChecked={modal.row.useSsl} /> Bật SSL</label>
            <button type="submit" className={primaryButton}>Lưu thay đổi</button>
          </form>
        </Modal>
      )}

      {modal?.type === "worker" && (
        <Modal title="Sửa worker agent" onClose={() => setModal(null)}>
          <form className="grid gap-3" onSubmit={async (e) => {
            e.preventDefault(); resetNotice();
            const form = new FormData(e.currentTarget);
            try {
              await patchJson(`/config/workers/${modal.row.id}`, {
                workerId: form.get("workerId"), name: form.get("name"), environment: form.get("environment"),
                storageTargetId: form.get("storageTargetId"), queueName: form.get("queueName"),
                routingKey: form.get("routingKey"), prefetch: Number(form.get("prefetch")),
                isEnabled: form.get("isEnabled") === "on",
              });
              setMessage("Đã lưu worker agent."); setModal(null); await load();
            } catch (e) { setError(String(e)); }
          }}>
            <input name="workerId" required defaultValue={modal.row.workerId} className={inputClass} />
            <input name="name" required defaultValue={modal.row.name} className={inputClass} />
            <select name="environment" required defaultValue={modal.row.environment} className={inputClass}><option>UAT</option><option>PROD</option></select>
            <select name="storageTargetId" required defaultValue={modal.row.storageTargetId} className={inputClass}>{targets.map((target)=><option key={target.id} value={target.id}>{target.code}</option>)}</select>
            <input name="queueName" required defaultValue={modal.row.queueName} className={inputClass} />
            <input name="routingKey" required defaultValue={modal.row.routingKey} className={inputClass} />
            <input name="prefetch" required type="number" min="1" max="100" defaultValue={modal.row.prefetch} className={inputClass} />
            <label className="text-xs"><input name="isEnabled" type="checkbox" defaultChecked={modal.row.isEnabled} /> Worker đang bật</label>
            <button type="submit" className={primaryButton}>Lưu thay đổi</button>
          </form>
        </Modal>
      )}

      {modal?.type === "policy" && (
        <Modal title="Sửa chính sách lịch" onClose={() => setModal(null)}>
          <PolicyEditModal
            row={modal.row}
            databases={databases}
            onSubmit={async (payload) => {
              resetNotice();
              try {
                await patchJson(`/config/schedule-policies/${modal.row.id}`, payload);
                setMessage("Đã lưu chính sách lịch."); setModal(null); await load();
              } catch (e) { setError(String(e)); }
            }}
          />
        </Modal>
      )}

      {modal?.type === "weekly" && (
        <Modal title="Sửa chính sách backup theo tuần" onClose={() => setModal(null)}>
          <WeeklyEditModal row={modal.row} onSubmit={async (payload) => {
            resetNotice();
            try {
              await putJson(`/config/weekly-policies/${modal.row.environment}`, payload);
              setMessage("Đã lưu chính sách backup theo tuần."); setModal(null); await load();
            } catch (e) { setError(String(e)); }
          }} />
        </Modal>
      )}

      {modal?.type === "estimate" && (
        <Modal title="Sửa ước tính thời gian" onClose={() => setModal(null)}>
          <EstimateEditModal row={modal.row} onSubmit={async (payload) => {
            resetNotice();
            try {
              await putJson("/config/backup-estimates", payload);
              setMessage("Đã lưu ước tính thời gian."); setModal(null); await load();
            } catch (e) { setError(String(e)); }
          }} />
        </Modal>
      )}
    </>
  );
}

function PolicyEditModal({ row, databases, onSubmit }: { row: any; databases: any[]; onSubmit: (payload: any) => Promise<void> }) {
  const [days, setDays] = useState<string[]>(row.activeDays || []);
  const [databaseIds, setDatabaseIds] = useState<string[]>(
    row.databaseLinks?.map((link:any) => link.databaseId) || [],
  );
  const [editReminderEnabled, setEditReminderEnabled] = useState(row.reminderEnabled !== false);
  const [editSundayFull, setEditSundayFull] = useState(row.sundayFullBackup !== false);
  const [editBackupStart, setEditBackupStart] = useState(row.backupStartTime || "23:00");
  const [editBackupEnd, setEditBackupEnd] = useState(row.backupEndTime || row.weekdayExecutionEnd || "07:00");
  const [editSameDay, setEditSameDay] = useState(row.sameDayExecution === true);
  return (
    <form className="grid gap-3" onSubmit={(e) => {
      e.preventDefault();
      if (days.length === 0 || databaseIds.length === 0) return;
      const overlapWarning = backupRangeWarning(editBackupStart, editBackupEnd);
      if (
        overlapWarning &&
        !window.confirm(`${overlapWarning}\nBạn có chắc chắn muốn lưu chính sách này?`)
      ) {
        return;
      }
      const form = new FormData(e.currentTarget);
      const orderError = scheduleOrderError({
        sameDay: editSameDay,
        planStart: normalizeTime(form.get("planStartTime"), row.planStartTime || "08:30"),
        planEnd: normalizeTime(form.get("planEndTime"), row.planEndTime || "15:00"),
        report: normalizeTime(form.get("reportTime"), row.reportTime || "16:00"),
        reminder: normalizeTime(form.get("reminderTime"), row.reminderTime || "23:00"),
        backupStart: editBackupStart,
        reminderEnabled: editReminderEnabled,
      });
      if (orderError) {
        window.alert(orderError);
        return;
      }
      void onSubmit({
        name: form.get("name"),
        environment: form.get("environment"),
        databaseIds,
        incrementalDays: days,
        mondaySkipIncremental: editSundayFull,
        timezone: "Asia/Ho_Chi_Minh",
        planStartTime: normalizeTime(form.get("planStartTime"), "08:30"),
        planEndTime: normalizeTime(form.get("planEndTime"), "15:00"),
        reportTime: normalizeTime(form.get("reportTime"), "16:00"),
        saturdayReportTime: editSundayFull
          ? normalizeTime(form.get("saturdayReportTime"), "11:00")
          : "11:00",
        reminderEnabled: editReminderEnabled,
        reminderTime: editReminderEnabled
          ? normalizeTime(form.get("reminderTime"), "23:00")
          : "23:00",
        saturdayPlanEndTime: editSundayFull
          ? normalizeTime(form.get("saturdayPlanEndTime"), "10:00")
          : "10:00",
        weekdayExecutionEnd: normalizeTime(editBackupEnd, "07:00"),
        backupStartTime: normalizeTime(editBackupStart, "23:00"),
        backupEndTime: normalizeTime(editBackupEnd, "07:00"),
        sameDayExecution: editSameDay,
        sundayFullBackup: editSundayFull,
        sundayFullDayWindow: true,
        isEnabled: form.get("isEnabled") === "on",
      });
    }}>
      <input name="name" required defaultValue={row.name} className={inputClass} />
      <select name="environment" required defaultValue={row.environment} className={inputClass}><option>UAT</option><option>PROD</option></select>
      <DatabaseMultiSelect
        databases={databases.filter((db) => db.environment === row.environment)}
        value={databaseIds}
        onChange={setDatabaseIds}
        placeholder="Chọn Database áp dụng"
      />
      <div className="grid grid-cols-2 gap-2">
        {dayOptions.filter(([day]) => day !== "SUN").map(([day, label]) => (
          <label key={day} className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              disabled={day === "MON" && editSundayFull}
              checked={day === "MON" && editSundayFull ? false : days.includes(day)}
              onChange={(e) => setDays((current) => e.target.checked ? [...current, day] : current.filter((item) => item !== day))}
            />
            {label}
          </label>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-xs font-medium text-slate-700">Bắt đầu lập kế hoạch
          <input name="planStartTime" required type="time" defaultValue={row.planStartTime || row.startTime} className={inputClass} />
        </label>
        <label className="grid gap-1 text-xs font-medium text-slate-700">Kết thúc lập kế hoạch
          <input name="planEndTime" required type="time" defaultValue={row.planEndTime || row.endTime} className={inputClass} />
        </label>
        <label className="grid gap-1 text-xs font-medium text-slate-700">Gửi plan ngày thường
          <input name="reportTime" required type="time" defaultValue={row.reportTime || "16:00"} className={inputClass} />
        </label>
        {editSundayFull && (
          <label className="grid gap-1 text-xs font-medium text-slate-700">Thời gian lập kế hoạch Thứ 7
            <input name="saturdayPlanEndTime" required type="time" defaultValue={row.saturdayPlanEndTime || "10:00"} className={inputClass} />
          </label>
        )}
        {editSundayFull && (
          <label className="grid gap-1 text-xs font-medium text-slate-700">Gửi plan Thứ 7
            <input name="saturdayReportTime" required type="time" defaultValue={row.saturdayReportTime || "11:00"} className={inputClass} />
          </label>
        )}
        {editReminderEnabled && (
          <label className="grid gap-1 text-xs font-medium text-slate-700">Nhắc trước backup
            <input name="reminderTime" required type="time" defaultValue={row.reminderTime || "23:00"} className={inputClass} />
          </label>
        )}
      </div>
      <label className="text-xs"><input type="checkbox" checked={editReminderEnabled} onChange={(e) => setEditReminderEnabled(e.target.checked)} /> Bật nhắc trước backup</label>
      <label className="text-xs"><input type="checkbox" checked={editSundayFull} onChange={(e) => {
        setEditSundayFull(e.target.checked);
        if (e.target.checked) setDays((current) => current.filter((day) => day !== "MON"));
      }} /> Backup Full Chủ nhật</label>
      <label className="text-xs"><input type="checkbox" checked={editSameDay} onChange={(e) => setEditSameDay(e.target.checked)} /> Chạy backup cùng ngày lập plan (D)</label>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-xs font-medium text-slate-700">
          Giờ bắt đầu backup
          <input type="time" required value={editBackupStart} onChange={(e) => setEditBackupStart(e.target.value)} className={inputClass} />
        </label>
        <label className="grid gap-1 text-xs font-medium text-slate-700">
          Giờ kết thúc backup
          <input type="time" required value={editBackupEnd} onChange={(e) => setEditBackupEnd(e.target.value)} className={inputClass} />
        </label>
      </div>
      {backupRangeWarning(editBackupStart, editBackupEnd) && (
        <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
          <span aria-hidden="true">⚠</span>
          <span>{backupRangeWarning(editBackupStart, editBackupEnd)}</span>
        </div>
      )}
      <label className="text-xs"><input name="isEnabled" type="checkbox" defaultChecked={row.isEnabled} /> Chính sách đang bật</label>
      <button type="submit" className={primaryButton} disabled={days.length === 0 || databaseIds.length === 0}>Lưu thay đổi</button>
    </form>
  );
}

function WeeklyEditModal({ row, onSubmit }: { row: any; onSubmit: (payload: any) => Promise<void> }) {
  return (
    <form className="grid gap-3" onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      void onSubmit({
        environment: row.environment,
        timezone: form.get("timezone"),
        mondaySkipIncremental: form.get("mondaySkipIncremental") === "on",
        planStartTime: form.get("planStartTime"),
        planEndTime: form.get("planEndTime"),
        reportTime: form.get("reportTime"),
        saturdayPlanEndTime: form.get("saturdayPlanEndTime"),
        saturdayReportTime: form.get("saturdayReportTime"),
        reminderEnabled: form.get("reminderEnabled") === "on",
        reminderTime: form.get("reminderTime"),
        executionStartTime: form.get("executionStartTime"),
        weekdayExecutionEnd: form.get("weekdayExecutionEnd"),
        sundayExecutionEnd: form.get("sundayExecutionEnd"),
        dailySummaryEnabled: form.get("dailySummaryEnabled") === "on",
        workerCountOverride: form.get("workerCountOverride") ? Number(form.get("workerCountOverride")) : null,
      });
    }}>
      <select name="timezone" required defaultValue={row.timezone || "Asia/Ho_Chi_Minh"} className={inputClass}><option>Asia/Ho_Chi_Minh</option></select>
      <div className="grid grid-cols-2 gap-3">
        <input name="planStartTime" required type="time" defaultValue={row.planStartTime} className={inputClass} />
        <input name="planEndTime" required type="time" defaultValue={row.planEndTime} className={inputClass} />
        <input name="reportTime" required type="time" defaultValue={row.reportTime} className={inputClass} />
        <input name="saturdayReportTime" required type="time" defaultValue={row.saturdayReportTime} className={inputClass} />
        <input name="saturdayPlanEndTime" required type="time" defaultValue={row.saturdayPlanEndTime} className={inputClass} />
        <input name="executionStartTime" required type="time" defaultValue={row.executionStartTime} className={inputClass} />
        <input name="weekdayExecutionEnd" required type="time" defaultValue={row.weekdayExecutionEnd} className={inputClass} />
        <input name="sundayExecutionEnd" required type="time" defaultValue={row.sundayExecutionEnd} className={inputClass} />
        <input name="reminderTime" required type="time" defaultValue={row.reminderTime} className={inputClass} />
        <input name="workerCountOverride" type="number" min="1" max="100" defaultValue={row.workerCountOverride ?? ""} placeholder="Số worker override" className={inputClass} />
      </div>
      <label className="text-xs"><input name="reminderEnabled" type="checkbox" defaultChecked={row.reminderEnabled} /> Bật nhắc Telegram</label>
      <label className="text-xs"><input name="dailySummaryEnabled" type="checkbox" defaultChecked={row.dailySummaryEnabled} /> Bật tổng kết hàng ngày</label>
      <button type="submit" className={primaryButton}>Lưu thay đổi</button>
    </form>
  );
}

function EstimateEditModal({ row, onSubmit }: { row: any; onSubmit: (payload: any) => Promise<void> }) {
  return (
    <form className="grid gap-3" onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      void onSubmit({
        databaseId: row.databaseId,
        backupType: row.backupType,
        backupDurationMs: Number(form.get("backupDurationMs")) * 60000,
        verifyDurationMs: Number(form.get("verifyDurationMs")) * 60000,
        source: "DASHBOARD_OVERRIDE",
        isOverride: true,
      });
    }}>
      <div className="text-xs text-slate-600">Database: <b>{row.database?.databaseName || row.databaseId}</b> — {row.backupType}</div>
      <input name="backupDurationMs" required type="number" min="1" defaultValue={Math.round(row.backupDurationMs / 60000)} className={inputClass} />
      <input name="verifyDurationMs" required type="number" min="1" defaultValue={Math.round(row.verifyDurationMs / 60000)} className={inputClass} />
      <button type="submit" className={primaryButton}>Lưu thời gian ước tính</button>
    </form>
  );
}
