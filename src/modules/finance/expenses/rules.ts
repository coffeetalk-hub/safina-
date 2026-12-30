/**
 * Expense and cash-advance rules. Pure: no database, no clock.
 *
 * The limits are company settings (see settings.ts) because Operations Excellence has not
 * finalised them. Who approves which amount is not here either: that is the approval policy.
 */

export type ExpenseKind = "EXPENSE" | "ADVANCE";

export type ExpenseRules = {
  /** No submission without a receipt or tax invoice attached. */
  requireReceipt: boolean;
  /** Above this total an employee is sent to a purchase request instead. 0 = no limit. */
  purchaseRequestAbove: number;
  /** Above this total the purchase should have been approved before it was made. 0 = off. */
  preApprovalAbove: number;
  /** Days either side within which purchases from one supplier are read as one purchase. */
  splitWindowDays: number;
  /** Working days an employee has to settle a cash advance. */
  advanceSettleDays: number;
};

const r2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;
const DAY = 86_400_000;

/** VAT and total for a net amount at a percentage rate. */
export function expenseTotals(net: number, ratePct: number | null | undefined) {
  const taxAmount = r2((net * (ratePct ?? 0)) / 100);
  return { taxAmount, total: r2(net + taxAmount) };
}

/** Which approval route a request follows. A lost receipt has its own, stricter route. */
export function approvalDocType(r: { kind: ExpenseKind; receiptMissing: boolean }) {
  if (r.kind === "ADVANCE") return "CASH_ADVANCE";
  return r.receiptMissing ? "EXPENSE_NO_RECEIPT" : "EXPENSE";
}

/**
 * Why a request cannot be submitted. Empty when it can.
 * `onBehalf` is true when Finance files for an employee: they may record a purchase above the
 * purchase-request limit that has already happened.
 */
export function submitProblems(r: { kind: ExpenseKind; total: number; hasReceipt: boolean; receiptMissing: boolean; receiptMissingReason?: string | null; onBehalf: boolean }, rules: ExpenseRules): string[] {
  const out: string[] = [];
  if (!(r.total > 0)) out.push("EXPENSE_AMOUNT_REQUIRED");
  if (r.kind === "ADVANCE") return out; // nothing has been bought yet
  if (r.receiptMissing) {
    if (!r.receiptMissingReason || r.receiptMissingReason.trim().length < 10) out.push("EXPENSE_RECEIPT_REASON_REQUIRED");
  } else if (rules.requireReceipt && !r.hasReceipt) out.push("EXPENSE_RECEIPT_REQUIRED");
  if (rules.purchaseRequestAbove > 0 && r.total > rules.purchaseRequestAbove && !r.onBehalf) out.push("EXPENSE_USE_PURCHASE_REQUEST");
  return out;
}

export const normalizeSupplier = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
export const normalizeInvoiceNo = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export type ExpenseLike = { id: string; number: string; employeeId: string; supplierName: string | null; invoiceNumber: string | null; /** YYYY-MM-DD */ expenseDate: string; total: number };

/**
 * Other requests that look like the same receipt:
 * - INVOICE: same supplier and same invoice number, whoever claimed it.
 * - SAME_DAY_AMOUNT: same supplier, same day and same total, when either has no invoice number to compare.
 */
export function findDuplicates(c: ExpenseLike, others: ExpenseLike[]) {
  const supplier = normalizeSupplier(c.supplierName), inv = normalizeInvoiceNo(c.invoiceNumber);
  if (!supplier) return [];
  const out: { id: string; number: string; reason: "INVOICE" | "SAME_DAY_AMOUNT" }[] = [];
  for (const o of others) {
    if (o.id === c.id || normalizeSupplier(o.supplierName) !== supplier) continue;
    const oInv = normalizeInvoiceNo(o.invoiceNumber);
    if (inv && oInv) { if (inv === oInv) out.push({ id: o.id, number: o.number, reason: "INVOICE" }); continue; }
    if (o.expenseDate === c.expenseDate && Math.abs(o.total - c.total) < 0.005) out.push({ id: o.id, number: o.number, reason: "SAME_DAY_AMOUNT" });
  }
  return out;
}

/**
 * A purchase cut into pieces to stay under a limit: the same employee, the same supplier, within the
 * window, where this request is at or under a limit but the pieces together are over it.
 * Returns the highest limit crossed, or null.
 */
export function findSplit(c: ExpenseLike, others: ExpenseLike[], rules: Pick<ExpenseRules, "splitWindowDays" | "purchaseRequestAbove" | "preApprovalAbove">) {
  const supplier = normalizeSupplier(c.supplierName);
  if (!supplier || rules.splitWindowDays <= 0) return null;
  const at = Date.parse(c.expenseDate);
  const near = others.filter((o) => o.id !== c.id && o.employeeId === c.employeeId && normalizeSupplier(o.supplierName) === supplier && Math.abs(Date.parse(o.expenseDate) - at) <= rules.splitWindowDays * DAY);
  if (!near.length) return null;
  const sum = r2(near.reduce((a, o) => a + o.total, c.total));
  const limits = [rules.purchaseRequestAbove, rules.preApprovalAbove].filter((l) => l > 0).sort((a, b) => b - a);
  const limit = limits.find((l) => c.total <= l && sum > l);
  return limit == null ? null : { limit, sum, numbers: near.map((o) => o.number), ids: near.map((o) => o.id) };
}

/** True when a purchase above the pre-approval limit was made before the request was sent. */
export function boughtBeforeApproval(r: { kind: ExpenseKind; total: number; expenseDate: string; submittedOn: string }, rules: Pick<ExpenseRules, "preApprovalAbove">) {
  return r.kind === "EXPENSE" && rules.preApprovalAbove > 0 && r.total > rules.preApprovalAbove && r.expenseDate <= r.submittedOn;
}

/**
 * Settling an advance: what was spent (net and VAT) against what was handed over.
 * The employee returns what is left, or is owed the difference when they spent more.
 */
export function settleAdvance(advance: number, spentNet: number, ratePct: number | null | undefined) {
  const { taxAmount, total } = expenseTotals(spentNet, ratePct);
  return { spentTaxAmount: taxAmount, spentTotal: total, returned: r2(Math.max(0, advance - total)), owed: r2(Math.max(0, total - advance)) };
}

/** Where an advance stands against its settlement date (ISO days). Negative = days still left. */
export function daysOverdue(dueDate: string, today: string) {
  return Math.round((Date.parse(today) - Date.parse(dueDate)) / DAY);
}

/** One reminder a day from the due date on, until the advance is settled. */
export function needsReminder(dueDate: string | null, today: string, remindedOn: string | null) {
  return Boolean(dueDate) && daysOverdue(dueDate as string, today) >= 0 && remindedOn !== today;
}

/** What is left of a cost-center budget once posted spending and approved-but-unpaid requests are taken off. */
export function budgetRemaining(b: { budget: number; actual: number; committed: number }, thisRequest = 0) {
  const remaining = r2(b.budget - b.actual - b.committed);
  return { remaining, afterThis: r2(remaining - thisRequest), over: remaining - thisRequest < 0 };
}
