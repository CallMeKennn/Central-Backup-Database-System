import { metadataPool } from "../metadata/db.js";

function minutes(time) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new Error(`Invalid schedule time: ${time}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

function localTime(now) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Ho_Chi_Minh",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const days = { Mon: "MON", Tue: "TUE", Wed: "WED", Thu: "THU", Fri: "FRI", Sat: "SAT", Sun: "SUN" };
  return {
    day: days[value.weekday],
    time: `${value.hour.padStart(2, "0")}:${value.minute.padStart(2, "0")}`,
  };
}

export async function isSchedulePolicyActive({
  componentType,
  componentRef = "global",
  environment,
  now = new Date(),
}) {
  const result = await metadataPool.query(
    `
    SELECT active_days, start_time, end_time
    FROM schedule_policies
    WHERE component_type = $1::component_type
      AND component_ref = $2
      AND environment = $3::config_environment
      AND is_enabled = TRUE
      AND timezone = 'Asia/Ho_Chi_Minh'
    LIMIT 1
    `,
    [componentType, componentRef, String(environment || "UAT").toUpperCase()],
  );

  const policy =
    result.rows[0] ||
    {
      active_days: (process.env.CONFIG_OFFICE_DAYS || "MON,TUE,WED,THU,FRI,SAT").split(","),
      start_time: process.env.CONFIG_OFFICE_START || "08:00",
      end_time: process.env.CONFIG_OFFICE_END || "17:30",
    };
  const local = localTime(now);
  const activeDays = [
    ...new Set(
      [...(policy.active_days || []), "SAT"].map((day) =>
        String(day).toUpperCase(),
      ),
    ),
  ];
  const current = minutes(local.time);
  const effectiveStart =
    local.day === "SAT"
      ? process.env.CONFIG_OFFICE_SAT_START || "08:00"
      : policy.start_time;
  const effectiveEnd =
    local.day === "SAT"
      ? process.env.CONFIG_OFFICE_SAT_END || "12:00"
      : policy.end_time;
  return (
    activeDays.includes(local.day) &&
    current >= minutes(effectiveStart) &&
    current <= minutes(effectiveEnd)
  );
}
