import { describe, expect, it } from "vitest";
import { addWorkingDays, leaveDays, leaveProblems, noticeCheck, permissionHours, proofDueDate, returnDate, serviceMonths, workingDays, type LeaveTypeRules, type WorkCalendar } from "@/modules/hr/leave-rules";
import { leaveCancelled, leaveConfirmation, leaveRejected, type LeaveMessageContext } from "@/modules/hr/leave-messages";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
// June 2026: 1 June is a Monday. Weekend Friday and Saturday; one holiday on Tuesday 9 June.
const cal: WorkCalendar = { weekendDays: "FRI,SAT", holidays: new Set(["2026-06-09"]) };
const base: LeaveTypeRules = { kind: "LEAVE", countsWorkingDays: false, noticeDays: 0, noticeWorkingDays: true, longLeaveDays: null, longLeaveNoticeDays: null, requiresProof: false, proofDueDays: null, requiresReason: false, minServiceMonths: 0, oncePerService: false, maxDaysPerRequest: null };
const annual: LeaveTypeRules = { ...base, noticeDays: 5, longLeaveDays: 10, longLeaveNoticeDays: 30 };
const check = (over: Partial<Parameters<typeof leaveProblems>[0]>) => leaveProblems({ type: base, start: d("2026-06-14"), end: d("2026-06-15"), days: 2, reason: null, today: d("2026-06-01"), cal, hireDate: d("2020-01-01"), takenBefore: false, enforceNotice: true, ...over });

describe("leave day counting", () => {
  it("counts calendar days by default", () => {
    expect(leaveDays(d("2026-06-04"), d("2026-06-10"), base, cal)).toBe(7);
  });
  it("skips weekend days and holidays for types that count working days", () => {
    // Thu 4, [Fri 5, Sat 6], Sun 7, Mon 8, [Tue 9 holiday], Wed 10
    expect(leaveDays(d("2026-06-04"), d("2026-06-10"), { ...base, countsWorkingDays: true }, cal)).toBe(4);
    expect(workingDays(d("2026-06-05"), d("2026-06-06"), cal)).toBe(0);
  });
  it("always counts remote work in working days", () => {
    expect(leaveDays(d("2026-06-04"), d("2026-06-07"), { ...base, kind: "REMOTE" }, cal)).toBe(2);
  });
  it("gives zero when the end is before the start", () => {
    expect(leaveDays(d("2026-06-10"), d("2026-06-04"), base, cal)).toBe(0);
  });
});

describe("return date and document deadline", () => {
  it("returns on the next working day, past the weekend and a holiday", () => {
    expect(returnDate(d("2026-06-04"), cal).toISOString().slice(0, 10)).toBe("2026-06-07");
    expect(returnDate(d("2026-06-08"), cal).toISOString().slice(0, 10)).toBe("2026-06-10");
  });
  it("adds working days", () => {
    expect(addWorkingDays(d("2026-06-04"), 3, cal).toISOString().slice(0, 10)).toBe("2026-06-10");
  });
  it("sets the document deadline only when the type allows it later", () => {
    expect(proofDueDate(d("2026-06-04"), { requiresProof: true, proofDueDays: 3 }, cal)?.toISOString().slice(0, 10)).toBe("2026-06-10");
    expect(proofDueDate(d("2026-06-04"), { requiresProof: true, proofDueDays: null }, cal)).toBeNull();
    expect(proofDueDate(d("2026-06-04"), { requiresProof: false, proofDueDays: 3 }, cal)).toBeNull();
  });
});

describe("notice", () => {
  it("counts working days between today and the first day", () => {
    // Today Mon 1 June, start Mon 8 June: Tue 2, Wed 3, Thu 4, Sun 7, Mon 8 = 5
    expect(noticeCheck(d("2026-06-01"), d("2026-06-08"), 3, annual, cal)).toMatchObject({ required: 5, given: 5, ok: true, working: true });
    expect(noticeCheck(d("2026-06-01"), d("2026-06-07"), 3, annual, cal)).toMatchObject({ given: 4, ok: false });
  });
  it("asks for the longer, calendar-day notice on long leave", () => {
    expect(noticeCheck(d("2026-06-01"), d("2026-06-20"), 10, annual, cal)).toMatchObject({ required: 30, given: 19, ok: false, working: false });
    expect(noticeCheck(d("2026-06-01"), d("2026-07-01"), 10, annual, cal)).toMatchObject({ required: 30, given: 30, ok: true });
    expect(noticeCheck(d("2026-06-01"), d("2026-06-08"), 9, annual, cal).required).toBe(5);
  });
  it("needs nothing when the type has no notice, even for a past date", () => {
    expect(noticeCheck(d("2026-06-10"), d("2026-06-01"), 2, base, cal).ok).toBe(true);
  });
});

describe("request checks", () => {
  it("passes a plain request", () => expect(check({})).toEqual([]));
  it("refuses short notice for employees and lets HR through", () => {
    expect(check({ type: annual, start: d("2026-06-03"), end: d("2026-06-04") })).toContain("LEAVE_NOTICE_TOO_SHORT");
    expect(check({ type: annual, start: d("2026-06-03"), end: d("2026-06-04"), enforceNotice: false })).toEqual([]);
  });
  it("needs a reason when the type says so", () => {
    expect(check({ type: { ...base, requiresReason: true }, reason: "  " })).toEqual(["LEAVE_REASON_REQUIRED"]);
    expect(check({ type: { ...base, requiresReason: true }, reason: "Family matter" })).toEqual([]);
  });
  it("applies the Hajj rules: two years of service, once only", () => {
    const hajj = { ...base, minServiceMonths: 24, oncePerService: true };
    expect(check({ type: hajj, hireDate: d("2025-01-01") })).toEqual(["LEAVE_SERVICE_TOO_SHORT"]);
    expect(check({ type: hajj, hireDate: null })).toEqual(["LEAVE_SERVICE_TOO_SHORT"]);
    expect(check({ type: hajj, takenBefore: true })).toEqual(["LEAVE_ONCE_ONLY"]);
    expect(check({ type: hajj })).toEqual([]);
  });
  it("enforces the maximum per request", () => {
    expect(check({ type: { ...base, maxDaysPerRequest: 3 }, days: 4 })).toEqual(["LEAVE_EXCEEDS_MAX"]);
  });
  it("refuses dates with no working day when the type counts working days", () => {
    expect(check({ type: { ...base, countsWorkingDays: true }, start: d("2026-06-05"), end: d("2026-06-06"), days: 0 })).toEqual(["LEAVE_NO_WORKING_DAYS"]);
  });
  it("needs valid times on one day for a short permission", () => {
    const perm = { ...base, kind: "PERMISSION" as const };
    expect(check({ type: perm, start: d("2026-06-14"), end: d("2026-06-14"), days: 0.25, startTime: "10:00", endTime: "12:00" })).toEqual([]);
    expect(check({ type: perm, start: d("2026-06-14"), end: d("2026-06-14"), days: 0, startTime: "12:00", endTime: "10:00" })).toEqual(["LEAVE_TIME_REQUIRED"]);
    expect(check({ type: perm, start: d("2026-06-14"), end: d("2026-06-15"), days: 0.25, startTime: "10:00", endTime: "12:00" })).toEqual(["LEAVE_TIME_REQUIRED"]);
  });
  it("counts permission hours and service months", () => {
    expect(permissionHours("10:00", "12:30")).toBe(2.5);
    expect(permissionHours("", "12:30")).toBe(0);
    expect(serviceMonths(d("2024-06-01"), d("2026-06-01"))).toBe(24);
    expect(serviceMonths(d("2024-06-15"), d("2026-06-01"))).toBe(23);
  });
});

describe("confirmation email", () => {
  const ctx: LeaveMessageContext = { kind: "LEAVE", number: "LV-0007", employee: { ar: "سارة أحمد", en: "Sara Ahmed" }, type: { ar: "إجازة مرضية", en: "Sick leave" }, startDate: "2026-06-04", endDate: "2026-06-08", returnDate: "2026-06-10", days: 5, remaining: 115, reason: "Surgery", proofDueDate: "2026-06-10" };

  it("gives the employee type, dates, days, return date and remaining balance", () => {
    const m = leaveConfirmation("EMPLOYEE", ctx);
    for (const part of ["Sick leave", "2026-06-04 to 2026-06-08", "Days: 5", "Return date: 2026-06-10", "Remaining balance: 115 days", "by 2026-06-10"]) expect(m.bodyEn).toContain(part);
    for (const part of ["إجازة مرضية", "من 2026-06-04 إلى 2026-06-08", "عدد الأيام: 5", "تاريخ العودة: 2026-06-10", "الرصيد المتبقي: 115 يوم"]) expect(m.bodyAr).toContain(part);
    expect(m.titleEn).toContain("LV-0007");
    expect(m.bodyEn).not.toContain("Surgery");
  });
  it("gives HR the reason as well", () => {
    const m = leaveConfirmation("HR", ctx);
    expect(m.bodyEn).toContain("Employee: Sara Ahmed");
    expect(m.bodyEn).toContain("Reason: Surgery");
    expect(m.bodyAr).toContain("السبب: Surgery");
  });
  it("gives the manager the confirmation without the reason or the document note", () => {
    const m = leaveConfirmation("MANAGER", ctx);
    expect(m.bodyEn).toContain("Return date: 2026-06-10");
    expect(m.bodyEn).not.toContain("Surgery");
    expect(m.bodyEn).not.toContain("supporting document");
    expect(m.bodyAr).not.toContain("المستند");
  });
  it("gives the team the name and dates only, never the type, reason or balance", () => {
    const m = leaveConfirmation("TEAM", ctx);
    const all = [m.titleEn, m.bodyEn, m.titleAr, m.bodyAr].join("\n");
    expect(m.bodyEn).toContain("Sara Ahmed will be away");
    expect(m.bodyEn).toContain("Back on: 2026-06-10");
    for (const hidden of ["Sick", "مرضية", "Surgery", "115", "LV-0007"]) expect(all).not.toContain(hidden);
  });
  it("names the other type when the balance is taken from it", () => {
    const m = leaveConfirmation("EMPLOYEE", { ...ctx, type: { ar: "إجازة اضطرارية", en: "Emergency leave" }, balanceOf: { ar: "إجازة سنوية", en: "Annual leave" }, remaining: 12.5, proofDueDate: null });
    expect(m.bodyEn).toContain("Remaining balance (annual leave): 12.5 days");
    expect(m.bodyAr).toContain("الرصيد المتبقي (إجازة سنوية): 12.5 يوم");
  });
  it("describes a short permission in hours and remote work without a return date", () => {
    const perm = leaveConfirmation("EMPLOYEE", { ...ctx, kind: "PERMISSION", endDate: "2026-06-04", startTime: "10:00", endTime: "12:00", hours: 2, remaining: null, proofDueDate: null });
    expect(perm.bodyEn).toContain("2026-06-04, 10:00 to 12:00");
    expect(perm.bodyEn).toContain("Length: 2 hours");
    expect(perm.bodyEn).not.toContain("Return date");
    const remote = leaveConfirmation("TEAM", { ...ctx, kind: "REMOTE" });
    expect(remote.bodyEn).toContain("will work remotely");
    expect(remote.bodyEn).not.toContain("Back on");
  });
  it("words rejection and cancellation in both languages", () => {
    const r = leaveRejected({ kind: "LEAVE", number: "LV-0007", type: ctx.type, startDate: "2026-06-04", endDate: "2026-06-04" });
    expect(r.titleEn).toBe("Your sick leave LV-0007 was rejected");
    expect(r.bodyAr).toContain("لم يُخصم شيء من رصيدك");
    const c = leaveCancelled({ number: "LV-0007", employee: ctx.employee, startDate: "2026-06-04", endDate: "2026-06-08" });
    expect(c.titleEn).toContain("was cancelled (Sara Ahmed)");
    expect(c.bodyAr).toContain("من 2026-06-04 إلى 2026-06-08");
  });
});
