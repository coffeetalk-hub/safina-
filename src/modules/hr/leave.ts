/** Leave requests, balances, confirmation emails and approval hooks. */
import { z } from "zod";
import { prisma, type Tx } from "@/lib/prisma";
import { can, type AppSession } from "@/core/auth/session";
import { orderByFrom, skipTake, type ColumnDef, type ListParams, type PagedResult } from "@/components/data-table/types";
import { nextDocumentNumber } from "@/core/numbering";
import { cancelApproval, sendsOwnApprovedNotice, submitForApproval } from "@/core/approvals/engine";
import { usersWithRoleCode } from "@/core/approvals/routing";
import { riyadhToday } from "@/core/approvals/working-time";
import { registerApprovalHooks, DOC_LINKS } from "@/modules/foundation/approvals/hooks";
import { notify } from "@/core/notifications";
import { annualLeaveDays, r2, serviceYears } from "./rules";
import { isoDay, isWorkingDay, leaveDays, leaveProblems, permissionHours, proofDueDate, returnDate, type WorkCalendar } from "./leave-rules";
import { leaveCancelled, leaveConfirmation, leaveRejected, type LeaveAudience, type LeaveMessageContext } from "./leave-messages";
import { getHrSettings } from "./settings";
import { empName, leaveViewScope, scopeEmployee, withEmployee } from "./employees";

const hhmm = z.string().regex(/^\d{2}:\d{2}$/).nullable().optional();
export const leaveSchema = z.object({ id: z.string().nullable().optional(), employeeId: z.string().nullable().optional(), leaveTypeId: z.string().min(1), startDate: z.string().min(10), endDate: z.string().min(10), startTime: hhmm, endTime: hhmm, reason: z.string().max(1000).nullable().optional() });

/** Weekend days and public holidays of a company: what counts as a working day. */
export async function workCalendar(companyId: string): Promise<WorkCalendar> {
  const [s, hols] = await Promise.all([getHrSettings(companyId), prisma.publicHoliday.findMany({ where: { companyId }, select: { date: true } })]);
  return { weekendDays: s.weekendDays, holidays: new Set(hols.map((h) => isoDay(h.date))) };
}

async function where(session: AppSession, p: ListParams) {
  const w: Record<string, unknown> = { companyId: session.companyId };
  const scope = await leaveViewScope(session);
  if (!scope.all) w.employeeId = { in: [...(scope.own ? [scope.own] : []), ...scope.team] };
  if (p.filters.employeeId && scope.all) w.employeeId = p.filters.employeeId;
  if (p.filters.status) w.status = p.filters.status;
  if (p.filters.leaveTypeId) w.leaveTypeId = p.filters.leaveTypeId;
  if (p.filters.from || p.filters.to) w.startDate = { gte: p.filters.from ? new Date(p.filters.from) : undefined, lte: p.filters.to ? new Date(p.filters.to) : undefined };
  if (p.q) w.OR = [{ number: { contains: p.q, mode: "insensitive" } }, ...(scope.all ? [{ reason: { contains: p.q, mode: "insensitive" } }] : [])];
  return w;
}
const include = { leaveType: { select: { code: true, kind: true, nameAr: true, nameEn: true, isPaid: true } } };
export async function listLeave(session: AppSession, p: ListParams): Promise<PagedResult<Record<string, unknown>>> {
  const w = await where(session, p);
  const [rows, total] = await Promise.all([prisma.leaveRequest.findMany({ where: w, orderBy: orderByFrom(p.sort, ["number", "startDate", "endDate", "days", "status"], { startDate: "desc" }), ...skipTake(p), include }), prisma.leaveRequest.count({ where: w })]);
  return { rows: await withEmployee(session.companyId, rows), total, page: p.page, pageSize: p.pageSize };
}
export async function allLeave(session: AppSession, p: ListParams) { return withEmployee(session.companyId, await prisma.leaveRequest.findMany({ where: await where(session, p), orderBy: { startDate: "desc" }, take: 10_000, include })); }

/** Ensure the yearly balance rows exist for an employee (entitlement from service years / leave type). */
export async function ensureBalances(companyId: string, employeeId: string, year: number) {
  const [emp, types, s] = await Promise.all([prisma.employee.findUnique({ where: { id: employeeId }, select: { hireDate: true } }), prisma.leaveType.findMany({ where: { companyId, isActive: true, entitlementDays: { gt: 0 } } }), getHrSettings(companyId)]);
  if (!emp) return [];
  const yearStart = new Date(Date.UTC(year, 0, 1)); const yearEnd = new Date(Date.UTC(year, 11, 31));
  const years = emp.hireDate ? serviceYears(emp.hireDate, yearEnd) : 0;
  for (const t of types) {
    let entitled = t.code === "ANNUAL" ? annualLeaveDays(years, s.annualLeaveDays, s.annualLeaveDaysAfter5y) : t.entitlementDays;
    if (emp.hireDate && emp.hireDate > yearStart && t.code === "ANNUAL") entitled = Math.round((entitled * (12 - emp.hireDate.getUTCMonth())) / 12 * 100) / 100; // pro-rata hire year
    await prisma.leaveBalance.upsert({ where: { employeeId_leaveTypeId_year: { employeeId, leaveTypeId: t.id, year } }, create: { companyId, employeeId, leaveTypeId: t.id, year, entitled }, update: { entitled } });
  }
  return prisma.leaveBalance.findMany({ where: { employeeId, year }, include: { leaveType: true } });
}
export async function balancesFor(companyId: string, employeeId: string, year = new Date().getUTCFullYear()) {
  const rows = await ensureBalances(companyId, employeeId, year);
  return rows.map((b) => ({ ...b, remaining: Number(b.entitled) + Number(b.carried) + Number(b.adjusted) - Number(b.taken) }));
}
export async function adjustBalance(session: AppSession, input: { employeeId: string; leaveTypeId: string; year: number; adjusted: number; carried: number }) {
  await ensureBalances(session.companyId, input.employeeId, input.year);
  return prisma.leaveBalance.update({ where: { employeeId_leaveTypeId_year: { employeeId: input.employeeId, leaveTypeId: input.leaveTypeId, year: input.year } }, data: { adjusted: input.adjusted, carried: input.carried } });
}

type TypeRow = NonNullable<Awaited<ReturnType<typeof prisma.leaveType.findFirst>>>;

/** The leave type whose balance a request uses: its own, or another one (emergency leave is taken from annual). Null when nothing is deducted. */
async function balanceType(type: TypeRow) {
  if (!type.deductsBalance) return null;
  if (!type.balanceTypeCode || type.balanceTypeCode === type.code) return type;
  return (await prisma.leaveType.findFirst({ where: { companyId: type.companyId, code: type.balanceTypeCode } })) ?? type;
}

/** Days, hours and rule checks for a request. Throws the first problem found. */
async function checkRequest(session: AppSession, input: { id?: string | null; employeeId: string; type: TypeRow; start: Date; end: Date; startTime?: string | null; endTime?: string | null; reason?: string | null }) {
  const { type, start, end, employeeId } = input;
  const [s, cal, emp] = await Promise.all([getHrSettings(session.companyId), workCalendar(session.companyId), prisma.employee.findUnique({ where: { id: employeeId }, select: { hireDate: true } })]);
  const permission = type.kind === "PERMISSION";
  const hours = permission ? permissionHours(input.startTime ?? "", input.endTime ?? "") : null;
  // A short permission is stored as the share of a working day it takes.
  const days = permission ? Math.max(hours ? 0.01 : 0, r2((hours ?? 0) / Number(s.dailyHours))) : leaveDays(start, end, type, cal);
  const others = { employeeId, NOT: input.id ? { id: input.id } : undefined };
  const takenBefore = type.oncePerService ? (await prisma.leaveRequest.count({ where: { ...others, leaveTypeId: type.id, status: { in: ["PENDING_APPROVAL", "APPROVED"] } } })) > 0 : false;
  // HR may file for an employee with less notice than the type asks (an emergency, a late entry).
  const enforceNotice = s.leaveEnforceNotice && !can(session, "hr.leave:create");
  const problems = leaveProblems({ type, start, end, days, reason: input.reason ?? null, today: riyadhToday(), cal, hireDate: emp?.hireDate ?? null, takenBefore, enforceNotice, startTime: input.startTime, endTime: input.endTime });
  if (problems.length) throw new Error(problems[0]);
  const overlap = await prisma.leaveRequest.count({ where: { ...others, status: { in: ["PENDING_APPROVAL", "APPROVED"] }, startDate: { lte: end }, endDate: { gte: start } } });
  if (overlap) throw new Error("LEAVE_OVERLAP");
  const from = await balanceType(type);
  if (from) {
    const bal = (await balancesFor(session.companyId, employeeId, start.getUTCFullYear())).find((b) => b.leaveTypeId === from.id);
    if (bal && bal.remaining < days && from.code !== "SICK") throw new Error("LEAVE_INSUFFICIENT_BALANCE");
  }
  return { days, hours, proofDue: proofDueDate(start, type, cal) };
}

export async function saveLeave(session: AppSession, input: z.infer<typeof leaveSchema>) {
  const employeeId = await scopeEmployee(session, "leave", input.employeeId);
  const type = await prisma.leaveType.findFirst({ where: { id: input.leaveTypeId, companyId: session.companyId } });
  if (!type) throw new Error("NOT_FOUND");
  const start = new Date(input.startDate), end = new Date(type.kind === "PERMISSION" ? input.startDate : input.endDate);
  const permission = type.kind === "PERMISSION";
  const c = await checkRequest(session, { id: input.id, employeeId, type, start, end, startTime: input.startTime, endTime: input.endTime, reason: input.reason });
  const data = { employeeId, leaveTypeId: type.id, startDate: start, endDate: end, days: c.days, hours: c.hours, startTime: permission ? input.startTime ?? null : null, endTime: permission ? input.endTime ?? null : null, proofDueDate: c.proofDue, reason: input.reason ?? null, updatedById: session.userId };
  return prisma.$transaction(async (tx) => {
    if (input.id) {
      const ex = await tx.leaveRequest.findFirst({ where: { id: input.id, companyId: session.companyId } });
      if (!ex || !["DRAFT", "REJECTED"].includes(ex.status)) throw new Error("NOT_DRAFT");
      await scopeEmployee(session, "leave", ex.employeeId);
      return tx.leaveRequest.update({ where: { id: input.id }, data: { ...data, status: "DRAFT" } });
    }
    const number = await nextDocumentNumber(tx, session.companyId, "LEAVE", start);
    return tx.leaveRequest.create({ data: { ...data, companyId: session.companyId, number, createdById: session.userId } });
  });
}

const hasProof = async (tx: Tx, companyId: string, id: string) => (await tx.attachment.count({ where: { companyId, entityType: "LeaveRequest", entityId: id, deletedAt: null } })) > 0;

/**
 * The confirmation after final approval. Each person gets one message, the fullest they are entitled to:
 * the employee, then HR, then the line manager (no reason), then the department (name and dates only).
 */
async function sendConfirmation(tx: Tx, id: string) {
  const r = await tx.leaveRequest.findUnique({ where: { id }, include: { leaveType: true } });
  if (!r) return;
  const emp = await tx.employee.findUnique({ where: { id: r.employeeId }, select: { userId: true, managerId: true, departmentId: true, firstNameAr: true, lastNameAr: true, firstNameEn: true, lastNameEn: true } });
  if (!emp) return;
  const [s, cal, from] = await Promise.all([getHrSettings(r.companyId), workCalendar(r.companyId), balanceType(r.leaveType)]);
  let remaining: number | null = null;
  if (from) {
    const b = await tx.leaveBalance.findUnique({ where: { employeeId_leaveTypeId_year: { employeeId: r.employeeId, leaveTypeId: from.id, year: r.startDate.getUTCFullYear() } } });
    if (b) remaining = r2(Number(b.entitled) + Number(b.carried) + Number(b.adjusted) - Number(b.taken));
  }
  const name = empName(emp);
  const ctx: LeaveMessageContext = {
    kind: r.leaveType.kind, number: r.number, employee: { ar: name.nameAr, en: name.nameEn }, type: { ar: r.leaveType.nameAr, en: r.leaveType.nameEn },
    startDate: isoDay(r.startDate), endDate: isoDay(r.endDate), returnDate: isoDay(returnDate(r.endDate, cal)), days: Number(r.days),
    startTime: r.startTime, endTime: r.endTime, hours: r.hours == null ? null : Number(r.hours), remaining,
    balanceOf: from && from.id !== r.leaveTypeId ? { ar: from.nameAr, en: from.nameEn } : null, reason: r.reason,
    proofDueDate: r.proofDueDate && !(await hasProof(tx, r.companyId, r.id)) ? isoDay(r.proofDueDate) : null,
  };
  const told = new Set<string>();
  const send = async (userId: string | null | undefined, audience: LeaveAudience) => {
    if (!userId || told.has(userId)) return;
    told.add(userId);
    await notify(tx, { companyId: r.companyId, userId, type: audience === "TEAM" ? "LEAVE_TEAM" : "LEAVE_APPROVED", ...leaveConfirmation(audience, ctx), link: audience === "TEAM" ? "/hr/leave/calendar" : `/hr/leave/${r.id}`, entityType: "LeaveRequest", entityId: r.id, email: true });
  };
  await send(emp.userId, "EMPLOYEE");
  for (const u of await usersWithRoleCode(tx, r.companyId, "HR")) await send(u, "HR");
  if (emp.managerId) await send((await tx.employee.findUnique({ where: { id: emp.managerId }, select: { userId: true } }))?.userId, "MANAGER");
  // A two-hour permission is not worth an email to the whole department.
  if (s.leaveEmailTeam && r.leaveType.kind !== "PERMISSION") {
    const peers = emp.departmentId ? { departmentId: emp.departmentId } : emp.managerId ? { managerId: emp.managerId } : null;
    if (peers) for (const p of await tx.employee.findMany({ where: { companyId: r.companyId, ...peers, status: "ACTIVE", userId: { not: null } }, select: { userId: true } })) await send(p.userId, "TEAM");
  }
}

/** Calendar days of a request that attendance should show: every day for leave, working days for remote work, none for a short permission. */
function attendanceDays(r: { startDate: Date; endDate: Date }, kind: string, cal: WorkCalendar) {
  const out: Date[] = [];
  if (kind === "PERMISSION") return out;
  for (let d = new Date(r.startDate); d <= r.endDate; d.setUTCDate(d.getUTCDate() + 1)) {
    if (kind === "REMOTE" && !isWorkingDay(d, cal)) continue;
    out.push(new Date(d));
  }
  return out;
}

async function applyApproved(tx: Tx, id: string) {
  const r = await tx.leaveRequest.findUnique({ where: { id }, include: { leaveType: true } });
  if (!r) return;
  const from = await balanceType(r.leaveType);
  if (from) {
    const year = r.startDate.getUTCFullYear();
    await ensureBalances(r.companyId, r.employeeId, year);
    await tx.leaveBalance.updateMany({ where: { employeeId: r.employeeId, leaveTypeId: from.id, year }, data: { taken: { increment: r.days } } });
  }
  const remote = r.leaveType.kind === "REMOTE";
  for (const day of attendanceDays(r, r.leaveType.kind, await workCalendar(r.companyId))) {
    await tx.attendanceRecord.upsert({
      where: { employeeId_day: { employeeId: r.employeeId, day } },
      create: { companyId: r.companyId, employeeId: r.employeeId, day, status: remote ? "REMOTE" : "LEAVE", notes: r.number },
      // Remote work keeps any punches of that day; leave clears them.
      update: remote ? { status: "REMOTE", notes: r.number } : { status: "LEAVE", checkIn: null, checkOut: null, punchInAt: null, punchOutAt: null, workedHrs: 0, lateMin: 0, earlyMin: 0, overtimeHrs: 0, notes: r.number },
    });
  }
  await sendConfirmation(tx, id);
}
async function revertApproved(tx: Tx, id: string) {
  const r = await tx.leaveRequest.findUnique({ where: { id }, include: { leaveType: true } });
  if (!r) return;
  const from = await balanceType(r.leaveType);
  if (from) await tx.leaveBalance.updateMany({ where: { employeeId: r.employeeId, leaveTypeId: from.id, year: r.startDate.getUTCFullYear() }, data: { taken: { decrement: r.days } } });
  await tx.attendanceRecord.deleteMany({ where: { employeeId: r.employeeId, status: { in: ["LEAVE", "REMOTE"] }, notes: r.number } });
}
/** Submit: approval policy LEAVE, else approve immediately (types with requiresApproval=false also auto-approve). */
export async function submitLeave(session: AppSession, id: string) {
  const draft = await prisma.leaveRequest.findFirst({ where: { id, companyId: session.companyId }, include: { leaveType: true } });
  if (!draft) throw new Error("NOT_FOUND");
  await scopeEmployee(session, "leave", draft.employeeId);
  if (!["DRAFT", "REJECTED"].includes(draft.status)) throw new Error("NOT_DRAFT");
  // The rules are checked again: a draft may have waited past its notice, or the balance may have changed.
  await checkRequest(session, { id, employeeId: draft.employeeId, type: draft.leaveType, start: draft.startDate, end: draft.endDate, startTime: draft.startTime, endTime: draft.endTime, reason: draft.reason });
  return prisma.$transaction(async (tx) => {
    const r = await tx.leaveRequest.findFirst({ where: { id, companyId: session.companyId }, include: { leaveType: true } });
    if (!r || !["DRAFT", "REJECTED"].includes(r.status)) throw new Error("NOT_DRAFT");
    if (r.leaveType.requiresProof && r.leaveType.proofDueDays == null && !(await hasProof(tx, r.companyId, id))) throw new Error("LEAVE_PROOF_REQUIRED");
    const req = r.leaveType.requiresApproval ? await submitForApproval(tx, { companyId: session.companyId, docType: "LEAVE", docId: r.id, docNumber: r.number, amount: r.days, requestedById: session.userId, subjectEmployeeId: r.employeeId, link: `/hr/leave/${r.id}` }) : null;
    if (req) { await tx.leaveRequest.update({ where: { id }, data: { status: "PENDING_APPROVAL", updatedById: session.userId } }); return { status: "PENDING_APPROVAL" }; }
    await tx.leaveRequest.update({ where: { id }, data: { status: "APPROVED", decidedAt: new Date(), decidedById: session.userId, updatedById: session.userId } });
    await applyApproved(tx, id);
    return { status: "APPROVED" };
  });
}
/** HR direct decision (hr.leave:approve) outside the policy inbox. The employee is told either way. */
export async function decideLeave(session: AppSession, id: string, decision: "APPROVED" | "REJECTED") {
  return prisma.$transaction(async (tx) => {
    const r = await tx.leaveRequest.findFirst({ where: { id, companyId: session.companyId }, include: { leaveType: true } });
    if (!r || !["DRAFT", "PENDING_APPROVAL"].includes(r.status)) throw new Error("INVALID_TRANSITION");
    await tx.approvalRequest.updateMany({ where: { docType: "LEAVE", docId: id, status: "PENDING" }, data: { status: "CANCELLED" } });
    await tx.leaveRequest.update({ where: { id }, data: { status: decision, decidedAt: new Date(), decidedById: session.userId, updatedById: session.userId } });
    if (decision === "APPROVED") await applyApproved(tx, id);
    else {
      const emp = await tx.employee.findUnique({ where: { id: r.employeeId }, select: { userId: true } });
      if (emp?.userId) await notify(tx, { companyId: r.companyId, userId: emp.userId, type: "LEAVE_REJECTED", ...leaveRejected({ kind: r.leaveType.kind, number: r.number, type: { ar: r.leaveType.nameAr, en: r.leaveType.nameEn }, startDate: isoDay(r.startDate), endDate: isoDay(r.endDate), startTime: r.startTime, endTime: r.endTime }), link: `/hr/leave/${r.id}`, entityType: "LeaveRequest", entityId: r.id, email: true });
    }
    return { status: decision };
  });
}
export async function cancelLeave(session: AppSession, id: string) {
  return prisma.$transaction(async (tx) => {
    const r = await tx.leaveRequest.findFirst({ where: { id, companyId: session.companyId }, include: { leaveType: true } });
    if (!r || r.status === "CANCELLED") throw new Error("INVALID_TRANSITION");
    await scopeEmployee(session, "leave", r.employeeId);
    if (r.status === "APPROVED") {
      if (r.startDate <= new Date() && !session.permissions.has("hr.leave:approve") && !session.permissions.has("*")) throw new Error("INVALID_TRANSITION");
      await revertApproved(tx, id);
      // Everyone who was sent the full confirmation hears that it no longer holds.
      const emp = await tx.employee.findUnique({ where: { id: r.employeeId }, select: { userId: true, managerId: true, firstNameAr: true, lastNameAr: true, firstNameEn: true, lastNameEn: true } });
      if (emp) {
        const name = empName(emp);
        const msg = leaveCancelled({ number: r.number, employee: { ar: name.nameAr, en: name.nameEn }, startDate: isoDay(r.startDate), endDate: isoDay(r.endDate) });
        const manager = emp.managerId ? (await tx.employee.findUnique({ where: { id: emp.managerId }, select: { userId: true } }))?.userId : null;
        const to = new Set([emp.userId, manager, ...(await usersWithRoleCode(tx, r.companyId, "HR"))].filter((u): u is string => Boolean(u) && u !== session.userId));
        for (const userId of to) await notify(tx, { companyId: r.companyId, userId, type: "LEAVE_CANCELLED", ...msg, link: `/hr/leave/${r.id}`, entityType: "LeaveRequest", entityId: r.id, email: true });
      }
    }
    await cancelApproval(tx, { docType: "LEAVE", docId: id, byUserId: session.userId });
    return tx.leaveRequest.update({ where: { id }, data: { status: "CANCELLED", updatedById: session.userId } });
  });
}

/**
 * Who is away in a month. HR sees everyone with the leave type. Anyone else sees their department
 * and the people who report to them: name and dates only, with the type shown just for their own
 * leave and their direct reports'.
 */
export async function teamCalendar(session: AppSession, year: number, month: number) {
  const scope = await leaveViewScope(session);
  const from = new Date(Date.UTC(year, month - 1, 1)), to = new Date(Date.UTC(year, month, 0));
  const select = { id: true, firstNameAr: true, lastNameAr: true, firstNameEn: true, lastNameEn: true } as const;
  let people: { id: string; firstNameAr: string; lastNameAr: string; firstNameEn: string; lastNameEn: string }[] = [];
  if (scope.all) people = await prisma.employee.findMany({ where: { companyId: session.companyId, status: { in: ["ACTIVE", "ON_LEAVE"] } }, select, orderBy: { firstNameEn: "asc" } });
  else if (scope.own) {
    const me = await prisma.employee.findUnique({ where: { id: scope.own }, select: { departmentId: true } });
    people = await prisma.employee.findMany({ where: { companyId: session.companyId, status: { in: ["ACTIVE", "ON_LEAVE"] }, OR: [{ id: { in: [scope.own, ...scope.team] } }, ...(me?.departmentId ? [{ departmentId: me.departmentId }] : [])] }, select, orderBy: { firstNameEn: "asc" } });
  }
  const detailed = new Set(scope.all ? people.map((p) => p.id) : [...(scope.own ? [scope.own] : []), ...scope.team]);
  const rows = await prisma.leaveRequest.findMany({ where: { companyId: session.companyId, employeeId: { in: people.map((p) => p.id) }, status: "APPROVED", startDate: { lte: to }, endDate: { gte: from } }, include: { leaveType: { select: { kind: true, nameAr: true, nameEn: true } } }, orderBy: { startDate: "asc" } });
  return {
    people: people.map((p) => ({ id: p.id, ...empName(p) })),
    entries: rows.map((r) => {
      const open = detailed.has(r.employeeId);
      return { employeeId: r.employeeId, startDate: isoDay(r.startDate), endDate: isoDay(r.endDate), kind: r.leaveType.kind, startTime: r.startTime, endTime: r.endTime, id: open ? r.id : null, typeAr: open ? r.leaveType.nameAr : null, typeEn: open ? r.leaveType.nameEn : null };
    }),
  };
}

export function leaveColumns(tf: (k: string) => string, t: (k: string) => string): ColumnDef[] {
  return [
    { key: "number", label: tf("number"), sortable: true }, { key: "employee", label: t("employee"), bilingual: "employee" },
    { key: "leaveType", label: t("leaveType"), bilingual: "leaveType.name" },
    { key: "startDate", label: tf("startDate"), type: "date", sortable: true }, { key: "endDate", label: tf("endDate"), type: "date", sortable: true },
    { key: "days", label: t("days"), type: "number", align: "end", sortable: true }, { key: "reason", label: t("reason"), hidden: true },
    { key: "status", label: tf("status"), type: "enum", enumName: "LeaveStatus", tones: { DRAFT: "secondary", PENDING_APPROVAL: "warning", APPROVED: "success", REJECTED: "destructive", CANCELLED: "destructive" } },
  ];
}
// Leave sends its own confirmation with dates, return date and balance.
sendsOwnApprovedNotice("LEAVE");
registerApprovalHooks("LEAVE", {
  onApproved: async (tx, req) => { await tx.leaveRequest.update({ where: { id: req.docId }, data: { status: "APPROVED", decidedAt: new Date() } }); await applyApproved(tx, req.docId); },
  onRejected: async (tx, req) => { await tx.leaveRequest.update({ where: { id: req.docId }, data: { status: "REJECTED", decidedAt: new Date() } }); },
  // Returned for correction: back to a draft the employee can edit and send again.
  onReturned: async (tx, req) => { await tx.leaveRequest.update({ where: { id: req.docId }, data: { status: "DRAFT" } }); },
});
DOC_LINKS.LEAVE = (id) => `/hr/leave/${id}`;
