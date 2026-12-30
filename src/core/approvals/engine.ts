import { Prisma } from "@prisma/client";
import { prisma, type Db, type Tx } from "@/lib/prisma";
import { notify } from "@/core/notifications";
import { D } from "@/lib/money";
import { approvalMessage, type ApprovalEvent } from "./messages";
import { escalationTargets, resolveApprovers, subjectUserId, type Resolved, type StepRule, type Subject } from "./routing";
import { getApprovalSettings } from "./settings";
import { workingHoursBetween } from "./working-time";

/**
 * The one approval flow every module uses, keyed by (docType, amount):
 * submit → each step approves, returns or rejects → final approval, with an email at every turn.
 * A step is approved by a role, a named user, the employee's line manager or their department head.
 * History (ApprovalAction) is only ever added to.
 */

type Step = StepRule & { nameAr: string; nameEn: string };
type Request = {
  id: string; companyId: string; docType: string; docId: string; docNumber: string | null;
  requestedById: string; subjectEmployeeId: string | null; link: string | null;
  currentStep: number; escalatedToUserIds: string[];
};
type RequestWithSteps = Request & { policy: { steps: Step[] } | null };
type Hook = (tx: Tx, req: { docType: string; docId: string }) => Promise<void>;

/**
 * Document types whose module sends its own, fuller confirmation on final approval
 * (leave: dates, return date and balance). The generic "was approved" notice is skipped for them.
 */
const OWN_APPROVED_NOTICE = new Set<string>();
export function sendsOwnApprovedNotice(docType: string) {
  OWN_APPROVED_NOTICE.add(docType);
}
export type ApprovalHooks = { onApproved?: Hook; onRejected?: Hook; onReturned?: Hook };
export type ApprovalDecision = "APPROVED" | "REJECTED" | "RETURNED";
export type ApprovalOutcome = "APPROVED" | "REJECTED" | "RETURNED" | "ADVANCED";

const withSteps = { policy: { include: { steps: { orderBy: { order: "asc" as const } } } } };
const subjectOf = (r: Request): Subject => ({ companyId: r.companyId, requestedById: r.requestedById, subjectEmployeeId: r.subjectEmployeeId });

/** The requester, plus the employee the request is about when someone else filed it. */
async function requesterSide(db: Db, req: Request): Promise<string[]> {
  const subject = await subjectUserId(db, subjectOf(req));
  return [...new Set([req.requestedById, ...(subject ? [subject] : [])])];
}

/** In-app notification and email for one event, in each reader's own language. */
async function announce(
  db: Db,
  event: ApprovalEvent,
  req: Request,
  recipients: string[],
  extra: { actorId?: string | null; comment?: string | null; step?: Step | null; onBehalfOf?: Record<string, string> } = {},
) {
  const to = [...new Set(recipients)];
  if (to.length === 0) return;
  const ids = [...new Set([req.requestedById, ...(extra.actorId ? [extra.actorId] : []), ...Object.values(extra.onBehalfOf ?? {})])];
  const users = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, nameAr: true, nameEn: true } });
  const name = (id?: string | null) => {
    const u = users.find((x) => x.id === id);
    return u ? { ar: u.nameAr, en: u.nameEn } : null;
  };
  const forApprover = event === "REQUESTED" || event === "REMINDER" || event === "ESCALATED";
  for (const userId of to) {
    const text = approvalMessage(event, {
      docType: req.docType,
      docNumber: req.docNumber,
      requester: name(req.requestedById) ?? { ar: "", en: "" },
      actor: name(extra.actorId),
      comment: extra.comment,
      step: extra.step ? { ar: extra.step.nameAr, en: extra.step.nameEn } : null,
      onBehalfOf: name(extra.onBehalfOf?.[userId]),
    });
    await notify(db, {
      companyId: req.companyId,
      userId,
      type: `APPROVAL_${event}`,
      ...text,
      link: forApprover ? "/approvals" : (req.link ?? "/approvals"),
      entityType: forApprover ? "ApprovalRequest" : req.docType,
      entityId: forApprover ? req.id : req.docId,
      email: true,
    });
  }
}

/**
 * Starts the approval of a document. Returns the request, or null when no policy applies
 * (the caller then approves immediately). `subjectEmployeeId` names the employee the request
 * is about when the person filing it is someone else.
 */
export async function submitForApproval(
  tx: Tx,
  input: { companyId: string; docType: string; docId: string; docNumber?: string; amount: Prisma.Decimal.Value; requestedById: string; link?: string; subjectEmployeeId?: string | null },
) {
  const amount = D(input.amount);
  const policies = await tx.approvalPolicy.findMany({
    where: { companyId: input.companyId, docType: input.docType, isActive: true, deletedAt: null },
    include: { steps: { orderBy: { order: "asc" } } },
  });
  const policy = policies.find((p) => amount.gte(p.minAmount) && (p.maxAmount === null || amount.lte(p.maxAmount)) && p.steps.length > 0);
  if (!policy) return null;

  const settings = await getApprovalSettings(tx, input.companyId);
  const step = policy.steps[0];
  const approvers = await resolveApprovers(tx, { companyId: input.companyId, requestedById: input.requestedById, subjectEmployeeId: input.subjectEmployeeId }, step, settings);
  if (approvers.userIds.length === 0) throw new Error("NO_APPROVER");

  // A resubmission replaces whatever was still waiting for the same document.
  await tx.approvalRequest.updateMany({
    where: { companyId: input.companyId, docType: input.docType, docId: input.docId, status: "PENDING" },
    data: { status: "CANCELLED" },
  });

  const req = await tx.approvalRequest.create({
    data: {
      companyId: input.companyId,
      policyId: policy.id,
      docType: input.docType,
      docId: input.docId,
      docNumber: input.docNumber,
      amount,
      currentStep: 1,
      totalSteps: policy.steps.length,
      requestedById: input.requestedById,
      subjectEmployeeId: input.subjectEmployeeId ?? null,
      link: input.link ?? null,
    },
  });
  await tx.approvalAction.create({ data: { requestId: req.id, step: 1, userId: input.requestedById, decision: "SUBMITTED" } });
  await announce(tx, "REQUESTED", req, approvers.userIds, { step, onBehalfOf: approvers.onBehalfOf });
  await announce(tx, "SUBMITTED", req, await requesterSide(tx, req), { step });
  return req;
}

/** Everyone who may act on the request's current step: approvers, their delegates, escalation contacts. */
export async function currentApprovers(db: Db, req: RequestWithSteps): Promise<Resolved> {
  const step = req.policy?.steps[req.currentStep - 1];
  if (!step) return { userIds: [], direct: [], onBehalfOf: {} };
  const resolved = await resolveApprovers(db, subjectOf(req), step, await getApprovalSettings(db, req.companyId));
  for (const u of req.escalatedToUserIds) {
    if (resolved.userIds.includes(u)) continue;
    resolved.userIds.push(u);
    if (resolved.direct[0]) resolved.onBehalfOf[u] = resolved.direct[0];
  }
  return resolved;
}

/** Returns whether the user may act on the request's current step. */
export async function canActOn(requestId: string, userId: string, companyId: string) {
  const req = await prisma.approvalRequest.findUnique({ where: { id: requestId }, include: withSteps });
  if (!req || req.status !== "PENDING" || req.companyId !== companyId) return false;
  return (await currentApprovers(prisma, req)).userIds.includes(userId);
}

/**
 * Records a decision. Final approval calls `onApproved`, rejection `onRejected`, and a return
 * `onReturned` (or `onRejected` for documents that have no separate returned state, which
 * puts them back where the requester can edit and resubmit). A return needs a reason.
 */
export async function decide(requestId: string, userId: string, decision: ApprovalDecision, comment: string | undefined, hooks: ApprovalHooks = {}): Promise<ApprovalOutcome> {
  return prisma.$transaction(async (tx) => {
    const req = await tx.approvalRequest.findUniqueOrThrow({ where: { id: requestId }, include: withSteps });
    if (req.status !== "PENDING") throw new Error("REQUEST_NOT_PENDING");
    const approvers = await currentApprovers(tx, req);
    if (!approvers.userIds.includes(userId)) throw new Error("NOT_APPROVER");
    const reason = comment?.trim() || undefined;
    if (decision === "RETURNED" && !reason) throw new Error("COMMENT_REQUIRED");
    await tx.approvalAction.create({ data: { requestId, step: req.currentStep, userId, decision, comment: reason, onBehalfOfId: approvers.onBehalfOf[userId] ?? null } });

    if (decision === "REJECTED" || decision === "RETURNED") {
      await tx.approvalRequest.update({ where: { id: requestId }, data: { status: decision } });
      await (decision === "RETURNED" ? (hooks.onReturned ?? hooks.onRejected) : hooks.onRejected)?.(tx, req);
      await announce(tx, decision, req, await requesterSide(tx, req), { actorId: userId, comment: reason });
      return decision;
    }

    if (req.currentStep >= req.totalSteps) {
      await tx.approvalRequest.update({ where: { id: requestId }, data: { status: "APPROVED" } });
      await hooks.onApproved?.(tx, req);
      if (!OWN_APPROVED_NOTICE.has(req.docType)) await announce(tx, "APPROVED", req, await requesterSide(tx, req), { actorId: userId, comment: reason });
      return "APPROVED";
    }

    const next = req.currentStep + 1;
    const step = req.policy!.steps[next - 1];
    const nextApprovers = await resolveApprovers(tx, subjectOf(req), step, await getApprovalSettings(tx, req.companyId));
    if (nextApprovers.userIds.length === 0) throw new Error("NO_APPROVER");
    await tx.approvalRequest.update({ where: { id: requestId }, data: { currentStep: next, stepStartedAt: new Date(), remindedAt: null, escalatedAt: null, escalatedToUserIds: [] } });
    await announce(tx, "REQUESTED", req, nextApprovers.userIds, { step, onBehalfOf: nextApprovers.onBehalfOf });
    return "ADVANCED";
  });
}

/**
 * Cancels whatever is waiting for a document (the requester withdrew it, or the document was
 * cancelled) and tells the approvers and the requester, except the person who cancelled.
 */
export async function cancelApproval(db: Db, input: { docType: string; docId: string; byUserId: string }) {
  const pending = await db.approvalRequest.findMany({ where: { docType: input.docType, docId: input.docId, status: "PENDING" }, include: withSteps });
  for (const req of pending) {
    const approvers = await currentApprovers(db, req);
    await db.approvalRequest.update({ where: { id: req.id }, data: { status: "CANCELLED" } });
    await db.approvalAction.create({ data: { requestId: req.id, step: req.currentStep, userId: input.byUserId, decision: "CANCELLED" } });
    const recipients = [...approvers.userIds, ...(await requesterSide(db, req))].filter((u) => u !== input.byUserId);
    await announce(db, "CANCELLED", req, recipients, { actorId: input.byUserId });
  }
  return pending.length;
}

/**
 * Cron `approval-reminders`: reminds the approvers of a step that has waited `remindAfterDays`
 * working days, and after `escalateAfterDays` brings in each approver's line manager (else the
 * CEO role), who may then act as well. Weekends and public holidays come from HR settings.
 */
export async function runApprovalReminders(now = new Date()) {
  const pending = await prisma.approvalRequest.findMany({ where: { status: "PENDING", OR: [{ remindedAt: null }, { escalatedAt: null }] }, include: withSteps });
  const calendars = new Map<string, { settings: Awaited<ReturnType<typeof getApprovalSettings>>; weekend: string; holidays: Set<string> }>();
  let reminded = 0;
  let escalated = 0;
  for (const req of pending) {
    let cal = calendars.get(req.companyId);
    if (!cal) {
      const [settings, hr, holidays] = await Promise.all([
        getApprovalSettings(prisma, req.companyId),
        prisma.hrSettings.findUnique({ where: { companyId: req.companyId }, select: { weekendDays: true } }),
        prisma.publicHoliday.findMany({ where: { companyId: req.companyId }, select: { date: true } }),
      ]);
      cal = { settings, weekend: hr?.weekendDays ?? "FRI,SAT", holidays: new Set(holidays.map((h) => h.date.toISOString().slice(0, 10))) };
      calendars.set(req.companyId, cal);
    }
    const { settings } = cal;
    const step = req.policy?.steps[req.currentStep - 1];
    if (!step) continue;
    const waited = workingHoursBetween(req.stepStartedAt, now, cal.weekend, cal.holidays);
    const dueEscalation = settings.escalateAfterDays > 0 && !req.escalatedAt && waited >= settings.escalateAfterDays * 24;
    const dueReminder = settings.remindAfterDays > 0 && !req.remindedAt && waited >= settings.remindAfterDays * 24;
    if (!dueEscalation && !dueReminder) continue;

    const approvers = await currentApprovers(prisma, req);
    if (dueEscalation) {
      const targets = await escalationTargets(prisma, subjectOf(req), approvers, settings);
      await prisma.approvalRequest.update({ where: { id: req.id }, data: { escalatedAt: now, remindedAt: req.remindedAt ?? now, escalatedToUserIds: targets } });
      await prisma.approvalAction.create({ data: { requestId: req.id, step: req.currentStep, decision: "ESCALATED" } });
      await announce(prisma, "ESCALATED", req, targets, { step });
      await announce(prisma, "REMINDER", req, approvers.userIds, { step, onBehalfOf: approvers.onBehalfOf });
      escalated++;
    } else {
      await prisma.approvalRequest.update({ where: { id: req.id }, data: { remindedAt: now } });
      await prisma.approvalAction.create({ data: { requestId: req.id, step: req.currentStep, decision: "REMINDED" } });
      await announce(prisma, "REMINDER", req, approvers.userIds, { step, onBehalfOf: approvers.onBehalfOf });
      reminded++;
    }
  }
  return { reminded, escalated };
}
