import { prisma } from "./prisma";
import { isWithinOfficeWindow } from "./config-window";

export type ConfigEnvironment = "UAT" | "PROD";

const TIMEZONE = "Asia/Ho_Chi_Minh";

function localParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const weekdayMap: Record<string, string> = {
    Mon: "MON",
    Tue: "TUE",
    Wed: "WED",
    Thu: "THU",
    Fri: "FRI",
    Sat: "SAT",
    Sun: "SUN",
  };
  return {
    day: weekdayMap[value.weekday] ?? "MON",
    time: `${value.hour.padStart(2, "0")}:${value.minute.padStart(2, "0")}`,
  };
}

export function minutes(time: string) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new Error(`Invalid time: ${time}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

export async function assertConfigMutationAllowed(
  environment: ConfigEnvironment,
  now = new Date(),
) {
  const runningCount = await prisma.backupJob.count({
    where: { status: "RUNNING" },
  });
  if (runningCount > 0) {
    const error = new Error(
      "Config changes are blocked while backup jobs are RUNNING.",
    );
    (error as any).statusCode = 409;
    throw error;
  }

  const policies = await prisma.schedulePolicy.findMany({
    where: {
      environment,
      componentRef: "global",
      isEnabled: true,
    },
  });

  const local = localParts(now);
  const fallbackStart =
    process.env.CONFIG_OFFICE_START || "08:00";
  const fallbackEnd =
    process.env.CONFIG_OFFICE_END || "17:30";
  const fallbackDays =
    (process.env.CONFIG_OFFICE_DAYS || "MON,TUE,WED,THU,FRI")
      .split(",")
      .map((day) => day.trim().toUpperCase());

  const applicable =
    policies.find((policy) => policy.timezone === TIMEZONE) ??
    ({
      activeDays: fallbackDays,
      startTime: fallbackStart,
      endTime: fallbackEnd,
    } as any);

  const activeDays = [
    ...new Set(
      [
        ...(applicable.activeDays || []),
        "SAT",
      ].map((day: string) => day.toUpperCase()),
    ),
  ];
  const currentMinutes = minutes(local.time);
  const effectiveStart =
    local.day === "SAT"
      ? process.env.CONFIG_OFFICE_SAT_START || "08:00"
      : applicable.startTime;
  const effectiveEnd =
    local.day === "SAT"
      ? process.env.CONFIG_OFFICE_SAT_END || "12:00"
      : applicable.endTime;
  if (!isWithinOfficeWindow(
    local.day,
    currentMinutes,
    activeDays,
    effectiveStart,
    effectiveEnd,
  )) {
    const error = new Error(
      `Config changes are allowed only in office hours (Asia/Ho_Chi_Minh): Mon-Fri ${applicable.startTime}-${applicable.endTime}; Sat ${effectiveStart}-${effectiveEnd}.`,
    );
    (error as any).statusCode = 409;
    throw error;
  }
}
