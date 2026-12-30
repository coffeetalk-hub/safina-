import { describe, expect, it } from "vitest";
import { approvalDocType, boughtBeforeApproval, budgetRemaining, daysOverdue, expenseTotals, findDuplicates, findSplit, needsReminder, normalizeInvoiceNo, settleAdvance, submitProblems, type ExpenseLike, type ExpenseRules } from "@/modules/finance/expenses/rules";
import { advanceDue, advanceSettled, expenseApproved, expensePaid, expenseToPay, type ExpenseMessageContext } from "@/modules/finance/expenses/messages";
import { expenseSettingsSchema } from "@/modules/finance/expenses/settings";
import { ROLE_TEMPLATES } from "@/core/rbac/permissions";

const rules: ExpenseRules = { requireReceipt: true, purchaseRequestAbove: 500, preApprovalAbove: 200, splitWindowDays: 7, advanceSettleDays: 3 };
const claim = (o: Partial<ExpenseLike> = {}): ExpenseLike => ({ id: "a", number: "EXP-1", employeeId: "e1", supplierName: "Jarir Bookstore", invoiceNumber: "INV-100", expenseDate: "2027-01-10", total: 115, ...o });

describe("expense totals", () => {
  it("adds VAT at the tax code's rate", () => {
    expect(expenseTotals(100, 15)).toEqual({ taxAmount: 15, total: 115 });
    expect(expenseTotals(33.33, 15)).toEqual({ taxAmount: 5, total: 38.33 });
  });
  it("has no VAT without a tax code", () => expect(expenseTotals(80, null)).toEqual({ taxAmount: 0, total: 80 }));
});

describe("default settings", () => {
  it("match the draft limits until someone changes them", () => expect(expenseSettingsSchema.parse({})).toEqual(rules));
  it("read stored values", () => expect(expenseSettingsSchema.parse({ purchaseRequestAbove: 1000, requireReceipt: false })).toMatchObject({ purchaseRequestAbove: 1000, requireReceipt: false }));
});

describe("approval route", () => {
  it("sends a normal claim, a lost receipt and an advance down different routes", () => {
    expect(approvalDocType({ kind: "EXPENSE", receiptMissing: false })).toBe("EXPENSE");
    expect(approvalDocType({ kind: "EXPENSE", receiptMissing: true })).toBe("EXPENSE_NO_RECEIPT");
    expect(approvalDocType({ kind: "ADVANCE", receiptMissing: false })).toBe("CASH_ADVANCE");
  });
});

describe("submitting", () => {
  const base = { kind: "EXPENSE" as const, total: 115, hasReceipt: true, receiptMissing: false, onBehalf: false };
  it("accepts a claim with a receipt", () => expect(submitProblems(base, rules)).toEqual([]));
  it("refuses a claim without a receipt", () => expect(submitProblems({ ...base, hasReceipt: false }, rules)).toEqual(["EXPENSE_RECEIPT_REQUIRED"]));
  it("accepts a lost receipt only with a written explanation", () => {
    expect(submitProblems({ ...base, hasReceipt: false, receiptMissing: true, receiptMissingReason: "lost" }, rules)).toEqual(["EXPENSE_RECEIPT_REASON_REQUIRED"]);
    expect(submitProblems({ ...base, hasReceipt: false, receiptMissing: true, receiptMissingReason: "The taxi driver had no receipt book." }, rules)).toEqual([]);
  });
  it("lets a company switch the receipt rule off", () => expect(submitProblems({ ...base, hasReceipt: false }, { ...rules, requireReceipt: false })).toEqual([]));
  it("sends amounts above the limit to a purchase request", () => {
    expect(submitProblems({ ...base, total: 500 }, rules)).toEqual([]);
    expect(submitProblems({ ...base, total: 500.01 }, rules)).toEqual(["EXPENSE_USE_PURCHASE_REQUEST"]);
  });
  it("lets Finance record a larger purchase for an employee", () => expect(submitProblems({ ...base, total: 900, onBehalf: true }, rules)).toEqual([]));
  it("has no upper limit when the setting is 0", () => expect(submitProblems({ ...base, total: 9000 }, { ...rules, purchaseRequestAbove: 0 })).toEqual([]));
  it("asks nothing of a cash advance but an amount", () => {
    expect(submitProblems({ ...base, kind: "ADVANCE", total: 2000, hasReceipt: false }, rules)).toEqual([]);
    expect(submitProblems({ ...base, kind: "ADVANCE", total: 0, hasReceipt: false }, rules)).toEqual(["EXPENSE_AMOUNT_REQUIRED"]);
  });
});

describe("duplicate invoices", () => {
  it("matches supplier and invoice number however they were typed", () => {
    expect(normalizeInvoiceNo(" inv 100 ")).toBe(normalizeInvoiceNo("INV-100"));
    const found = findDuplicates(claim(), [claim({ id: "b", number: "EXP-2", employeeId: "e2", supplierName: "  jarir   bookstore ", invoiceNumber: "inv100", expenseDate: "2027-01-02", total: 50 })]);
    expect(found).toEqual([{ id: "b", number: "EXP-2", reason: "INVOICE" }]);
  });
  it("does not flag a different invoice from the same supplier", () => expect(findDuplicates(claim(), [claim({ id: "b", invoiceNumber: "INV-101" })])).toEqual([]));
  it("falls back to day and amount when an invoice number is missing", () => {
    expect(findDuplicates(claim({ invoiceNumber: null }), [claim({ id: "b", number: "EXP-2" })])).toEqual([{ id: "b", number: "EXP-2", reason: "SAME_DAY_AMOUNT" }]);
    expect(findDuplicates(claim({ invoiceNumber: null }), [claim({ id: "b", total: 120 })])).toEqual([]);
  });
  it("ignores other suppliers and the claim itself", () => {
    expect(findDuplicates(claim(), [claim(), claim({ id: "b", supplierName: "Extra" })])).toEqual([]);
    expect(findDuplicates(claim({ supplierName: null }), [claim({ id: "b", supplierName: null })])).toEqual([]);
  });
});

describe("split purchases", () => {
  it("adds up claims from one supplier inside the window", () => {
    const s = findSplit(claim({ total: 300 }), [claim({ id: "b", number: "EXP-2", invoiceNumber: "INV-101", expenseDate: "2027-01-12", total: 280 })], rules);
    expect(s).toMatchObject({ limit: 500, sum: 580, numbers: ["EXP-2"] });
  });
  it("catches pieces kept under the lower limit too", () => expect(findSplit(claim({ total: 150 }), [claim({ id: "b", total: 120 })], rules)).toMatchObject({ limit: 200, sum: 270 }));
  it("leaves alone purchases outside the window, by someone else or under every limit", () => {
    expect(findSplit(claim({ total: 300 }), [claim({ id: "b", expenseDate: "2027-01-20", total: 280 })], rules)).toBeNull();
    expect(findSplit(claim({ total: 300 }), [claim({ id: "b", employeeId: "e2", total: 280 })], rules)).toBeNull();
    expect(findSplit(claim({ total: 60 }), [claim({ id: "b", total: 70 })], rules)).toBeNull();
  });
  it("says nothing when the claim alone is already over the limit", () => expect(findSplit(claim({ total: 600 }), [claim({ id: "b", total: 100 })], rules)).toBeNull());
});

describe("purchase before approval", () => {
  const r = { kind: "EXPENSE" as const, expenseDate: "2027-01-10", submittedOn: "2027-01-11" };
  it("is flagged above the limit only", () => {
    expect(boughtBeforeApproval({ ...r, total: 250 }, rules)).toBe(true);
    expect(boughtBeforeApproval({ ...r, total: 200 }, rules)).toBe(false);
    expect(boughtBeforeApproval({ ...r, total: 250 }, { preApprovalAbove: 0 })).toBe(false);
  });
});

describe("cash advance settlement", () => {
  it("returns what was not spent", () => expect(settleAdvance(1000, 600, 15)).toEqual({ spentTaxAmount: 90, spentTotal: 690, returned: 310, owed: 0 }));
  it("pays the employee the difference when they spent more", () => expect(settleAdvance(500, 500, 15)).toEqual({ spentTaxAmount: 75, spentTotal: 575, returned: 0, owed: 75 }));
  it("returns everything when nothing was spent", () => expect(settleAdvance(500, 0, 15)).toMatchObject({ spentTotal: 0, returned: 500, owed: 0 }));
  it("reminds once a day from the due date", () => {
    expect(daysOverdue("2027-01-13", "2027-01-15")).toBe(2);
    expect(needsReminder("2027-01-13", "2027-01-12", null)).toBe(false);
    expect(needsReminder("2027-01-13", "2027-01-13", null)).toBe(true);
    expect(needsReminder("2027-01-13", "2027-01-14", "2027-01-13")).toBe(true);
    expect(needsReminder("2027-01-13", "2027-01-14", "2027-01-14")).toBe(false);
    expect(needsReminder(null, "2027-01-14", null)).toBe(false);
  });
});

describe("cost center budget", () => {
  it("takes off spending and approved claims", () => expect(budgetRemaining({ budget: 10_000, actual: 6_000, committed: 1_500 }, 400)).toEqual({ remaining: 2500, afterThis: 2100, over: false }));
  it("says when a request goes over", () => expect(budgetRemaining({ budget: 1000, actual: 900, committed: 0 }, 300)).toMatchObject({ afterThis: -200, over: true }));
});

describe("emails", () => {
  const ctx: ExpenseMessageContext = { kind: "EXPENSE", number: "EXP-2027-0001", employee: { ar: "سارة أحمد", en: "Sara Ahmed" }, type: { ar: "وقود", en: "Fuel" }, purpose: "Client visit", total: 115, currency: "SAR", expenseDate: "2027-01-10", supplier: "Aldrees" };
  it("tell the employee the claim is approved and that payment follows", () => {
    const m = expenseApproved(ctx);
    expect(m.titleEn).toBe("Your expense claim EXP-2027-0001 is approved");
    expect(m.bodyEn).toContain("Amount: 115.00 SAR");
    expect(m.bodyEn).toContain("another message when it is paid");
    expect(m.titleAr).toContain("EXP-2027-0001");
  });
  it("tell Finance who is waiting to be paid", () => expect(expenseToPay(ctx).titleEn).toBe("Sara Ahmed: expense claim EXP-2027-0001 is ready to pay"));
  it("tell the employee when it is paid and how", () => {
    const m = expensePaid(ctx, { paidOn: "2027-01-12", method: "BANK" });
    expect(m.titleEn).toBe("Your expense claim EXP-2027-0001 has been paid");
    expect(m.bodyEn).toContain("Paid by: bank transfer");
    expect(m.bodyEn).not.toContain("Settle");
  });
  it("give the settlement date when an advance is paid out", () => {
    const m = expensePaid({ ...ctx, kind: "ADVANCE", type: null }, { paidOn: "2027-01-12", method: "PETTY_CASH", settleDueDate: "2027-01-17" });
    expect(m.titleEn).toContain("paid out");
    expect(m.bodyEn).toContain("by 2027-01-17");
    expect(m.bodyAr).toContain("2027-01-17");
  });
  it("word reminders for the employee and for Finance", () => {
    const adv = { ...ctx, kind: "ADVANCE" as const, type: null };
    expect(advanceDue("EMPLOYEE", adv, { settleDueDate: "2027-01-17", overdueDays: 0 }).titleEn).toContain("due for settlement today");
    expect(advanceDue("EMPLOYEE", adv, { settleDueDate: "2027-01-17", overdueDays: 2 }).titleEn).toContain("overdue");
    const f = advanceDue("FINANCE", adv, { settleDueDate: "2027-01-17", overdueDays: 1 });
    expect(f.titleEn).toBe("Advance overdue: Sara Ahmed (EXP-2027-0001)");
    expect(f.bodyEn).toContain("Overdue by 1 day");
  });
  it("sum up a settlement", () => {
    const m = advanceSettled({ ...ctx, kind: "ADVANCE", total: 1000 }, { spent: 690, returned: 310, owed: 0 });
    expect(m.bodyEn).toContain("Returned: 310.00 SAR");
    expect(m.bodyEn).not.toContain("Paid to you");
  });
});

describe("permissions", () => {
  const has = (role: string, p: string) => ROLE_TEMPLATES[role].permissions().includes(p as never);
  it("let every employee claim for themselves without seeing other people's claims", () => {
    for (const role of ["EMPLOYEE", "HR", "CEO"]) expect(has(role, "finance.myExpense:create")).toBe(true);
    expect(has("EMPLOYEE", "finance.expense:view")).toBe(false);
    expect(has("HR", "finance.expense:view")).toBe(false);
  });
  it("let Finance see and pay, and only the finance manager undo a payment", () => {
    expect(has("ACCOUNTANT", "finance.expense:edit")).toBe(true);
    expect(has("ACCOUNTANT", "finance.expense:approve")).toBe(false);
    expect(has("FINANCE_MANAGER", "finance.expense:approve")).toBe(true);
  });
});
