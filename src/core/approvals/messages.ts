/** Wording of approval notifications and emails, in Arabic and English. */

export type ApprovalEvent = "REQUESTED" | "SUBMITTED" | "APPROVED" | "REJECTED" | "RETURNED" | "CANCELLED" | "REMINDER" | "ESCALATED";
type Name = { ar: string; en: string };

export const DOC_TYPE_LABELS: Record<string, Name> = {
  JOURNAL: { ar: "قيد يومية", en: "Journal entry" },
  INVOICE: { ar: "فاتورة", en: "Invoice" },
  CREDIT_NOTE: { ar: "إشعار دائن", en: "Credit note" },
  BILL: { ar: "فاتورة مورد", en: "Vendor bill" },
  PAYMENT: { ar: "سند صرف", en: "Payment" },
  QUOTATION: { ar: "عرض سعر", en: "Quotation" },
  SALES_ORDER: { ar: "أمر بيع", en: "Sales order" },
  PURCHASE_REQUEST: { ar: "طلب شراء", en: "Purchase request" },
  PURCHASE_ORDER: { ar: "أمر شراء", en: "Purchase order" },
  LEAVE: { ar: "طلب إجازة", en: "Leave request" },
  LOAN: { ar: "طلب سلفة", en: "Loan request" },
  PAYROLL: { ar: "مسير رواتب", en: "Payroll run" },
  PETTY_CASH: { ar: "سند عهدة نقدية", en: "Petty cash voucher" },
  BUDGET: { ar: "موازنة", en: "Budget" },
  EXPENSE: { ar: "طلب مصروف", en: "Expense claim" },
  EXPENSE_NO_RECEIPT: { ar: "طلب مصروف بدون إيصال", en: "Expense claim without a receipt" },
  CASH_ADVANCE: { ar: "طلب سلفة نقدية", en: "Cash advance request" },
};

export function docLabel(docType: string): Name {
  return DOC_TYPE_LABELS[docType] ?? { ar: docType, en: docType };
}

export type MessageContext = {
  docType: string;
  docNumber?: string | null;
  requester: Name;
  /** Who approved, returned, rejected or cancelled. */
  actor?: Name | null;
  comment?: string | null;
  step?: Name | null;
  /** The approver this reader stands in for (delegation). */
  onBehalfOf?: Name | null;
};

const TITLES: Record<ApprovalEvent, (d: Name) => Name> = {
  REQUESTED: (d) => ({ ar: `بانتظار اعتمادك: ${d.ar}`, en: `Waiting for your approval: ${d.en}` }),
  SUBMITTED: (d) => ({ ar: `تم إرسال ${d.ar} للاعتماد`, en: `${d.en} was sent for approval` }),
  APPROVED: (d) => ({ ar: `تم اعتماد ${d.ar}`, en: `${d.en} was approved` }),
  REJECTED: (d) => ({ ar: `تم رفض ${d.ar}`, en: `${d.en} was rejected` }),
  RETURNED: (d) => ({ ar: `أُعيد ${d.ar} للتعديل`, en: `${d.en} was returned for correction` }),
  CANCELLED: (d) => ({ ar: `تم إلغاء ${d.ar}`, en: `${d.en} was cancelled` }),
  REMINDER: (d) => ({ ar: `تذكير: ${d.ar} بانتظار اعتمادك`, en: `Reminder: ${d.en} is waiting for your approval` }),
  ESCALATED: (d) => ({ ar: `تصعيد: ${d.ar} لم يُعتمد بعد`, en: `Escalation: ${d.en} has not been approved yet` }),
};

/** Title and body for one event. The body is plain text with one fact per line. */
export function approvalMessage(event: ApprovalEvent, c: MessageContext) {
  const label = docLabel(c.docType);
  const doc: Name = c.docNumber ? { ar: `${label.ar} ${c.docNumber}`, en: `${label.en} ${c.docNumber}` } : label;
  const title = TITLES[event](doc);
  const ar: string[] = [];
  const en: string[] = [];
  const toApprover = event === "REQUESTED" || event === "REMINDER" || event === "ESCALATED";

  if (toApprover || event === "CANCELLED") {
    ar.push(`مقدم الطلب: ${c.requester.ar}`);
    en.push(`Requested by: ${c.requester.en}`);
  }
  if (c.step && (toApprover || event === "SUBMITTED")) {
    ar.push(`${event === "SUBMITTED" ? "الخطوة الحالية" : "الخطوة"}: ${c.step.ar}`);
    en.push(`${event === "SUBMITTED" ? "Current step" : "Step"}: ${c.step.en}`);
  }
  if (c.onBehalfOf) {
    ar.push(`أنت تعتمد نيابةً عن: ${c.onBehalfOf.ar}`);
    en.push(`You are approving on behalf of: ${c.onBehalfOf.en}`);
  }
  if (event === "ESCALATED") {
    ar.push("تجاوز الطلب المدة المحددة للاعتماد، ويمكنك الآن اعتماده أو متابعته مع المعتمد.");
    en.push("The request has passed its approval time. You can now approve it or follow up with the approver.");
  }
  if (c.actor && !toApprover && event !== "SUBMITTED") {
    ar.push(`بواسطة: ${c.actor.ar}`);
    en.push(`By: ${c.actor.en}`);
  }
  if (c.comment) {
    ar.push(`${event === "RETURNED" || event === "REJECTED" ? "السبب" : "ملاحظة"}: ${c.comment}`);
    en.push(`${event === "RETURNED" || event === "REJECTED" ? "Reason" : "Comment"}: ${c.comment}`);
  }
  if (event === "RETURNED") {
    ar.push("عدّل الطلب ثم أعد إرساله.");
    en.push("Correct the request and send it again.");
  }
  return { titleAr: title.ar, titleEn: title.en, bodyAr: ar.join("\n") || undefined, bodyEn: en.join("\n") || undefined };
}
