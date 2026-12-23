import {
  Database,
  LayoutDashboard,
  CalendarClock,
  ClipboardCheck,
  HardDriveDownload,
  ShieldCheck,
  Settings,
} from "lucide-react";
export type Page =
  | "Dashboard"
  | "Databases"
  | "Backup Jobs"
  | "Weekly Schedule"
  | "Verification"
  | "Configuration";
const links: { name: Page; icon: typeof Database }[] = [
  { name: "Dashboard", icon: LayoutDashboard },
  { name: "Databases", icon: Database },
  { name: "Backup Jobs", icon: HardDriveDownload },
  { name: "Weekly Schedule", icon: CalendarClock },
  { name: "Verification", icon: ClipboardCheck },
  { name: "Configuration", icon: Settings },
];
export function Sidebar({
  page,
  onChange,
}: {
  page: Page;
  onChange: (p: Page) => void;
}) {
  return (
    <aside className="flex w-[246px] shrink-0 flex-col bg-[#101b2d] px-[15px] py-6 text-[#d4dce8] max-[1100px]:w-[205px] max-[700px]:w-16 max-[700px]:px-[7px] max-[700px]:py-[18px]">
      <div className="flex items-center gap-[11px] px-[10px] pb-8 max-[700px]:px-[6px] max-[700px]:pb-[25px]">
        <div className="grid size-[38px] shrink-0 place-items-center rounded-[11px] bg-[#2364e8] text-white">
          <ShieldCheck size={21} />
        </div>
        <div className="max-[700px]:hidden">
          <b className="block text-[15px] text-white">system-srm</b>
          <small className="mt-1 block text-[11px] text-[#8e9db2]">Backup Management</small>
        </div>
      </div>
      <div className="px-3 pb-2.5 text-[10px] tracking-[1.2px] text-[#718198] max-[700px]:hidden">WORKSPACE</div>
      {links.map(({ name, icon: Icon }) => (
        (() => {
          const label: Record<Page, string> = {
            Dashboard: "Tổng quan",
            Databases: "Cơ sở dữ liệu",
            "Backup Jobs": "Job backup",
            "Weekly Schedule": "Lịch tuần",
            Verification: "Kiểm tra",
            Configuration: "Cấu hình",
          };
          return (
        <button
          key={name}
          className={`my-0.5 flex w-full cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent p-3 text-left text-[13px] font-medium text-[#aebbd0] ${page === name ? "bg-[#20334f] text-white [&_svg]:text-[#77a6ff] max-[700px]:justify-center max-[700px]:px-0 max-[700px]:text-[0px]" : "max-[700px]:hidden"}`}
          onClick={() => onChange(name)}
        >
          <Icon className="shrink-0" size={18} />
          {label[name]}
        </button>
          );
        })()
      ))}
      <div className="mt-auto" />
    </aside>
  );
}
