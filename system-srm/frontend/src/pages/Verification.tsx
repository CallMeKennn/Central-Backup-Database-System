import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { getJson, postJson } from "../services/api";
type Report = {
  id: string;
  backupJobId: string;
  fileExists: boolean;
  fileSizeValid: boolean;
  checksumValid: boolean;
  restoreTest: boolean;
  tableCountCheck: boolean | null;
  recordCountCheck: boolean | null;
  randomRecordCheck: boolean | null;
  details: unknown;
  createdAt: string;
};
const checks: [keyof Report, string][] = [
  ["fileExists", "Tồn tại file"],
  ["fileSizeValid", "Dung lượng hợp lệ"],
  ["checksumValid", "SHA-256 checksum"],
  ["restoreTest", "Kiểm tra khôi phục"],
  ["tableCountCheck", "Kiểm tra số bảng"],
  ["recordCountCheck", "Kiểm tra số bản ghi"],
  ["randomRecordCheck", "Kiểm tra bản ghi ngẫu nhiên"],
];
export function Verification() {
  const [reports, setReports] = useState<Report[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    getJson<Report[]>("/verification")
      .then(setReports)
      .catch((e) =>
        setError(
          e instanceof Error
            ? e.message
            : "Không thể tải báo cáo kiểm tra",
        ),
      );
  }, []);
  return (
    <>
      <div className="mb-[25px] flex items-center justify-between max-[700px]:items-start max-[700px]:gap-3">
        <div>
          <p className="mb-2 text-[10px] font-bold tracking-[1.2px] text-[#6d8dc8]">TÍNH TOÀN VẸN DỮ LIỆU</p>
          <h1 className="mb-[7px] text-[25px] font-semibold tracking-[-0.6px] text-[#172235] max-[700px]:text-[21px]">Kiểm tra backup</h1>
          <p className="m-0 text-xs text-[#8b97a8]">
            Báo cáo kiểm tra được ghi nhận khi thực thi backup.
          </p>
        </div>
        <button
          className="cursor-pointer rounded-lg border-0 bg-blue-600 px-[15px] py-[11px] text-xs font-semibold text-white shadow-[0_2px_4px_#2563eb20]"
          onClick={() =>
            getJson<Report[]>("/verification")
              .then(setReports)
              .catch((e) => setError(e.message))
          }
        >
          Làm mới
        </button>
      </div>
      {error && <div className="mb-[18px] rounded-lg border border-[#f4dfb1] bg-[#fff7e6] px-[15px] py-3 text-xs text-[#946a16]">{error}</div>}
      {message && <div className="mb-[18px] rounded-lg border border-[#b7eb8f] bg-[#f6ffed] px-[15px] py-3 text-xs text-[#389e0d]">{message}</div>}
      <section className="rounded-xl border border-[#e9edf3] bg-white shadow-[0_2px_5px_#1e293b04]">
        <div className="flex items-center justify-between border-b border-[#eef1f5] px-[21px] py-5">
          <h2 className="mb-1.5 text-sm font-semibold text-[#253247]">Báo cáo kiểm tra</h2>
          <span className="m-0 text-[11px] text-[#8b97a8]">{reports.length} báo cáo</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left whitespace-nowrap">
            <thead>
              <tr>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">JOB ID</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">RESULTS</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">DETAILS</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">CREATED</th>
                <th className="bg-[#fbfcfe] px-[17px] py-[13px] text-[9px] font-semibold tracking-[0.7px] text-[#9aa5b4]">ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.id}>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <code className="font-mono text-[11px] text-[#5b687a]">{r.backupJobId}</code>
                  </td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <div className="flex max-w-[390px] flex-wrap gap-1.5 whitespace-normal">
                      {checks.map(([key, label]) => {
                        const value = r[key];
                        return (
                          <span
                            key={key}
                            className={`rounded-md px-2 py-1 text-[10px] font-semibold ${value === true ? "bg-green-50 text-green-700" : value === false ? "bg-red-50 text-red-700" : "bg-slate-100 text-slate-500"}`}
                          >
                            {label}:{" "}
                            {value === true
                              ? "PASS"
                              : value === false
                                ? "FAIL"
                                : "N/A"}
                          </span>
                        );
                      })}
                    </div>
                  </td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <details className="text-[11px] text-[#5b687a]">
                      <summary className="cursor-pointer text-[#3973dd]">View evidence</summary>
                      <pre className="max-w-[360px] overflow-x-auto whitespace-pre-wrap rounded-md bg-slate-50 p-2 text-[10px]">
                        {JSON.stringify(r.details, null, 2) ||
                          "No evidence recorded"}
                      </pre>
                    </details>
                  </td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">{new Date(r.createdAt).toLocaleString()}</td>
                  <td className="border-t border-[#f0f3f7] px-[17px] py-[15px] text-[11px] text-[#5b687a]">
                    <button
                      className="mr-2 cursor-pointer border-0 bg-transparent text-xs font-semibold text-[#3973dd]"
                      onClick={async () => {
                        try {
                          const result = await postJson<any>(`/verification/${r.backupJobId}/verify`, {});
                          setMessage(`Verify snapshot: ${result.storageTargetId} / ${result.bucket} / ${result.objectKey}`);
                          setError("");
                        } catch (e) {
                          setError(e instanceof Error ? e.message : "Verify failed");
                        }
                      }}
                    >
                      Verify
                    </button>
                    <button
                      className="cursor-pointer border-0 bg-transparent text-xs font-semibold text-[#3973dd]"
                      onClick={async () => {
                        try {
                          const result = await postJson<any>(`/verification/${r.backupJobId}/restore`, {});
                          setMessage(`Restore snapshot queued: ${result.storageTargetId} / ${result.bucket} / ${result.objectKey}`);
                          setError("");
                        } catch (e) {
                          setError(e instanceof Error ? e.message : "Restore failed");
                        }
                      }}
                    >
                      Restore
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!reports.length && !error && (
            <div className="flex flex-col items-center p-[35px] text-center text-xs text-[#9aa5b4]">
              <ShieldCheck size={28} />
              <p className="m-0 max-w-[420px] leading-[1.7]">
                No verification reports available. Reports appear after the VM2
                verification workflow runs.
              </p>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
