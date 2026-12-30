/**
 * Working time between two moments, in hours. Weekend days and public holidays do not count;
 * a working day counts in full (24 h), so "1 working day" after Thursday 15:00 is Sunday 15:00
 * with a Friday and Saturday weekend. Days are Riyadh calendar days (UTC+3, no daylight saving).
 */
const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000;
const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const MAX_SPAN_MS = 400 * 24 * 60 * 60 * 1000;

/** `weekendDays`: comma list such as "FRI,SAT". `holidays`: dates as YYYY-MM-DD. */
export function workingHoursBetween(start: Date, end: Date, weekendDays: string, holidays: ReadonlySet<string> = new Set()): number {
  const endMs = end.getTime();
  let cursor = Math.max(start.getTime(), endMs - MAX_SPAN_MS);
  const weekend = weekendDays.split(",").map((d) => d.trim().toUpperCase());
  let total = 0;
  while (cursor < endMs) {
    const local = new Date(cursor + RIYADH_OFFSET_MS);
    const nextMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1) - RIYADH_OFFSET_MS;
    const sliceEnd = Math.min(nextMidnight, endMs);
    const working = !weekend.includes(WEEKDAYS[local.getUTCDay()]) && !holidays.has(local.toISOString().slice(0, 10));
    if (working) total += sliceEnd - cursor;
    cursor = sliceEnd;
  }
  return total / 3_600_000;
}

/** Today's date in Riyadh as a UTC-midnight Date, the form Prisma uses for `@db.Date` columns. */
export function riyadhToday(now = new Date()): Date {
  const local = new Date(now.getTime() + RIYADH_OFFSET_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
}
