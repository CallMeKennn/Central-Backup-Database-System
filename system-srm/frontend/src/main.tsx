import React from "react";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { Bell, Search, ChevronDown } from "lucide-react";
import { Sidebar, type Page } from "./components/Sidebar";
import { Dashboard } from "./pages/Dashboard";
import { Databases } from "./pages/Databases";
import { BackupJobs } from "./pages/BackupJobs";
import { Verification } from "./pages/Verification";
import { Configuration } from "./pages/Configuration";
import { WeeklySchedule } from "./pages/WeeklySchedule";
import "./index.css";

function App() {
  const [page, setPage] = useState<Page>("Dashboard");
  useEffect(() => {
    const h = (e: Event) => setPage((e as CustomEvent<Page>).detail);
    window.addEventListener("navigate", h);
    return () => window.removeEventListener("navigate", h);
  }, []);
  const content =
    page === "Dashboard" ? (
      <Dashboard navigate={setPage}/>
    ) : page === "Databases" ? (
      <Databases />
    ) : page === "Backup Jobs" ? (
      <BackupJobs />
    ) : page === "Weekly Schedule" ? (
      <WeeklySchedule />
    ) : page === "Verification" ? (
      <Verification />
    ) : (
      <Configuration />
    );
  return (
    <div className="flex min-h-screen bg-[#f6f8fb] font-[Inter] text-[#182230]">
      <Sidebar page={page} onChange={setPage} />
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-[70px] items-center justify-between border-b border-[#e8edf3] bg-white px-[34px] max-[1100px]:px-5 max-[700px]:h-[60px]">
          <div className="text-xs text-[#8793a4]">
            Không gian làm việc <span className="px-[10px] text-[#c2cbd6]">/</span>{" "}
            <b className="font-semibold text-[#263448]">{{
              Dashboard:"Tổng quan",
              Databases:"Cơ sở dữ liệu",
              "Backup Jobs":"Job backup",
              "Weekly Schedule":"Lịch tuần",
              Verification:"Kiểm tra",
              Configuration:"Cấu hình",
            }[page]}</b>
          </div>
          <div className="flex items-center gap-5">
            <div className="flex h-[35px] w-[220px] items-center gap-2 rounded-lg border border-[#e5eaf1] px-2.5 text-[#95a1b2] max-[700px]:w-[130px]">
              <Search size={16} />
              <input className="w-full border-0 text-xs outline-none" placeholder="Tìm kiếm..." />
            </div>
            <button className="relative cursor-pointer border-0 bg-transparent text-[#68778c]"             aria-label="Thông báo">
              <Bell size={18} />
              <i className="absolute right-0 top-0 size-1.5 rounded-full border border-white bg-[#ef4444]" />
            </button>
            <div className="flex items-center gap-2 text-[#8793a4]">
              <div className="grid size-[31px] place-items-center rounded-full bg-[#dbeafe] text-[10px] font-bold text-[#1d4ed8]">OP</div>
              <ChevronDown size={15} />
            </div>
          </div>
        </header>
        <div className="mx-auto w-full max-w-[1600px] flex-1 p-[30px_34px] max-[1100px]:px-5 max-[1100px]:py-[25px]">
          {content}
        </div>
        <footer className="border-t border-[#e9edf3] bg-white px-[34px] py-[15px] text-[10px] text-[#a1aaba]">
          system-srm <span className="px-1">•</span> Quản lý backup cơ sở dữ liệu tập trung
        </footer>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
