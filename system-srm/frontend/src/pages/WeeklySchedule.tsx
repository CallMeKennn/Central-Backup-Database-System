import { useEffect, useState } from "react";
import { getJson, patchJson, postJson } from "../services/api";

type EnvFilter = "ALL" | "UAT" | "PROD";

const inputClass =
  "rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-700";

function vietnamNowParts() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const dayMap: Record<string, string> = {
    Mon: "MON", Tue: "TUE", Wed: "WED", Thu: "THU", Fri: "FRI", Sat: "SAT", Sun: "SUN",
  };
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    day: dayMap[values.weekday],
    time: `${values.hour === "24" ? "00" : values.hour.padStart(2, "0")}:${values.minute.padStart(2, "0")}`,
  };
}

function timeToMinutes(time: string) {
  const [hours, minutes] = String(time || "00:00").split(":").map(Number);
  return hours * 60 + minutes;
}

function sourceLabel(source: string | null | undefined) {
  const value = String(source || "").toUpperCase();
  if (value.includes("FULL")) return "FULL";
  if (value.includes("INCREMENTAL")) return "INCREMENTAL";
  if (value === "DB_HISTORY") return "Lịch sử DB";
  if (value === "ENGINE_AGENT_HISTORY") return "Lịch sử worker";
  if (value === "DEFAULT_FALLBACK") return "Mặc định";
  if (value === "DASHBOARD_OVERRIDE") return "Ghi đè";
  return source || "-";
}

function typeLabel(type: string) {
  return String(type).toUpperCase() === "FULL" ? "FULL" : "INCREMENTAL";
}

function currentWeekDates() {
  const now = vietnamNowParts();
  const [year, month, day] = now.date.split("-").map(Number);
  const monday = new Date(Date.UTC(year, month - 1, day));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(monday);
    date.setUTCDate(monday.getUTCDate() + index);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  });
}

function vietnamDate(value: string | Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function EnvironmentBadge({ environment }: { environment: string }) {
  const prod = String(environment).toUpperCase() === "PROD";
  return (
    <span className={`inline-flex rounded-md border px-2 py-1 text-[10px] font-bold ${
      prod
        ? "border-orange-300 bg-orange-50 text-orange-700"
        : "border-blue-300 bg-blue-50 text-blue-700"
    }`}>
      {prod ? "PROD" : "UAT"}
    </span>
  );
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    READY: "border-blue-200 bg-blue-50 text-blue-700",
    PENDING: "border-slate-200 bg-slate-50 text-slate-600",
    RUNNING: "border-cyan-200 bg-cyan-50 text-cyan-700",
    COMPLETED: "border-green-200 bg-green-50 text-green-700",
    SUCCESS: "border-green-200 bg-green-50 text-green-700",
    FAILED: "border-red-200 bg-red-50 text-red-700",
    VERIFY_ERROR: "border-orange-300 bg-orange-50 text-orange-700",
    SKIPPED: "border-amber-200 bg-amber-50 text-amber-700",
  };
  const labels: Record<string, string> = {
    READY: "Sẵn sàng",
    PENDING: "Chờ xử lý",
    RUNNING: "Đang chạy",
    COMPLETED: "Hoàn thành",
    SUCCESS: "Thành công",
    FAILED: "Thất bại",
    VERIFY_ERROR: "Lỗi verify",
    SKIPPED: "Bỏ qua",
  };
  return (
    <span className={`inline-flex rounded-md border px-2 py-1 text-[10px] font-bold ${styles[String(status).toUpperCase()] || "border-slate-200 bg-slate-50 text-slate-600"}`}>
      {labels[String(status).toUpperCase()] || status || "-"}
    </span>
  );
}

export function WeeklySchedule() {
  const [policies, setPolicies] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [estimates, setEstimates] = useState<any[]>([]);
  const [databases, setDatabases] = useState<any[]>([]);
  const [env, setEnv] = useState<EnvFilter>("ALL");
  const [policyId, setPolicyId] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function load() {
    setError("");
    try {
      const [policyRows, batchRows, estimateRows, databaseRows] =
        await Promise.all([
          getJson<any[]>("/config/schedule-policies"),
          getJson<any[]>("/config/backup-batches"),
          getJson<any[]>("/config/backup-estimates"),
          getJson<any[]>("/databases"),
        ]);
      setPolicies(policyRows);
      setBatches(batchRows);
      setEstimates(estimateRows);
      setDatabases(databaseRows);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Không thể tải lịch tuần");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const filteredPolicies = policies.filter(
    (policy) => env === "ALL" || policy.environment === env,
  );
  const policy =
    filteredPolicies.find((item) => item.id === policyId) ||
    filteredPolicies[0];
  const databaseIds =
    policy?.databaseLinks?.map((link: any) => link.databaseId) || [];
  const policyBatches = policy
    ? batches
      .filter((batch) => batch.policyId === policy.id && currentWeekDates().includes(vietnamDate(batch.planDate || batch.runDate)))
      .sort((a, b) => new Date(a.runDate).getTime() - new Date(b.runDate).getTime())
    : [];

  async function resend(batchId: string, notificationType: string) {
    setError("");
    setMessage("");
    try {
      await postJson(`/config/backup-batches/${batchId}/resend`, {
        notificationType,
      });
      setMessage("Đã gửi lại thông báo Telegram.");
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Gửi lại thất bại");
    }
  }

  async function toggleBatch(batch: any) {
    setError("");
    setMessage("");
    try {
      await patchJson(`/config/backup-batches/${batch.id}`, {
        status: batch.status === "SKIPPED" ? "READY" : "SKIPPED",
        reason: "Ghi đè thủ công trên trang Lịch tuần",
      });
      setMessage("Đã cập nhật trạng thái batch.");
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Cập nhật batch thất bại");
    }
  }

  function batchIsPastOrStarted(batch: any) {
    const today = vietnamNowParts();
    const runDate = vietnamDate(batch.runDate);
    if (runDate < today.date) return true;
    if (runDate > today.date) return false;
    return timeToMinutes(today.time) >= timeToMinutes(policy?.backupStartTime || "23:00");
  }

  return (
    <>
      <div className="mb-6">
        <p className="mb-2 text-[10px] font-bold tracking-[1.2px] text-[#6d8dc8]">
          KẾ HOẠCH BACKUP
        </p>
        <h1 className="mb-2 text-[25px] font-semibold text-[#172235]">Lịch tuần</h1>
        <p className="text-xs text-[#8b97a8]">
          Xem kế hoạch, lịch sử chạy và batch backup theo từng chính sách.
        </p>
      </div>

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}
      {message && (
        <div className="mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-xs text-green-700">
          {message}
        </div>
      )}

      <div className="mb-5 flex flex-wrap gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <label className="grid gap-1 text-xs font-semibold text-slate-700">
          Môi trường
          <select
            className={inputClass}
            value={env}
            onChange={(event) => {
              setEnv(event.target.value as EnvFilter);
              setPolicyId("");
            }}
          >
            <option value="ALL">Tất cả</option>
            <option value="UAT">UAT</option>
            <option value="PROD">PROD</option>
          </select>
        </label>
        <label className="grid min-w-[260px] gap-1 text-xs font-semibold text-slate-700">
          Chính sách
          <select
            className={inputClass}
            value={policy?.id || ""}
            onChange={(event) => setPolicyId(event.target.value)}
          >
            {filteredPolicies.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} — {item.environment}
              </option>
            ))}
          </select>
        </label>
      </div>

      {!policy ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
          Không có chính sách phù hợp với bộ lọc.
        </div>
      ) : (
        <section className="grid gap-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="mb-4 font-semibold text-slate-900">
              Thông tin lịch tuần — {policy.name}
            </h2>
            <div className="grid gap-3 text-xs text-slate-600 md:grid-cols-3">
              <span>Khung lập kế hoạch: <b>{policy.planStartTime}-{policy.planEndTime}</b></span>
              <span>Gửi báo cáo ngày thường: <b>{policy.reportTime}</b></span>
              <span>Gửi báo cáo Thứ 7: <b>{policy.saturdayReportTime}</b></span>
              <span>Nhắc trước backup: <b>{policy.reminderEnabled ? policy.reminderTime : "Tắt"}</b></span>
              <span>Thời gian bắt đầu backup: <b>{policy.backupStartTime || "23:00"}</b></span>
              <span>Khung giờ backup: <b>{policy.backupStartTime || "23:00"} – {policy.backupEndTime || policy.weekdayExecutionEnd || "07:00"}</b></span>
              <span>Kết thúc backup thường: <b>{policy.weekdayExecutionEnd}</b></span>
              <span>Full Chủ nhật: <b>{policy.sundayFullBackup ? "Có" : "Không"}</b></span>
              <span>Cả ngày Chủ nhật: <b>{policy.sundayFullDayWindow ? "Có" : "Không"}</b></span>
              <span>Ngày Incremental: <b>{policy.activeDays?.join(", ")}</b></span>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-100 px-5 py-4">
              <h2 className="font-semibold text-slate-900">Ước lượng thời gian</h2>
            </div>
            <table className="w-full text-left text-xs">
              <thead>
                <tr>
                  {["Database", "Môi trường", "Loại", "Thời gian ước lượng backup", "Ngày backup", "Nguồn", "Trạng thái", "Thao tác"].map((header) => (
                    <th key={header} className="whitespace-nowrap px-3 py-3">{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {databaseIds.flatMap((databaseId: string) => {
                  const database = databases.find((item) => item.id === databaseId);
                  const weekDates = currentWeekDates();
                  const dayCodes = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
                  const now = vietnamNowParts();
                  const planEndMinutes = timeToMinutes(policy.planEndTime || "15:00");
                  const nowMinutes = timeToMinutes(now.time);

                  return weekDates.map((runDate, index) => {
                    const dayCode = dayCodes[index];
                    if (dayCode === "MON" && policy.sundayFullBackup) return null;
                    if (dayCode === "SUN" && !policy.sundayFullBackup) return null;
                    if (dayCode !== "SUN" && !(policy.activeDays || []).includes(dayCode)) return null;

                    const type = dayCode === "SUN" ? "FULL" : "INCREMENTAL";
                    const estimate = estimates.find(
                      (item) => item.databaseId === databaseId && item.backupType === type,
                    );
                    const batch = policyBatches.find(
                      (item) =>
                        vietnamDate(item.planDate || item.runDate) === runDate &&
                        item.backupType === type,
                    );
                    const item = batch?.items?.find((row: any) => row.databaseId === databaseId);
                    const job = batch?.jobs?.find(
                      (row: any) =>
                        row.databaseId === databaseId ||
                        row.connectionId === databaseId,
                    );
                    const estTotalMs =
                      item?.estimatedTotalMs ??
                      estimate?.estimatedTotalMs ??
                      (estimate
                        ? Number(estimate.backupDurationMs || 0) +
                          Number(estimate.verifyDurationMs || 0)
                        : null);
                    const isSlower =
                      typeof item?.actualDurationMs === "number" &&
                      estTotalMs != null &&
                      estTotalMs > 0 &&
                      item.actualDurationMs > estTotalMs;
                    const confidence =
                      item?.estimateConfidence || estimate?.confidence || null;
                    const isToday = runDate === now.date;
                    const isPast = runDate < now.date;
                    const isFuture = runDate > now.date;
                    const inPlanning = isToday && nowMinutes < planEndMinutes;
                    const estimateAllowed = isPast || (isToday && nowMinutes >= planEndMinutes) || false;
                    const actualStatus = job?.status || item?.status || batch?.status;
                    const actualBackup =
                      typeof item?.actualDurationMs === "number"
                        ? item.actualDurationMs
                        : null;

                    return (
                      <tr key={`${databaseId}-${runDate}`} className="border-t">
                        <td className="px-3 py-3">{database?.databaseName || databaseId}</td>
                        <td className="px-3 py-3"><EnvironmentBadge environment={database?.environment || policy.environment} /></td>
                        <td className="px-3 py-3"><span className={type === "FULL" ? "inline-flex rounded-md border border-violet-200 bg-violet-50 px-2 py-1 text-[10px] font-bold text-violet-700" : "inline-flex rounded-md border border-sky-200 bg-sky-50 px-2 py-1 text-[10px] font-bold text-sky-700"}>{typeLabel(type)}</span></td>
                        <td className="px-3 py-3">
                          {inPlanning ? (
                            <span className="animate-pulse rounded-md border border-amber-200 bg-amber-50 px-2 py-1 font-semibold text-amber-700">
                              Đang tính toán
                            </span>
                          ) : isPast || !isFuture && estimateAllowed ? (
                            <div className="grid gap-1">
                              <span>
                                {actualBackup
                                  ? `Thực tế: ${Math.round(actualBackup / 60000)} phút`
                                  : estTotalMs != null
                                    ? `Dự kiến: ${Math.round(estTotalMs / 60000)} phút`
                                    : "-"}
                              </span>
                              {isSlower && (
                                <span className="inline-flex w-fit rounded border border-orange-300 bg-orange-50 px-1.5 py-0.5 text-[10px] font-bold text-orange-700">
                                  lâu hơn dự kiến
                                </span>
                              )}
                              {!actualBackup && confidence && (
                                <span className="text-[10px] text-slate-500">
                                  Độ tin cậy: {confidence}
                                </span>
                              )}
                            </div>
                          ) : (
                            "-"
                          )}
                        </td>
                        <td className="px-3 py-3">{batch ? `${vietnamDate(batch.runDate)} (${vietnamDate(batch.runDate) === runDate ? "D" : "D+1"})` : runDate}</td>
                        <td className="px-3 py-3"><span className="inline-flex rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-bold text-slate-700">{sourceLabel(item?.estimateSource || estimate?.source)}</span></td>
                        <td className="px-3 py-3">
                          {actualStatus ? <StatusBadge status={actualStatus} /> : inPlanning ? <StatusBadge status="PENDING" /> : "-"}
                        </td>
                        <td className="px-3 py-3">-</td>
                      </tr>
                    );
                  });
                })}
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-100 px-5 py-4">
              <h2 className="font-semibold text-slate-900">Batch backup trong tuần</h2>
            </div>
            <table className="w-full text-left text-xs">
              <thead>
                <tr>
                  {["Ngày lập plan", "Ngày chạy backup", "Môi trường", "Loại", "Nguồn", "Trạng thái", "Lý do", "Thao tác"].map((header) => (
                    <th key={header} className="whitespace-nowrap px-3 py-3">{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {policyBatches.map((batch) => (
                  <tr key={batch.id} className="border-t">
                    <td className="px-3 py-3">{vietnamDate(batch.planDate || batch.runDate)} (D)</td>
                    <td className="px-3 py-3">{vietnamDate(batch.runDate)} ({vietnamDate(batch.planDate || batch.runDate) === vietnamDate(batch.runDate) ? "D" : "D+1"})</td>
                    <td className="px-3 py-3"><EnvironmentBadge environment={batch.environment} /></td>
                    <td className="px-3 py-3"><span className={batch.backupType === "FULL" ? "inline-flex rounded-md border border-violet-200 bg-violet-50 px-2 py-1 text-[10px] font-bold text-violet-700" : "inline-flex rounded-md border border-sky-200 bg-sky-50 px-2 py-1 text-[10px] font-bold text-sky-700"}>{typeLabel(batch.backupType)}</span></td>
                    <td className="px-3 py-3"><span className="inline-flex rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-bold text-slate-700">{typeLabel(batch.backupType)}</span></td>
                    <td className="px-3 py-3"><StatusBadge status={batch.status} /></td>
                    <td className="px-3 py-3">
                      {batch.status === "SKIPPED"
                        ? batch.overrideReason || batch.items?.[0]?.skipReason || "Bỏ theo chính sách"
                        : "-"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3">
                      <button
                        type="button"
                        className="mr-2 cursor-pointer rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800"
                        disabled={batch.status === "SKIPPED" || vietnamDate(batch.runDate) < vietnamNowParts().date}
                        onClick={() => void toggleBatch(batch)}
                      >
                        {batch.status === "SKIPPED" ? "Đã skip" : "Skip"}
                      </button>
                      <button
                        type="button"
                        className="mr-2 cursor-pointer rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700"
                        disabled={!batchIsPastOrStarted(batch)}
                        onClick={() => void resend(batch.id, "PLAN_REPORT")}
                      >
                        Gửi lại Plan backup
                      </button>
                      <button
                        type="button"
                        className="cursor-pointer rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-xs font-semibold text-violet-700"
                        disabled={!batchIsPastOrStarted(batch)}
                        onClick={() => void resend(batch.id, "DAILY_SUMMARY")}
                      >
                        Gửi lại báo cáo
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
