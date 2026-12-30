import type { Db } from "@/lib/prisma";
import type { ApprovalSettings } from "./settings";
import { riyadhToday } from "./working-time";

export type ApproverType = "ROLE" | "USER" | "LINE_MANAGER" | "DEPARTMENT_HEAD";
export type StepRule = { approverType: ApproverType; roleId: string | null; userId: string | null };
export type Subject = { companyId: string; requestedById: string; subjectEmployeeId?: string | null };
/** `onBehalfOf[delegate] = approver they stand in for`. `direct` are the approvers before delegation. */
export type Resolved = { userIds: string[]; direct: string[]; onBehalfOf: Record<string, string> };

/**
 * Picks the approvers from ordered fallback tiers: the first tier that still has someone after
 * removing the excluded users wins. Delegates of those approvers may act as well.
 */
export function chooseApprovers(tiers: string[][], excluded: ReadonlySet<string>, delegations: { fromUserId: string; toUserId: string }[]): Resolved {
  for (const tier of tiers) {
    const direct = [...new Set(tier)].filter((u) => !excluded.has(u));
    if (direct.length === 0) continue;
    const userIds = [...direct];
    const onBehalfOf: Record<string, string> = {};
    for (const d of delegations) {
      if (!direct.includes(d.fromUserId) || excluded.has(d.toUserId) || userIds.includes(d.toUserId)) continue;
      userIds.push(d.toUserId);
      onBehalfOf[d.toUserId] = d.fromUserId;
    }
    return { userIds, direct, onBehalfOf };
  }
  return { userIds: [], direct: [], onBehalfOf: {} };
}

export async function usersWithRoleCode(db: Db, companyId: string, code: string): Promise<string[]> {
  const rows = await db.userCompanyRole.findMany({ where: { role: { companyId, code }, userCompany: { companyId } }, select: { userCompany: { select: { userId: true } } } });
  return rows.map((r) => r.userCompany.userId);
}

/** The employee a request is about: the named one, else the requester's own record in that company. */
export async function subjectEmployee(db: Db, subject: Subject) {
  const select = { id: true, userId: true, managerId: true, departmentId: true } as const;
  if (subject.subjectEmployeeId) return db.employee.findFirst({ where: { id: subject.subjectEmployeeId, companyId: subject.companyId }, select });
  return db.employee.findFirst({ where: { userId: subject.requestedById, companyId: subject.companyId }, select });
}

/** The user the request is about, who therefore may not approve it. */
export async function subjectUserId(db: Db, subject: Subject): Promise<string | null> {
  if (!subject.subjectEmployeeId) return subject.requestedById;
  return (await subjectEmployee(db, subject))?.userId ?? null;
}

async function lineManagerUser(db: Db, managerId: string | null): Promise<string[]> {
  if (!managerId) return [];
  const m = await db.employee.findFirst({ where: { id: managerId, isActive: true }, select: { userId: true } });
  return m?.userId ? [m.userId] : [];
}

/** Head of the employee's department, or of the nearest parent department that has another head. */
async function departmentHeadUser(db: Db, employeeId: string, departmentId: string | null): Promise<string[]> {
  let current = departmentId;
  for (let depth = 0; current && depth < 10; depth++) {
    const d: { parentId: string | null; headId: string | null; head: { userId: string | null } | null } | null = await db.department.findFirst({ where: { id: current }, select: { parentId: true, headId: true, head: { select: { userId: true } } } });
    if (!d) break;
    if (d.headId && d.headId !== employeeId && d.head?.userId) return [d.head.userId];
    current = d.parentId;
  }
  return [];
}

/**
 * Who may act on a step. Order of fallback: the step's own approver, then the CEO role, then
 * administrators, so a request never waits on nobody. With `blockSelfApproval` the person the
 * request is about is removed everywhere, including as someone's delegate.
 */
export async function resolveApprovers(db: Db, subject: Subject, step: StepRule, settings: ApprovalSettings): Promise<Resolved> {
  const emp = await subjectEmployee(db, subject);
  const self = subject.subjectEmployeeId ? (emp?.userId ?? null) : subject.requestedById;
  const excluded = new Set<string>(settings.blockSelfApproval && self ? [self] : []);

  let base: string[] = [];
  if (step.approverType === "USER") base = step.userId ? [step.userId] : [];
  else if (step.approverType === "ROLE") {
    if (step.roleId) {
      const rows = await db.userCompanyRole.findMany({ where: { roleId: step.roleId, userCompany: { companyId: subject.companyId } }, select: { userCompany: { select: { userId: true } } } });
      base = rows.map((r) => r.userCompany.userId);
    }
  } else if (emp) {
    const headsADepartment = settings.departmentHeadsToCeo && (await db.department.count({ where: { companyId: subject.companyId, headId: emp.id, isActive: true } })) > 0;
    if (!headsADepartment) base = step.approverType === "LINE_MANAGER" ? await lineManagerUser(db, emp.managerId) : await departmentHeadUser(db, emp.id, emp.departmentId);
  }

  const [ceo, admins] = await Promise.all([usersWithRoleCode(db, subject.companyId, "CEO"), usersWithRoleCode(db, subject.companyId, "ADMIN")]);
  const candidates = [...new Set([...base, ...ceo, ...admins])];
  const active = new Set((await db.user.findMany({ where: { id: { in: candidates }, isActive: true }, select: { id: true } })).map((u) => u.id));
  const tiers = [base, ceo, admins].map((t) => t.filter((u) => active.has(u)));

  const today = riyadhToday();
  const delegations = await db.approvalDelegation.findMany({
    where: { companyId: subject.companyId, fromUserId: { in: candidates }, revokedAt: null, startDate: { lte: today }, endDate: { gte: today } },
    select: { fromUserId: true, toUserId: true },
  });
  const activeDelegates = new Set((await db.user.findMany({ where: { id: { in: delegations.map((d) => d.toUserId) }, isActive: true }, select: { id: true } })).map((u) => u.id));
  return chooseApprovers(tiers, excluded, delegations.filter((d) => activeDelegates.has(d.toUserId)));
}

/** Where a waiting step goes next: each approver's own line manager, else the CEO role. */
export async function escalationTargets(db: Db, subject: Subject, current: Resolved, settings: ApprovalSettings): Promise<string[]> {
  const self = await subjectUserId(db, subject);
  const out = new Set<string>();
  for (const approver of current.direct) {
    const e = await db.employee.findFirst({ where: { userId: approver, companyId: subject.companyId }, select: { managerId: true } });
    for (const u of await lineManagerUser(db, e?.managerId ?? null)) out.add(u);
  }
  if (out.size === 0) for (const u of await usersWithRoleCode(db, subject.companyId, "CEO")) out.add(u);
  for (const u of current.userIds) out.delete(u);
  if (settings.blockSelfApproval && self) out.delete(self);
  return [...out];
}
