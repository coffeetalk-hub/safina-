/** Employee expense claims and cash advances: requests, approval hooks, payment, settlement and reminders. */
import { z } from "zod";
import { prisma, type Tx } from "@/lib/prisma";
import { can, type AppSession } from "@/core/auth/session";
import { orderByFrom, skipTake, type ColumnDef, type ListParams, type PagedResult } from "@/components/data-table/types";
import { makeCrud, zStr } from "@/modules/foundation/_shared/crud";
import { nextDocumentNumber } from "@/core/numbering";
import { canActOn, cancelApproval, sendsOwnApprovedNotice, submitForApproval } from "@/core/approvals/engine";
import { getApprovalSettings } from "@/core/approvals/settings";
import { usersWithRoleCode } from "@/core/approvals/routing";
import { riyadhToday } from "@/core/approvals/working-time";
import { registerApprovalHooks, DOC_LINKS } from "@/modules/foundation/approvals/hooks";
import { registerCronJob } from "@/core/cron";
import { notify } from "@/core/notifications";
import { postJournal, reverseJournal, mappedAccount, type PostingLine } from "@/core/posting";
import { D } from "@/lib/money";
import { addWorkingDays, isoDay } from "@/modules/hr/leave-rules";
import { workCalendar } from "@/modules/hr/leave";
import { empName, myEmployee, withEmployee } from "@/modules/hr/employees";
import { approvalDocType, boughtBeforeApproval, budgetRemaining, daysOverdue, expenseTotals, findDuplicates, findSplit, needsReminder, settleAdvance, submitProblems, type ExpenseLike } from "./rules";
import { advanceDue, advanceSettled, expenseApproved, expensePaid, expenseToPay, type ExpenseMessageContext } from "./messages";
import { getExpenseSettings } from "./settings";

const APPROVAL_DOC_TYPES = ["EXPENSE", "EXPENSE_NO_RECEIPT", "CASH_ADVANCE"] as const;
const ENTITY = "ExpenseRequest";
const link = (id: string) => `/finance/expenses/${id}`;

// ── Expense types ──
export const expenseTypeSchema = z.object({
  id: z.string().nullable().optional(),
  code: zStr(20),
  nameAr: zStr(),
  nameEn: zStr(),
  expenseAccountId: z.string().min(1),
  taxCodeId: z.string().nullable().optional(),
  sortOrder: z.coerce.number().int().min(0).max(999).default(0),
  isActive: z.coerce.boolean().default(true),
});
export const expenseTypes = makeCrud({ model: "expenseType", resource: "expense", schema: expenseTypeSchema, searchFields: ["code", "nameAr", "nameEn"], sortFields: ["code", "nameEn", "sortOrder"], defaultOrder: { sortOrder: "asc" } });

// ── Who sees what ──
/** Finance sees every request. Anyone else sees their own and those of the people who report to them. */
export async function expenseViewScope(session: AppSession): Promise<{ all: boolean; own: string | null; team: string[] }> {
  const me = await myEmployee(session);
  if (can(session, "finance.expense:view")) return { all: true, own: me?.id ?? null, team: [] };
  if (!can(session, "finance.myExpense:view") || !me) return { all: false, own: null, team: [] };
  const team = await prisma.employee.findMany({ where: { companyId: session.companyId, managerId: me.id }, select: { id: true } });
  return { all: false, own: me.id, team: team.map((e) => e.id) };
}
/** The employee a write applies to: Finance may file for anyone, everyone else only for themselves. */
async function writeFor(session: AppSession, action: "create" | "edit", employeeId: string | null | undefined) {
  const me = await myEmployee(session);
  if (can(session, `finance.expense:${action}`)) {
    const id = employeeId || me?.id;
    if (!id) throw new Error("EMPLOYEE_REQUIRED");
    if (!(await prisma.employee.count({ where: { id, companyId: session.companyId } }))) throw new Error("NOT_FOUND");
    return { employeeId: id, onBehalf: id !== me?.id };
  }
  if (!can(session, `finance.myExpense:${action}`)) throw new Error("FORBIDDEN");
  if (!me) throw new Error("NO_EMPLOYEE_RECORD");
  if (employeeId && employeeId !== me.id) throw new Error("FORBIDDEN");
  return { employeeId: me.id, onBehalf: false };
}

async function where(session: AppSession, p: ListParams) {
  const w: Record<string, unknown> = { companyId: session.companyId };
  const scope = await expenseViewScope(session);
  if (!scope.all) w.employeeId = { in: [...(scope.own ? [scope.own] : []), ...scope.team] };
  else if (p.filters.employeeId) w.employeeId = p.filters.employeeId;
  if (p.filters.status) w.status = p.filters.status;
  if (p.filters.kind) w.kind = p.filters.kind;
  if (p.filters.expenseTypeId) w.expenseTypeId = p.filters.expenseTypeId;
  if (p.filters.from || p.filters.to) w.expenseDate = { gte: p.filters.from ? new Date(p.filters.from) : undefined, lte: p.filters.to ? new Date(p.filters.to) : undefined };
  if (p.q) w.OR = [{ number: { contains: p.q, mode: "insensitive" } }, { purpose: { contains: p.q, mode: "insensitive" } }, { supplierName: { contains: p.q, mode: "insensitive" } }, { invoiceNumber: { contains: p.q, mode: "insensitive" } }];
  return w;
}
const include = { expenseType: { select: { code: true, nameAr: true, nameEn: true } } };
export async function listExpenses(session: AppSession, p: ListParams): Promise<PagedResult<Record<string, unknown>>> {
  const w = await where(session, p);
  const [rows, total] = await Promise.all([prisma.expenseRequest.findMany({ where: w, orderBy: orderByFrom(p.sort, ["number", "expenseDate", "total", "status", "settleDueDate"], { createdAt: "desc" }), ...skipTake(p), include }), prisma.expenseRequest.count({ where: w })]);
  return { rows: await withEmployee(session.companyId, rows), total, page: p.page, pageSize: p.pageSize };
}
export async function allExpenses(session: AppSession, p: ListParams) { return withEmployee(session.companyId, await prisma.expenseRequest.findMany({ where: await where(session, p), orderBy: { createdAt: "desc" }, take: 10_000, include })); }

/** True when the user is the one a pending approval of this request is waiting for. */
async function isCurrentApprover(session: AppSession, id: string) {
  const pending = await prisma.approvalRequest.findMany({ where: { companyId: session.companyId, docType: { in: [...APPROVAL_DOC_TYPES] }, docId: id, status: "PENDING" }, select: { id: true } });
  for (const p of pending) if (await canActOn(p.id, session.userId, session.companyId)) return true;
  return false;
}
/** A request the user may open: within their scope, or waiting for their approval. Null otherwise. */
export async function getExpense(session: AppSession, id: string) {
  const r = await prisma.expenseRequest.findFirst({ where: { id, companyId: session.companyId }, include });
  if (!r) return null;
  const scope = await expenseViewScope(session);
  const mine = scope.own === r.employeeId;
  if (!scope.all && !mine && !scope.team.includes(r.employeeId) && !(await isCurrentApprover(session, id))) return null;
  return { ...r, mine };
}
/** Used by the attachments service: may this user see (or change) the receipts of a request? */
export async function expenseAttachmentAccess(session: AppSession, id: string, act: "view" | "upload" | "delete") {
  const r = await prisma.expenseRequest.findFirst({ where: { id, companyId: session.companyId }, select: { employeeId: true, status: true, kind: true } });
  if (!r) return false;
  if (act === "view") return (await getExpense(session, id)) !== null;
  // The claimant adds receipts while drafting, and again while an advance that was paid out waits to be settled.
  const me = await myEmployee(session);
  return me?.id === r.employeeId && (["DRAFT", "REJECTED"].includes(r.status) || (r.kind === "ADVANCE" && r.status === "PAID"));
}

// ── Save ──
export const expenseSchema = z.object({
  id: z.string().nullable().optional(),
  kind: z.enum(["EXPENSE", "ADVANCE"]).default("EXPENSE"),
  employeeId: z.string().nullable().optional(),
  expenseTypeId: z.string().nullable().optional(),
  expenseDate: z.string().min(10),
  supplierName: z.string().max(200).nullable().optional(),
  invoiceNumber: z.string().max(60).nullable().optional(),
  purpose: z.string().min(3).max(500),
  amount: z.coerce.number().positive().max(10_000_000),
  taxCodeId: z.string().nullable().optional(),
  costCenterId: z.string().nullable().optional(),
  project: z.string().max(120).nullable().optional(),
  receiptMissing: z.coerce.boolean().default(false),
  receiptMissingReason: z.string().max(1000).nullable().optional(),
});
export type ExpenseInput = z.infer<typeof expenseSchema>;

const taxRate = async (companyId: string, taxCodeId: string | null | undefined) => (taxCodeId ? Number((await prisma.taxCode.findFirst({ where: { id: taxCodeId, companyId } }))?.rate ?? 0) : 0);

export async function saveExpense(session: AppSession, input: ExpenseInput) {
  const { employeeId } = await writeFor(session, input.id ? "edit" : "create", input.employeeId);
  const advance = input.kind === "ADVANCE";
  if (!advance) {
    if (!input.expenseTypeId) throw new Error("EXPENSE_TYPE_REQUIRED");
    if (!(await prisma.expenseType.count({ where: { id: input.expenseTypeId, companyId: session.companyId } }))) throw new Error("NOT_FOUND");
    if (!input.supplierName?.trim()) throw new Error("EXPENSE_SUPPLIER_REQUIRED");
  }
  // An advance is plain cash: no VAT until it is settled against receipts.
  const taxCodeId = advance ? null : input.taxCodeId || null;
  const { taxAmount, total } = expenseTotals(input.amount, await taxRate(session.companyId, taxCodeId));
  const emp = await prisma.employee.findUnique({ where: { id: employeeId }, select: { costCenterId: true } });
  const data = {
    kind: input.kind, employeeId, expenseTypeId: advance ? null : input.expenseTypeId!, expenseDate: new Date(input.expenseDate),
    supplierName: advance ? null : input.supplierName!.trim(), invoiceNumber: advance ? null : input.invoiceNumber?.trim() || null, purpose: input.purpose.trim(),
    amount: input.amount, taxCodeId, taxAmount, total, costCenterId: input.costCenterId || emp?.costCenterId || null, project: input.project?.trim() || null,
    receiptMissing: !advance && input.receiptMissing, receiptMissingReason: !advance && input.receiptMissing ? input.receiptMissingReason?.trim() || null : null, updatedById: session.userId,
  };
  return prisma.$transaction(async (tx) => {
    if (input.id) {
      const ex = await tx.expenseRequest.findFirst({ where: { id: input.id, companyId: session.companyId } });
      if (!ex) throw new Error("NOT_FOUND");
      if (!["DRAFT", "REJECTED"].includes(ex.status)) throw new Error("NOT_DRAFT");
      if (ex.employeeId !== employeeId && !can(session, "finance.expense:edit")) throw new Error("FORBIDDEN");
      return tx.expenseRequest.update({ where: { id: input.id }, data: { ...data, kind: ex.kind, status: "DRAFT" } });
    }
    const number = await nextDocumentNumber(tx, session.companyId, advance ? "CASH_ADVANCE" : "EXPENSE", data.expenseDate);
    return tx.expenseRequest.create({ data: { ...data, companyId: session.companyId, number, createdById: session.userId } });
  });
}

const receiptCount = (db: Tx | typeof prisma, companyId: string, id: string) => db.attachment.count({ where: { companyId, entityType: ENTITY, entityId: id, deletedAt: null } });

// ── Submit, cancel, delete ──
export async function submitExpense(session: AppSession, id: string) {
  return prisma.$transaction(async (tx) => {
    const r = await tx.expenseRequest.findFirst({ where: { id, companyId: session.companyId } });
    if (!r) throw new Error("NOT_FOUND");
    const { onBehalf } = await writeFor(session, "create", r.employeeId);
    if (!["DRAFT", "REJECTED"].includes(r.status)) throw new Error("NOT_DRAFT");
    const rules = await getExpenseSettings(tx, session.companyId);
    const problems = submitProblems({ kind: r.kind, total: Number(r.total), hasReceipt: (await receiptCount(tx, r.companyId, id)) > 0, receiptMissing: r.receiptMissing, receiptMissingReason: r.receiptMissingReason, onBehalf }, rules);
    if (problems.length) throw new Error(problems[0]);
    const req = await submitForApproval(tx, { companyId: session.companyId, docType: approvalDocType(r), docId: r.id, docNumber: r.number, amount: r.total, requestedById: session.userId, subjectEmployeeId: r.employeeId, link: link(r.id) });
    // Money is never approved by default: with no route set up, nobody has agreed to it.
    if (!req) throw new Error("EXPENSE_NO_POLICY");
    await tx.expenseRequest.update({ where: { id }, data: { status: "PENDING_APPROVAL", submittedAt: new Date(), updatedById: session.userId } });
    return { status: "PENDING_APPROVAL" as const };
  });
}
export async function cancelExpense(session: AppSession, id: string) {
  return prisma.$transaction(async (tx) => {
    const r = await tx.expenseRequest.findFirst({ where: { id, companyId: session.companyId } });
    if (!r || !["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED"].includes(r.status)) throw new Error("INVALID_TRANSITION");
    await writeFor(session, "edit", r.employeeId);
    for (const docType of APPROVAL_DOC_TYPES) await cancelApproval(tx, { docType, docId: id, byUserId: session.userId });
    await tx.expenseRequest.update({ where: { id }, data: { status: "CANCELLED", updatedById: session.userId } });
    return { status: "CANCELLED" as const };
  });
}
export async function deleteExpense(session: AppSession, id: string) {
  const r = await prisma.expenseRequest.findFirst({ where: { id, companyId: session.companyId } });
  if (!r || r.status !== "DRAFT") throw new Error("NOT_DRAFT");
  if (!can(session, "finance.expense:delete")) {
    const me = await myEmployee(session);
    if (!me || me.id !== r.employeeId) throw new Error("FORBIDDEN");
  }
  return prisma.expenseRequest.delete({ where: { id } });
}

// ── What the approver is shown ──
const like = (r: { id: string; number: string; employeeId: string; supplierName: string | null; invoiceNumber: string | null; expenseDate: Date; total: unknown }): ExpenseLike => ({ id: r.id, number: r.number, employeeId: r.employeeId, supplierName: r.supplierName, invoiceNumber: r.invoiceNumber, expenseDate: isoDay(r.expenseDate), total: Number(r.total) });

/** Possible duplicate receipts, split purchases and purchases made before approval. Warnings only: the approver decides. */
export async function expenseWarnings(companyId: string, id: string) {
  const r = await prisma.expenseRequest.findFirst({ where: { id, companyId } });
  if (!r || r.kind !== "EXPENSE" || !r.supplierName) return { duplicates: [], split: null, beforeApproval: false };
  const rules = await getExpenseSettings(prisma, companyId);
  const others = (await prisma.expenseRequest.findMany({
    where: { companyId, kind: "EXPENSE", id: { not: id }, status: { notIn: ["CANCELLED", "REJECTED"] }, supplierName: { equals: r.supplierName.trim(), mode: "insensitive" } },
    select: { id: true, number: true, employeeId: true, supplierName: true, invoiceNumber: true, expenseDate: true, total: true }, take: 500,
  })).map(like);
  const c = like(r);
  return {
    duplicates: findDuplicates(c, others),
    split: findSplit(c, others, rules),
    beforeApproval: boughtBeforeApproval({ kind: r.kind, total: c.total, expenseDate: c.expenseDate, submittedOn: isoDay(r.submittedAt ?? new Date()) }, rules),
  };
}

/**
 * Budget of a cost center for the fiscal year of a date: approved budget lines, less posted
 * spending on those accounts, less requests approved but not yet paid. Null when it has no budget.
 */
export async function costCenterBudget(companyId: string, costCenterId: string | null, date: Date, exceptId?: string) {
  if (!costCenterId) return null;
  const fy = await prisma.fiscalYear.findFirst({ where: { companyId, startDate: { lte: date }, endDate: { gte: date } } });
  if (!fy) return null;
  const lines = await prisma.budgetLine.findMany({ where: { costCenterId, budget: { companyId, fiscalYearId: fy.id, status: "APPROVED", deletedAt: null } }, select: { accountId: true, annual: true } });
  if (!lines.length) return null;
  const [actual, committed] = await Promise.all([
    prisma.journalLine.aggregate({ where: { companyId, costCenterId, accountId: { in: lines.map((l) => l.accountId) }, entry: { status: "POSTED", entryDate: { gte: fy.startDate, lte: fy.endDate } } }, _sum: { baseDebit: true, baseCredit: true } }),
    prisma.expenseRequest.aggregate({ where: { companyId, costCenterId, kind: "EXPENSE", status: "APPROVED", expenseDate: { gte: fy.startDate, lte: fy.endDate }, ...(exceptId ? { id: { not: exceptId } } : {}) }, _sum: { amount: true } }),
  ]);
  const b = { budget: lines.reduce((a, l) => a + Number(l.annual), 0), actual: D(actual._sum.baseDebit).minus(D(actual._sum.baseCredit)).toNumber(), committed: Number(committed._sum.amount ?? 0) };
  return { ...b, fiscalYear: fy.startDate.getUTCFullYear() };
}
export { budgetRemaining };

// ── Messages ──
async function messageContext(tx: Tx, id: string) {
  const r = await tx.expenseRequest.findUnique({ where: { id }, include });
  if (!r) return null;
  const [emp, company] = await Promise.all([
    tx.employee.findUnique({ where: { id: r.employeeId }, select: { userId: true, firstNameAr: true, lastNameAr: true, firstNameEn: true, lastNameEn: true } }),
    tx.company.findUnique({ where: { id: r.companyId }, select: { baseCurrency: true } }),
  ]);
  if (!emp) return null;
  const name = empName(emp);
  const ctx: ExpenseMessageContext = { kind: r.kind, number: r.number, employee: { ar: name.nameAr, en: name.nameEn }, type: r.expenseType ? { ar: r.expenseType.nameAr, en: r.expenseType.nameEn } : null, purpose: r.purpose, total: Number(r.total), currency: company?.baseCurrency ?? "SAR", expenseDate: isoDay(r.expenseDate), supplier: r.supplierName };
  return { r, ctx, employeeUserId: emp.userId };
}
/** Finance staff who pay and settle: accountants and finance managers. */
async function financeUsers(tx: Tx, companyId: string) {
  return [...new Set([...(await usersWithRoleCode(tx, companyId, "ACCOUNTANT")), ...(await usersWithRoleCode(tx, companyId, "FINANCE_MANAGER"))])];
}
const tell = (tx: Tx, companyId: string, userId: string, type: string, id: string, msg: { titleAr: string; titleEn: string; bodyAr: string; bodyEn: string }) =>
  notify(tx, { companyId, userId, type, ...msg, link: link(id), entityType: ENTITY, entityId: id, email: true });

async function onApproved(tx: Tx, id: string) {
  await tx.expenseRequest.update({ where: { id }, data: { status: "APPROVED", decidedAt: new Date() } });
  const m = await messageContext(tx, id);
  if (!m) return;
  if (m.employeeUserId) await tell(tx, m.r.companyId, m.employeeUserId, "EXPENSE_APPROVED", id, expenseApproved(m.ctx));
  for (const u of await financeUsers(tx, m.r.companyId)) if (u !== m.employeeUserId) await tell(tx, m.r.companyId, u, "EXPENSE_TO_PAY", id, expenseToPay(m.ctx));
}

// ── Payment ──
export const paySchema = z.object({ id: z.string().min(1), method: z.enum(["PETTY_CASH", "BANK"]), pettyCashFundId: z.string().nullable().optional(), bankAccountId: z.string().nullable().optional(), paidDate: z.string().min(10) });

/** The cash or bank ledger account a payment comes out of (and a returned advance goes back into). */
async function cashAccount(tx: Tx, companyId: string, p: { method: "PETTY_CASH" | "BANK" | null; pettyCashFundId?: string | null; bankAccountId?: string | null }) {
  if (p.method === "PETTY_CASH") {
    const fund = p.pettyCashFundId ? await tx.pettyCashFund.findFirst({ where: { id: p.pettyCashFundId, companyId, deletedAt: null } }) : null;
    if (!fund) throw new Error("EXPENSE_FUND_REQUIRED");
    return { accountId: fund.accountId, branchId: fund.branchId, label: fund.nameEn };
  }
  const bank = p.bankAccountId ? await tx.bankAccount.findFirst({ where: { id: p.bankAccountId, companyId } }) : null;
  if (!bank) throw new Error("EXPENSE_BANK_REQUIRED");
  return { accountId: bank.accountId, branchId: null, label: bank.nameEn };
}
/** Advances sit on their own account when one is mapped, otherwise with employee loans. */
async function advanceAccount(tx: Tx, companyId: string) {
  const own = await tx.accountMapping.findUnique({ where: { companyId_key: { companyId, key: "EMPLOYEE_ADVANCES" } } });
  return own?.accountId ?? mappedAccount(tx, companyId, "EMPLOYEE_LOANS");
}
/** Nobody pays out their own claim while self-approval is blocked for the company. */
async function assertNotOwn(tx: Tx, session: AppSession, employeeId: string) {
  const emp = await tx.employee.findUnique({ where: { id: employeeId }, select: { userId: true } });
  if (emp?.userId === session.userId && (await getApprovalSettings(tx, session.companyId)).blockSelfApproval) throw new Error("EXPENSE_OWN_PAYMENT");
}
function spendLines(r: { amount: unknown; taxAmount: unknown; taxCodeId: string | null; costCenterId: string | null; purpose: string }, expenseAccountId: string, vatAccountId: string | null): PostingLine[] {
  const noTax = D(r.taxAmount as number).isZero();
  const lines: PostingLine[] = [{ accountId: expenseAccountId, costCenterId: r.costCenterId, description: r.purpose, debit: D(r.amount as number), ...(noTax && r.taxCodeId ? { taxCodeId: r.taxCodeId, taxBase: D(r.amount as number) } : {}) }];
  if (!noTax && vatAccountId) lines.push({ accountId: vatAccountId, costCenterId: r.costCenterId, description: "VAT", debit: D(r.taxAmount as number), taxCodeId: r.taxCodeId, taxBase: D(r.amount as number) });
  return lines;
}

/** Finance pays an approved claim, or hands over an approved advance. Posts the journal and tells the employee. */
export async function payExpense(session: AppSession, input: z.infer<typeof paySchema>) {
  return prisma.$transaction(async (tx) => {
    const r = await tx.expenseRequest.findFirst({ where: { id: input.id, companyId: session.companyId }, include: { expenseType: true } });
    if (!r) throw new Error("NOT_FOUND");
    if (r.status !== "APPROVED") throw new Error("INVALID_TRANSITION");
    await assertNotOwn(tx, session, r.employeeId);
    const paidAt = new Date(input.paidDate);
    const cash = await cashAccount(tx, session.companyId, input);
    const advance = r.kind === "ADVANCE";
    const lines: PostingLine[] = advance
      ? [{ accountId: await advanceAccount(tx, session.companyId), description: r.purpose, debit: r.total, partyType: "EMPLOYEE", partyId: r.employeeId }]
      : spendLines(r, r.expenseType!.expenseAccountId, D(r.taxAmount).isZero() ? null : await mappedAccount(tx, session.companyId, "VAT_INPUT"));
    lines.push({ accountId: cash.accountId, credit: r.total, description: cash.label });
    const entry = await postJournal(tx, { companyId: session.companyId, branchId: cash.branchId, entryDate: paidAt, description: `${advance ? "Cash advance" : "Expense"} ${r.number} — ${r.purpose}`, reference: r.number, source: "EXPENSE", sourceType: ENTITY, sourceId: r.id, lines, userId: session.userId });
    const settleDueDate = advance ? addWorkingDays(paidAt, (await getExpenseSettings(tx, session.companyId)).advanceSettleDays, await workCalendar(session.companyId)) : null;
    await tx.expenseRequest.update({ where: { id: r.id }, data: { status: "PAID", paidAt, paidById: session.userId, payMethod: input.method, pettyCashFundId: input.method === "PETTY_CASH" ? input.pettyCashFundId : null, bankAccountId: input.method === "BANK" ? input.bankAccountId : null, journalEntryId: entry.id, settleDueDate, remindedAt: null, updatedById: session.userId } });
    const m = await messageContext(tx, r.id);
    if (m?.employeeUserId) await tell(tx, r.companyId, m.employeeUserId, "EXPENSE_PAID", r.id, expensePaid(m.ctx, { paidOn: isoDay(paidAt), method: input.method, settleDueDate: settleDueDate ? isoDay(settleDueDate) : null }));
    return { status: "PAID" as const };
  });
}
/** Undo a payment recorded by mistake: the journal is reversed and the request waits for payment again. */
export async function reversePayment(session: AppSession, id: string) {
  return prisma.$transaction(async (tx) => {
    const r = await tx.expenseRequest.findFirst({ where: { id, companyId: session.companyId } });
    if (!r || r.status !== "PAID") throw new Error("INVALID_TRANSITION");
    if (r.journalEntryId) await reverseJournal(tx, session.companyId, r.journalEntryId, session.userId);
    await tx.expenseRequest.update({ where: { id }, data: { status: "APPROVED", paidAt: null, paidById: null, payMethod: null, pettyCashFundId: null, bankAccountId: null, journalEntryId: null, settleDueDate: null, remindedAt: null, updatedById: session.userId } });
    return { status: "APPROVED" as const };
  });
}

// ── Advance settlement ──
export const settleSchema = z.object({ id: z.string().min(1), spentAmount: z.coerce.number().min(0).max(10_000_000), expenseTypeId: z.string().nullable().optional(), taxCodeId: z.string().nullable().optional(), settleDate: z.string().min(10) });

/**
 * Finance settles an advance against the receipts: what was spent becomes an expense, what is
 * left comes back to the fund or bank it was paid from, and anything spent on top is paid to the employee.
 */
export async function settleExpense(session: AppSession, input: z.infer<typeof settleSchema>) {
  return prisma.$transaction(async (tx) => {
    const r = await tx.expenseRequest.findFirst({ where: { id: input.id, companyId: session.companyId } });
    if (!r) throw new Error("NOT_FOUND");
    if (r.kind !== "ADVANCE" || r.status !== "PAID") throw new Error("INVALID_TRANSITION");
    await assertNotOwn(tx, session, r.employeeId);
    const rules = await getExpenseSettings(tx, session.companyId);
    const spent = input.spentAmount > 0;
    const type = spent && input.expenseTypeId ? await tx.expenseType.findFirst({ where: { id: input.expenseTypeId, companyId: session.companyId } }) : null;
    if (spent && !type) throw new Error("EXPENSE_TYPE_REQUIRED");
    if (spent && rules.requireReceipt && !(await receiptCount(tx, r.companyId, r.id))) throw new Error("EXPENSE_RECEIPT_REQUIRED");
    const taxCodeId = spent ? input.taxCodeId || null : null;
    const s = settleAdvance(Number(r.total), input.spentAmount, await taxRate(session.companyId, taxCodeId));
    const cash = await cashAccount(tx, session.companyId, { method: r.payMethod, pettyCashFundId: r.pettyCashFundId, bankAccountId: r.bankAccountId });
    const lines: PostingLine[] = spent ? spendLines({ amount: input.spentAmount, taxAmount: s.spentTaxAmount, taxCodeId, costCenterId: r.costCenterId, purpose: r.purpose }, type!.expenseAccountId, s.spentTaxAmount ? await mappedAccount(tx, session.companyId, "VAT_INPUT") : null) : [];
    if (s.returned > 0) lines.push({ accountId: cash.accountId, debit: s.returned, description: `Returned from advance ${r.number}` });
    if (s.owed > 0) lines.push({ accountId: cash.accountId, credit: s.owed, description: `Spent above advance ${r.number}` });
    lines.push({ accountId: await advanceAccount(tx, session.companyId), credit: r.total, description: `Settle advance ${r.number}`, partyType: "EMPLOYEE", partyId: r.employeeId });
    const settledAt = new Date(input.settleDate);
    const entry = await postJournal(tx, { companyId: session.companyId, branchId: cash.branchId, entryDate: settledAt, description: `Settle cash advance ${r.number} — ${r.purpose}`, reference: r.number, source: "EXPENSE", sourceType: ENTITY, sourceId: r.id, lines, userId: session.userId });
    await tx.expenseRequest.update({ where: { id: r.id }, data: { status: "SETTLED", settledAt, settledById: session.userId, spentAmount: input.spentAmount, spentTaxAmount: s.spentTaxAmount, returnedAmount: s.returned, settleExpenseTypeId: type?.id ?? null, settleTaxCodeId: taxCodeId, settleJournalEntryId: entry.id, updatedById: session.userId } });
    const m = await messageContext(tx, r.id);
    if (m?.employeeUserId) await tell(tx, r.companyId, m.employeeUserId, "ADVANCE_SETTLED", r.id, advanceSettled(m.ctx, { spent: s.spentTotal, returned: s.returned, owed: s.owed }));
    return { status: "SETTLED" as const, ...s };
  });
}

/** Cron `expense-reminders`: one message a day to the employee and to Finance for every advance due or overdue. */
export async function runExpenseReminders(now = new Date()) {
  const today = isoDay(riyadhToday(now));
  const open = await prisma.expenseRequest.findMany({ where: { kind: "ADVANCE", status: "PAID", settleDueDate: { not: null } }, select: { id: true, companyId: true, settleDueDate: true, remindedAt: true } });
  let sent = 0;
  for (const a of open) {
    const due = isoDay(a.settleDueDate!);
    if (!needsReminder(due, today, a.remindedAt ? isoDay(riyadhToday(a.remindedAt)) : null)) continue;
    await prisma.$transaction(async (tx) => {
      const m = await messageContext(tx, a.id);
      if (!m) return;
      const p = { settleDueDate: due, overdueDays: daysOverdue(due, today) };
      if (m.employeeUserId) await tell(tx, a.companyId, m.employeeUserId, "ADVANCE_DUE", a.id, advanceDue("EMPLOYEE", m.ctx, p));
      for (const u of await financeUsers(tx, a.companyId)) if (u !== m.employeeUserId) await tell(tx, a.companyId, u, "ADVANCE_DUE", a.id, advanceDue("FINANCE", m.ctx, p));
      await tx.expenseRequest.update({ where: { id: a.id }, data: { remindedAt: now } });
    });
    sent++;
  }
  return { reminded: sent };
}

export function expenseColumns(tf: (k: string) => string, t: (k: string) => string): ColumnDef[] {
  return [
    { key: "number", label: tf("number"), sortable: true, type: "link", hrefTemplate: "/finance/expenses/{id}" },
    { key: "kind", label: tf("type"), type: "enum", enumName: "ExpenseKind", tones: { EXPENSE: "outline", ADVANCE: "info" } },
    { key: "employee", label: t("expenses.employee"), bilingual: "employee" },
    { key: "expenseDate", label: tf("date"), type: "date", sortable: true },
    { key: "expenseType", label: t("expenses.expenseType"), bilingual: "expenseType.name" },
    { key: "supplierName", label: t("expenses.supplier") },
    { key: "purpose", label: t("expenses.purpose"), hidden: true },
    { key: "total", label: tf("total"), type: "money", align: "end", sortable: true },
    { key: "settleDueDate", label: t("expenses.settleDue"), type: "date", sortable: true, hidden: true },
    { key: "status", label: tf("status"), type: "enum", enumName: "ExpenseStatus", tones: { DRAFT: "secondary", PENDING_APPROVAL: "warning", APPROVED: "info", REJECTED: "destructive", PAID: "success", SETTLED: "success", CANCELLED: "destructive" } },
  ];
}

// Expenses send their own approved notice: it says payment follows as a separate step.
for (const docType of APPROVAL_DOC_TYPES) {
  sendsOwnApprovedNotice(docType);
  registerApprovalHooks(docType, {
    onApproved: (tx, req) => onApproved(tx, req.docId),
    onRejected: async (tx, req) => { await tx.expenseRequest.update({ where: { id: req.docId }, data: { status: "REJECTED", decidedAt: new Date() } }); },
    // Returned for correction: back to a draft the employee can fix and send again.
    onReturned: async (tx, req) => { await tx.expenseRequest.update({ where: { id: req.docId }, data: { status: "DRAFT" } }); },
  });
  DOC_LINKS[docType] = link;
}
registerCronJob("expense-reminders", () => runExpenseReminders());
