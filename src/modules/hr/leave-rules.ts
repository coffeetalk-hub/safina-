/**
 * Pure leave rules: day counting, return date, notice and eligibility. No database access,
 * so the same code runs on the server, in the request form and in unit tests.
 * Every limit comes from the leave type or HR settings; nothing here is a fixed policy.
 */
import { calendarDays, isWeekend } from "./rules";

export type LeaveKind = "LEAVE" | "PERMISSION" | "REMOTE";

/** The leave type fields the rules read. Dates are UTC midnights, as leave requests store them. */
export type LeaveTypeRules = {
  kind: LeaveKind;
  countsWorkingDays: boolean;
  noticeDays: number;
  noticeWorkingDays: boolean;
  longLeaveDays: number | null;
  longLeaveNoticeDays: number | null;
  requiresProof: boolean;
  proofDueDays: number | null;
  requiresReason: boolean;
  minServiceMonths: number;
  oncePerService: boolean;
  maxDaysPerRequest: number | null;
};

export type WorkCalendar = { weekendDays: string; holidays: ReadonlySet<string> };

const DAY = 86_400_000;
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export function isWorkingDay(d: Date, cal: WorkCalendar) {
  return !isWeekend(d, cal.weekendDays) && !cal.holidays.has(isoDay(d));
}

/** Working days from start to end, both included. */
export function workingDays(start: Date, end: Date, cal: WorkCalendar) {
  let n = 0;
  for (let t = utcDay(start).getTime(), last = utcDay(end).getTime(); t <= last; t += DAY) if (isWorkingDay(new Date(t), cal)) n++;
  return n;
}

/** Days a request uses: working days for types that count that way and for remote work, calendar days otherwise. */
export function leaveDays(start: Date, end: Date, type: Pick<LeaveTypeRules, "kind" | "countsWorkingDays">, cal: WorkCalendar) {
  if (end < start) return 0;
  return type.countsWorkingDays || type.kind === "REMOTE" ? workingDays(start, end, cal) : calendarDays(start, end);
}

/** First working day after the last day of leave. */
export function returnDate(end: Date, cal: WorkCalendar) {
  let t = utcDay(end).getTime() + DAY;
  for (let i = 0; i < 60 && !isWorkingDay(new Date(t), cal); i++) t += DAY;
  return new Date(t);
}

/** The date `n` working days after `from` (from itself is not counted). */
export function addWorkingDays(from: Date, n: number, cal: WorkCalendar) {
  let t = utcDay(from).getTime();
  for (let left = n, guard = 0; left > 0 && guard < 400; guard++) {
    t += DAY;
    if (isWorkingDay(new Date(t), cal)) left--;
  }
  return new Date(t);
}

/** Full working days strictly between today and the first day of leave: the notice the employee is giving. */
export function noticeGiven(today: Date, start: Date, workingOnly: boolean, cal: WorkCalendar) {
  const a = utcDay(today), b = utcDay(start);
  if (b <= a) return 0;
  return workingOnly ? workingDays(new Date(a.getTime() + DAY), b, cal) : Math.round((b.getTime() - a.getTime()) / DAY);
}

/** Notice a request needs, and whether it was given. Long leave uses the longer, calendar-day rule. */
export function noticeCheck(today: Date, start: Date, days: number, type: Pick<LeaveTypeRules, "noticeDays" | "noticeWorkingDays" | "longLeaveDays" | "longLeaveNoticeDays">, cal: WorkCalendar) {
  const long = type.longLeaveDays != null && type.longLeaveNoticeDays != null && days >= type.longLeaveDays;
  const required = long ? (type.longLeaveNoticeDays as number) : type.noticeDays;
  const working = long ? false : type.noticeWorkingDays;
  const given = noticeGiven(today, start, working, cal);
  return { required, given, working, ok: required <= 0 || given >= required };
}

/** Hours between two HH:mm times on the same day; 0 when the end is not after the start. */
export function permissionHours(startTime: string, endTime: string) {
  const m = (s: string) => { const [h, mi] = s.split(":").map(Number); return h * 60 + mi; };
  if (!/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) return 0;
  return Math.max(0, Math.round(((m(endTime) - m(startTime)) / 60) * 100) / 100);
}

/** Completed calendar months of service on the first day of leave (hired 1 June 2024 → 24 months on 1 June 2026). */
export function serviceMonths(hireDate: Date | null, at: Date) {
  if (!hireDate || at < hireDate) return 0;
  const months = (at.getUTCFullYear() - hireDate.getUTCFullYear()) * 12 + at.getUTCMonth() - hireDate.getUTCMonth();
  return at.getUTCDate() < hireDate.getUTCDate() ? months - 1 : months;
}

export type LeaveProblem = "END_BEFORE_START" | "LEAVE_EXCEEDS_MAX" | "LEAVE_REASON_REQUIRED" | "LEAVE_NOTICE_TOO_SHORT" | "LEAVE_SERVICE_TOO_SHORT" | "LEAVE_ONCE_ONLY" | "LEAVE_TIME_REQUIRED" | "LEAVE_NO_WORKING_DAYS";

/**
 * Everything that can be checked without the balance or the database.
 * `enforceNotice` is false when HR files the request for the employee or the company switched the rule off.
 */
export function leaveProblems(input: {
  type: LeaveTypeRules; start: Date; end: Date; days: number; reason: string | null; today: Date; cal: WorkCalendar;
  hireDate: Date | null; takenBefore: boolean; enforceNotice: boolean; startTime?: string | null; endTime?: string | null;
}): LeaveProblem[] {
  const { type, start, end, days } = input;
  const out: LeaveProblem[] = [];
  if (end < start) return ["END_BEFORE_START"];
  if (type.kind === "PERMISSION") {
    if (isoDay(start) !== isoDay(end) || permissionHours(input.startTime ?? "", input.endTime ?? "") <= 0) out.push("LEAVE_TIME_REQUIRED");
  } else if (days <= 0) out.push("LEAVE_NO_WORKING_DAYS");
  if (type.maxDaysPerRequest && days > type.maxDaysPerRequest) out.push("LEAVE_EXCEEDS_MAX");
  if (type.requiresReason && !(input.reason ?? "").trim()) out.push("LEAVE_REASON_REQUIRED");
  if (input.enforceNotice && !noticeCheck(input.today, start, days, type, input.cal).ok) out.push("LEAVE_NOTICE_TOO_SHORT");
  if (type.minServiceMonths > 0 && serviceMonths(input.hireDate, start) < type.minServiceMonths) out.push("LEAVE_SERVICE_TOO_SHORT");
  if (type.oncePerService && input.takenBefore) out.push("LEAVE_ONCE_ONLY");
  return out;
}

/** When the supporting document is due: null when none is needed or it must already be attached. */
export function proofDueDate(start: Date, type: Pick<LeaveTypeRules, "requiresProof" | "proofDueDays">, cal: WorkCalendar) {
  return type.requiresProof && type.proofDueDays != null ? addWorkingDays(start, type.proofDueDays, cal) : null;
}
