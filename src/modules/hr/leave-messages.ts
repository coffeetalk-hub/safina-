/**
 * Wording of the leave confirmation sent after final approval, in Arabic and English.
 * Pure text building: who receives which version is decided in leave.ts.
 *
 * - EMPLOYEE: type, dates, days, return date and remaining balance.
 * - HR: the same, plus the reason.
 * - MANAGER: the same as the employee's, without the reason or any document. Nothing medical beyond the type.
 * - TEAM: name and dates only. Never the type, the reason or the balance.
 */
import type { LeaveKind } from "./leave-rules";

export type LeaveAudience = "EMPLOYEE" | "MANAGER" | "HR" | "TEAM";
type Name = { ar: string; en: string };

export type LeaveMessageContext = {
  kind: LeaveKind;
  number: string;
  employee: Name;
  type: Name;
  /** ISO dates (YYYY-MM-DD): read the same way in both languages. */
  startDate: string;
  endDate: string;
  returnDate: string;
  days: number;
  /** Short permission only. */
  startTime?: string | null;
  endTime?: string | null;
  hours?: number | null;
  /** Remaining balance after this leave, when the type has one. */
  remaining?: number | null;
  /** Name of the type the balance belongs to, when it is another type (emergency leave uses annual). */
  balanceOf?: Name | null;
  reason?: string | null;
  /** When the supporting document is due, if it is still missing. */
  proofDueDate?: string | null;
};

const n = (x: number) => String(Math.round(x * 100) / 100);

function period(c: LeaveMessageContext): Name {
  if (c.kind === "PERMISSION") return { ar: `${c.startDate}، من ${c.startTime} إلى ${c.endTime}`, en: `${c.startDate}, ${c.startTime} to ${c.endTime}` };
  if (c.startDate === c.endDate) return { ar: c.startDate, en: c.startDate };
  return { ar: `من ${c.startDate} إلى ${c.endDate}`, en: `${c.startDate} to ${c.endDate}` };
}

/** What the team is told the person is doing: away, or working remotely. Never the leave type. */
function teamStatus(kind: LeaveKind): Name {
  if (kind === "REMOTE") return { ar: "يعمل عن بعد", en: "will work remotely" };
  if (kind === "PERMISSION") return { ar: "خارج المكتب", en: "will be out of the office" };
  return { ar: "في إجازة", en: "will be away" };
}

export function leaveConfirmation(audience: LeaveAudience, c: LeaveMessageContext) {
  const p = period(c);
  if (audience === "TEAM") {
    const s = teamStatus(c.kind);
    const back = c.kind === "LEAVE" ? { ar: `\nالعودة: ${c.returnDate}`, en: `\nBack on: ${c.returnDate}` } : { ar: "", en: "" };
    return {
      titleAr: `${c.employee.ar} ${s.ar}: ${p.ar}`,
      titleEn: `${c.employee.en} ${s.en}: ${p.en}`,
      bodyAr: `${c.employee.ar} ${s.ar}.\nالتاريخ: ${p.ar}${back.ar}`,
      bodyEn: `${c.employee.en} ${s.en}.\nDates: ${p.en}${back.en}`,
    };
  }

  const mine = audience === "EMPLOYEE";
  const titleAr = mine ? `تأكيد: تمت الموافقة على ${c.type.ar} ${c.number}` : `تأكيد: ${c.type.ar} لـ ${c.employee.ar} (${c.number})`;
  const titleEn = mine ? `Confirmed: your ${c.type.en.toLowerCase()} ${c.number} is approved` : `Confirmed: ${c.type.en.toLowerCase()} for ${c.employee.en} (${c.number})`;

  const ar: string[] = [];
  const en: string[] = [];
  if (!mine) { ar.push(`الموظف: ${c.employee.ar}`); en.push(`Employee: ${c.employee.en}`); }
  ar.push(`النوع: ${c.type.ar}`); en.push(`Type: ${c.type.en}`);
  ar.push(`التاريخ: ${p.ar}`); en.push(`Dates: ${p.en}`);
  if (c.kind === "PERMISSION") {
    ar.push(`المدة: ${n(c.hours ?? 0)} ساعة`); en.push(`Length: ${n(c.hours ?? 0)} hours`);
  } else {
    ar.push(`عدد الأيام: ${n(c.days)}`); en.push(`Days: ${n(c.days)}`);
    if (c.kind === "LEAVE") { ar.push(`تاريخ العودة: ${c.returnDate}`); en.push(`Return date: ${c.returnDate}`); }
  }
  if (c.remaining != null) {
    const of = c.balanceOf ? { ar: ` (${c.balanceOf.ar})`, en: ` (${c.balanceOf.en.toLowerCase()})` } : { ar: "", en: "" };
    ar.push(`الرصيد المتبقي${of.ar}: ${n(c.remaining)} يوم`); en.push(`Remaining balance${of.en}: ${n(c.remaining)} days`);
  }
  if (audience === "HR" && c.reason?.trim()) { ar.push(`السبب: ${c.reason.trim()}`); en.push(`Reason: ${c.reason.trim()}`); }
  if (c.proofDueDate && audience !== "MANAGER") {
    ar.push(mine ? `يرجى إرفاق المستند المؤيد في موعد أقصاه ${c.proofDueDate}.` : `المستند المؤيد مطلوب في موعد أقصاه ${c.proofDueDate}.`);
    en.push(mine ? `Please attach the supporting document by ${c.proofDueDate}.` : `The supporting document is due by ${c.proofDueDate}.`);
  }
  return { titleAr, titleEn, bodyAr: ar.join("\n"), bodyEn: en.join("\n") };
}

/** HR decided outside the approval inbox: tell the employee the request was rejected. */
export function leaveRejected(c: Pick<LeaveMessageContext, "number" | "type" | "startDate" | "endDate" | "kind" | "startTime" | "endTime">) {
  const p = period(c as LeaveMessageContext);
  return {
    titleAr: `تم رفض ${c.type.ar} ${c.number}`,
    titleEn: `Your ${c.type.en.toLowerCase()} ${c.number} was rejected`,
    bodyAr: `النوع: ${c.type.ar}\nالتاريخ: ${p.ar}\nلم يُخصم شيء من رصيدك.`,
    bodyEn: `Type: ${c.type.en}\nDates: ${p.en}\nNothing was deducted from your balance.`,
  };
}

/** An approved leave was cancelled: tell the people who received the confirmation. */
export function leaveCancelled(c: { number: string; employee: Name; startDate: string; endDate: string }) {
  const ar = c.startDate === c.endDate ? c.startDate : `من ${c.startDate} إلى ${c.endDate}`;
  const en = c.startDate === c.endDate ? c.startDate : `${c.startDate} to ${c.endDate}`;
  return {
    titleAr: `تم إلغاء الإجازة المعتمدة ${c.number} (${c.employee.ar})`,
    titleEn: `Approved leave ${c.number} was cancelled (${c.employee.en})`,
    bodyAr: `الموظف: ${c.employee.ar}\nالتاريخ: ${ar}\nأُعيد الرصيد وحُدّث سجل الحضور.`,
    bodyEn: `Employee: ${c.employee.en}\nDates: ${en}\nThe balance was restored and attendance was updated.`,
  };
}
