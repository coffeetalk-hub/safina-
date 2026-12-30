import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { can, type AppSession } from "@/core/auth/session";
import { canActOn, currentApprovers, decide, type ApprovalDecision } from "@/core/approvals/engine";
import { approvalSettingsSchema, getApprovalSettings, saveApprovalSettings, type ApprovalSettings } from "@/core/approvals/settings";
import { riyadhToday } from "@/core/approvals/working-time";
import { runApprovalHooks } from "./hooks";

const actionsInclude = { orderBy: { at: "asc" as const }, include: { user: { select: { nameAr: true, nameEn: true } } } };

async function userNames(ids: (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  const users = unique.length ? await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, nameAr: true, nameEn: true } }) : [];
  return (id: string | null | undefined) => users.find((u) => u.id === id) ?? null;
}

/** Requests waiting on the current user: as the step's approver, as someone's delegate, or after escalation. */
export async function myPendingApprovals(session: AppSession) {
  const reqs = await prisma.approvalRequest.findMany({
    where: { companyId: session.companyId, status: "PENDING" },
    include: { policy: { include: { steps: { orderBy: { order: "asc" } } } }, actions: actionsInclude },
    orderBy: { createdAt: "asc" },
  });
  const mine: ((typeof reqs)[number] & { onBehalfOfId: string | null })[] = [];
  for (const r of reqs) {
    const approvers = await currentApprovers(prisma, r);
    if (approvers.userIds.includes(session.userId)) mine.push({ ...r, onBehalfOfId: approvers.onBehalfOf[session.userId] ?? null });
  }
  const name = await userNames(mine.flatMap((r) => [r.requestedById, r.onBehalfOfId, ...r.actions.map((a) => a.onBehalfOfId)]));
  return mine.map((r) => ({
    ...r,
    requester: name(r.requestedById),
    onBehalfOf: name(r.onBehalfOfId),
    stepName: r.policy?.steps[r.currentStep - 1],
    actions: r.actions.map((a) => ({ ...a, onBehalfOf: name(a.onBehalfOfId) })),
  }));
}

export async function approvalHistory(session: AppSession, take = 100) {
  const rows = await prisma.approvalRequest.findMany({
    where: { companyId: session.companyId, OR: [{ requestedById: session.userId }, { actions: { some: { userId: session.userId } } }] },
    include: { actions: actionsInclude },
    orderBy: { updatedAt: "desc" },
    take,
  });
  const name = await userNames(rows.flatMap((r) => r.actions.map((a) => a.onBehalfOfId)));
  return rows.map((r) => ({ ...r, actions: r.actions.map((a) => ({ ...a, onBehalfOf: name(a.onBehalfOfId) })) }));
}

export async function decideRequest(session: AppSession, requestId: string, decision: ApprovalDecision, comment?: string) {
  if (!(await canActOn(requestId, session.userId, session.companyId))) throw new Error("NOT_APPROVER");
  const outcome = await decide(requestId, session.userId, decision, comment, runApprovalHooks());
  await prisma.auditLog.create({ data: { companyId: session.companyId, userId: session.userId, entity: "ApprovalRequest", entityId: requestId, action: decision === "APPROVED" ? "APPROVE" : "REJECT", after: { decision, comment: comment ?? null } } });
  return outcome;
}

// ───────────────────────────── Delegation ─────────────────────────────

export const delegationSchema = z.object({
  /** Whose approvals are handed over. Only approval administrators may name someone else. */
  fromUserId: z.string().nullable().optional(),
  toUserId: z.string().min(1),
  startDate: z.string().min(10),
  endDate: z.string().min(10),
  note: z.string().trim().max(300).nullable().optional(),
});

const mayManageAll = (session: AppSession) => can(session, "foundation.approval:edit");

/** The user's own delegations (given and received); approval administrators see the whole company's. */
export async function listDelegations(session: AppSession) {
  const today = riyadhToday();
  const rows = await prisma.approvalDelegation.findMany({
    where: { companyId: session.companyId, revokedAt: null, endDate: { gte: today }, ...(mayManageAll(session) ? {} : { OR: [{ fromUserId: session.userId }, { toUserId: session.userId }] }) },
    orderBy: { startDate: "asc" },
  });
  const name = await userNames(rows.flatMap((r) => [r.fromUserId, r.toUserId]));
  return rows.map((r) => ({ ...r, from: name(r.fromUserId), to: name(r.toUserId), active: r.startDate <= today, canRevoke: mayManageAll(session) || r.fromUserId === session.userId }));
}

export async function saveDelegation(session: AppSession, input: z.infer<typeof delegationSchema>) {
  const fromUserId = input.fromUserId || session.userId;
  if (fromUserId !== session.userId && !mayManageAll(session)) throw new Error("FORBIDDEN");
  if (input.toUserId === fromUserId) throw new Error("DELEGATE_SELF");
  const start = new Date(input.startDate);
  const end = new Date(input.endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new Error("VALIDATION");
  if (end < start) throw new Error("END_BEFORE_START");
  const members = await prisma.userCompany.count({ where: { companyId: session.companyId, userId: { in: [fromUserId, input.toUserId] }, user: { isActive: true } } });
  if (members !== 2) throw new Error("NOT_FOUND");
  const overlap = await prisma.approvalDelegation.count({ where: { companyId: session.companyId, fromUserId, revokedAt: null, startDate: { lte: end }, endDate: { gte: start } } });
  if (overlap) throw new Error("DELEGATION_OVERLAP");
  return prisma.approvalDelegation.create({ data: { companyId: session.companyId, fromUserId, toUserId: input.toUserId, startDate: start, endDate: end, note: input.note || null, createdById: session.userId } });
}

/** Ends a delegation now. The row stays, so past approvals "on behalf of" remain explainable. */
export async function revokeDelegation(session: AppSession, id: string) {
  const d = await prisma.approvalDelegation.findFirst({ where: { id, companyId: session.companyId, revokedAt: null } });
  if (!d) throw new Error("NOT_FOUND");
  if (d.fromUserId !== session.userId && !mayManageAll(session)) throw new Error("FORBIDDEN");
  return prisma.approvalDelegation.update({ where: { id }, data: { revokedAt: new Date() } });
}

// ───────────────────────────── Routing rules ─────────────────────────────

export { approvalSettingsSchema };
export const routingSettings = (session: AppSession) => getApprovalSettings(prisma, session.companyId);
export const saveRoutingSettings = (session: AppSession, input: ApprovalSettings) => saveApprovalSettings(prisma, session.companyId, input);
