const statusStyles: Record<string, { text: string; dot: string }> = {
  success: { text: "text-[#16865d]", dot: "bg-[#20b981]" },
  up: { text: "text-[#16865d]", dot: "bg-[#22c55e]" },
  running: { text: "text-blue-600", dot: "bg-blue-500" },
  failed: { text: "text-red-600", dot: "bg-red-500" },
  verify_error: { text: "text-orange-600", dot: "bg-orange-500" },
  down: { text: "text-red-600", dot: "bg-red-500" },
  warning: { text: "text-[#b7791f]", dot: "bg-amber-500" },
};

export function statusStyle(status: string) {
  return (
    statusStyles[status.toLowerCase()] ?? {
      text: "text-slate-500",
      dot: "bg-slate-400",
    }
  );
}
