export function isWithinOfficeWindow(
  localDay: string,
  localMinutes: number,
  activeDays: string[],
  startTime: string,
  endTime: string,
) {
  const toMinutes = (time: string) => {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
    if (!match) throw new Error(`Invalid time: ${time}`);
    return Number(match[1]) * 60 + Number(match[2]);
  };
  return (
    activeDays.map((day) => day.toUpperCase()).includes(localDay.toUpperCase()) &&
    localMinutes >= toMinutes(startTime) &&
    localMinutes <= toMinutes(endTime)
  );
}

export function environmentMatches(
  workerEnvironment: "UAT" | "PROD",
  targetEnvironment: "UAT" | "PROD",
) {
  return workerEnvironment === targetEnvironment;
}
