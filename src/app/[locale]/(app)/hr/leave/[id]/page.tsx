import { notFound } from "next/navigation";
import { attachmentRights, listForEntity } from "@/modules/foundation/attachments/service";
import { hrPage } from "@/modules/hr/page-helpers";
import { financeLookups } from "@/modules/finance/_shared/lookups";
import { can } from "@/core/auth/session";
import { prisma } from "@/lib/prisma";
import { getHrSettings, leaveTypes } from "@/modules/hr/settings";
import { allowedEmployeeIds, leaveViewScope, myEmployee, withEmployee } from "@/modules/hr/employees";
import { balancesFor, workCalendar } from "@/modules/hr/leave";
import { plain, parseListParams } from "@/components/data-table/types";
import { LeaveEditor, type TypeOpt } from "./client";

type TypeRow = { id: string; code: string; nameAr: string; nameEn: string; isActive: boolean; isPaid: boolean; deductsBalance: boolean; balanceTypeCode: string | null } & Omit<TypeOpt, "value" | "label" | "code" | "isPaid" | "balanceTypeId" | "max"> & { maxDaysPerRequest: number | null };

export default async function LeaveRequestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ employeeId?: string }> }) {
  const { id } = await params; const sp = await searchParams;
  const { session, locale, perms } = await hrPage("leave", undefined, { selfService: true });
  const [lk, types, me, settings, cal, scope] = await Promise.all([financeLookups(session.companyId, locale), leaveTypes.all(session, parseListParams({})), myEmployee(session), getHrSettings(session.companyId), workCalendar(session.companyId), leaveViewScope(session)]);
  const allowed = await allowedEmployeeIds(session, "leave");
  const canAttach = attachmentRights(session, "LeaveRequest");
  const rows = types as unknown as TypeRow[];
  const typeOpt = (x: TypeRow): TypeOpt => ({
    value: x.id, label: locale === "ar" ? x.nameAr : x.nameEn, code: x.code, max: x.maxDaysPerRequest, isPaid: x.isPaid,
    kind: x.kind, countsWorkingDays: x.countsWorkingDays, noticeDays: x.noticeDays, noticeWorkingDays: x.noticeWorkingDays, longLeaveDays: x.longLeaveDays, longLeaveNoticeDays: x.longLeaveNoticeDays,
    requiresProof: x.requiresProof, proofDueDays: x.proofDueDays, requiresReason: x.requiresReason, minServiceMonths: x.minServiceMonths, oncePerService: x.oncePerService,
    // Whose balance the request uses: its own, another type's (emergency → annual), or none.
    balanceTypeId: !x.deductsBalance ? null : (x.balanceTypeCode ? rows.find((o) => o.code === x.balanceTypeCode)?.id : null) ?? x.id,
  });
  const calendar = { weekendDays: cal.weekendDays, holidays: [...cal.holidays], dailyHours: Number(settings.dailyHours), enforceNotice: settings.leaveEnforceNotice && !can(session, "hr.leave:create") };
  const employeeOpts = allowed ? lk.employees.filter((e) => allowed.includes(e.value)) : lk.employees;
  const defaultEmp = allowed ? (allowed[0] ?? "") : (sp.employeeId ?? me?.id ?? "");
  if (id === "new") {
    const balances = defaultEmp ? await balancesFor(session.companyId, defaultEmp) : [];
    return <LeaveEditor doc={null} employees={employeeOpts} types={rows.filter((x) => x.isActive).map(typeOpt)} defaultEmployeeId={defaultEmp} balances={plain(balances)} perms={perms} attachments={[]} canAttach={canAttach} calendar={calendar} restricted={false} />;
  }
  const r = await prisma.leaveRequest.findFirst({ where: { id, companyId: session.companyId }, include: { leaveType: true } });
  if (!r || !(scope.all || r.employeeId === scope.own || scope.team.includes(r.employeeId))) notFound();
  // A line manager reading a team member's request sees what they approve, not the reason or the documents.
  const restricted = !scope.all && r.employeeId !== scope.own;
  const [row] = await withEmployee(session.companyId, [r]);
  const balances = await balancesFor(session.companyId, r.employeeId, r.startDate.getUTCFullYear());
  const attachments = restricted ? [] : await listForEntity(session.companyId, "LeaveRequest", id);
  const history = await prisma.approvalRequest.findMany({ where: { docType: "LEAVE", docId: id }, include: { actions: { include: { user: { select: { nameAr: true, nameEn: true } } }, orderBy: { at: "asc" } } }, orderBy: { createdAt: "desc" }, take: 1 });
  const doc = { ...row, reason: restricted ? null : row.reason, approvals: (history[0]?.actions ?? []).map((a) => (restricted ? { ...a, comment: null } : a)) };
  const employees = restricted ? [{ value: r.employeeId, label: locale === "ar" ? row.employeeAr : row.employeeEn }] : employeeOpts;
  return <LeaveEditor doc={plain(doc)} employees={employees} types={rows.filter((x) => x.isActive || x.id === r.leaveTypeId).map(typeOpt)} defaultEmployeeId={r.employeeId} balances={plain(balances)} perms={restricted ? { create: false, edit: false, delete: false, approve: false, allEmployees: false } : perms} attachments={plain(attachments)} canAttach={restricted ? { upload: false, delete: false } : canAttach} calendar={calendar} restricted={restricted} />;
}
