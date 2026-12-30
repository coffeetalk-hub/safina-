/**
 * Wording of expense and cash-advance emails, in Arabic and English. Pure text building:
 * who receives what is decided in service.ts.
 */
import type { ExpenseKind } from "./rules";

type Name = { ar: string; en: string };
export type ExpenseMessageContext = {
  kind: ExpenseKind;
  number: string;
  employee: Name;
  /** Expense type; absent on a cash advance. */
  type?: Name | null;
  purpose: string;
  total: number;
  currency: string;
  /** ISO date. */
  expenseDate: string;
  supplier?: string | null;
};

const money = (x: number, cur: string) => `${(Math.round(x * 100) / 100).toFixed(2)} ${cur}`;
const what = (c: ExpenseMessageContext): Name => (c.kind === "ADVANCE" ? { ar: "السلفة النقدية", en: "cash advance" } : { ar: "طلب المصروف", en: "expense claim" });

function details(c: ExpenseMessageContext): Name {
  const ar = [`المبلغ: ${money(c.total, c.currency)}`, c.type ? `النوع: ${c.type.ar}` : null, `الغرض: ${c.purpose}`, c.supplier ? `المورد: ${c.supplier}` : null, `التاريخ: ${c.expenseDate}`];
  const en = [`Amount: ${money(c.total, c.currency)}`, c.type ? `Type: ${c.type.en}` : null, `Purpose: ${c.purpose}`, c.supplier ? `Supplier: ${c.supplier}` : null, `Date: ${c.expenseDate}`];
  return { ar: ar.filter(Boolean).join("\n"), en: en.filter(Boolean).join("\n") };
}

/** To the employee after the last approval. Payment is a separate step, and the message says so. */
export function expenseApproved(c: ExpenseMessageContext) {
  const w = what(c), d = details(c);
  const next = c.kind === "ADVANCE"
    ? { ar: "ستسلّمك المالية المبلغ، وستصلك رسالة عند الصرف.", en: "Finance will hand over the money, and you will get another message when it is paid out." }
    : { ar: "ستقوم المالية بالسداد، وستصلك رسالة عند الدفع.", en: "Finance will now pay it, and you will get another message when it is paid." };
  return { titleAr: `تمت الموافقة على ${w.ar} ${c.number}`, titleEn: `Your ${w.en} ${c.number} is approved`, bodyAr: `${d.ar}\n\n${next.ar}`, bodyEn: `${d.en}\n\n${next.en}` };
}

/** To Finance after the last approval: something is waiting to be paid. */
export function expenseToPay(c: ExpenseMessageContext) {
  const w = what(c), d = details(c);
  return { titleAr: `${w.ar} ${c.number} بانتظار الصرف: ${c.employee.ar}`, titleEn: `${c.employee.en}: ${w.en} ${c.number} is ready to pay`, bodyAr: d.ar, bodyEn: d.en };
}

/** To the employee when Finance pays. For an advance it also says when the receipts are due. */
export function expensePaid(c: ExpenseMessageContext, p: { paidOn: string; method: "PETTY_CASH" | "BANK"; settleDueDate?: string | null }) {
  const w = what(c);
  const how = p.method === "BANK" ? { ar: "تحويل بنكي", en: "bank transfer" } : { ar: "نقداً من العهدة", en: "cash from petty cash" };
  const lines = { ar: [`المبلغ: ${money(c.total, c.currency)}`, `طريقة الدفع: ${how.ar}`, `تاريخ الدفع: ${p.paidOn}`], en: [`Amount: ${money(c.total, c.currency)}`, `Paid by: ${how.en}`, `Paid on: ${p.paidOn}`] };
  if (c.kind === "ADVANCE" && p.settleDueDate) {
    lines.ar.push("", `يجب تسوية السلفة بالإيصالات وإعادة المتبقي في موعد أقصاه ${p.settleDueDate}.`);
    lines.en.push("", `Settle the advance with your receipts and return what is left by ${p.settleDueDate}.`);
  }
  return {
    titleAr: c.kind === "ADVANCE" ? `تم صرف السلفة النقدية ${c.number}` : `تم دفع المصروف ${c.number}`,
    titleEn: c.kind === "ADVANCE" ? `Your ${w.en} ${c.number} has been paid out` : `Your ${w.en} ${c.number} has been paid`,
    bodyAr: lines.ar.join("\n"), bodyEn: lines.en.join("\n"),
  };
}

/** Reminder that an advance is due or overdue. `overdueDays` 0 = due today. */
export function advanceDue(audience: "EMPLOYEE" | "FINANCE", c: ExpenseMessageContext, p: { settleDueDate: string; overdueDays: number }) {
  const late = p.overdueDays > 0;
  const amount = money(c.total, c.currency);
  if (audience === "FINANCE") return {
    titleAr: late ? `سلفة متأخرة التسوية: ${c.employee.ar} (${c.number})` : `سلفة تستحق التسوية اليوم: ${c.employee.ar} (${c.number})`,
    titleEn: late ? `Advance overdue: ${c.employee.en} (${c.number})` : `Advance due today: ${c.employee.en} (${c.number})`,
    bodyAr: `المبلغ: ${amount}\nموعد التسوية: ${p.settleDueDate}${late ? `\nمتأخرة ${p.overdueDays} يوم` : ""}`,
    bodyEn: `Amount: ${amount}\nDue: ${p.settleDueDate}${late ? `\nOverdue by ${p.overdueDays} day${p.overdueDays === 1 ? "" : "s"}` : ""}`,
  };
  return {
    titleAr: late ? `تسوية السلفة ${c.number} متأخرة` : `تسوية السلفة ${c.number} مستحقة اليوم`,
    titleEn: late ? `Your cash advance ${c.number} is overdue for settlement` : `Your cash advance ${c.number} is due for settlement today`,
    bodyAr: `المبلغ: ${amount}\nموعد التسوية: ${p.settleDueDate}\n\nسلّم الإيصالات والمبلغ المتبقي إلى المالية.`,
    bodyEn: `Amount: ${amount}\nDue: ${p.settleDueDate}\n\nHand your receipts and any money left to Finance.`,
  };
}

/** To the employee once Finance has settled the advance. */
export function advanceSettled(c: ExpenseMessageContext, p: { spent: number; returned: number; owed: number }) {
  const ar = [`السلفة: ${money(c.total, c.currency)}`, `المصروف: ${money(p.spent, c.currency)}`], en = [`Advance: ${money(c.total, c.currency)}`, `Spent: ${money(p.spent, c.currency)}`];
  if (p.returned > 0) { ar.push(`المُعاد: ${money(p.returned, c.currency)}`); en.push(`Returned: ${money(p.returned, c.currency)}`); }
  if (p.owed > 0) { ar.push(`المستحق لك: ${money(p.owed, c.currency)}`); en.push(`Paid to you: ${money(p.owed, c.currency)}`); }
  return { titleAr: `تمت تسوية السلفة النقدية ${c.number}`, titleEn: `Your cash advance ${c.number} is settled`, bodyAr: ar.join("\n"), bodyEn: en.join("\n") };
}
