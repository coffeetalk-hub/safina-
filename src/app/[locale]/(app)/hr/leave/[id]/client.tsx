"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { ArrowLeft, Ban, Check, Loader2, Save, Send, Trash2, X } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Combobox } from "@/components/ui/combobox";
import { useToast } from "@/components/ui/toast";
import { useActionError } from "@/lib/action-errors";
import { ConfirmButton } from "@/components/forms/confirm-button";
import { DocStatus } from "@/components/finance/doc-toolbar";
import { PageHeader } from "@/components/shell/page-header";
import { AttachmentsPanel, type AttachmentItem } from "@/components/attachments/attachments-panel";
import { usePendingAttachments } from "@/components/attachments/pending";
import { cancelLeaveAction, decideLeaveAction, deleteLeaveAction, saveLeaveAction, submitLeaveAction } from "@/modules/hr/actions";
import { isoDay, leaveDays, noticeCheck, permissionHours, proofDueDate, returnDate, type LeaveTypeRules } from "@/modules/hr/leave-rules";
import { formatDateTime } from "@/lib/dates";

type Opt = { value: string; label: string };
export type TypeOpt = Opt & Omit<LeaveTypeRules, "maxDaysPerRequest"> & { code: string; max: number | null; isPaid: boolean; balanceTypeId: string | null };
type Calendar = { weekendDays: string; holidays: string[]; dailyHours: number; enforceNotice: boolean };
type Bal = { leaveTypeId: string; remaining: number; entitled: number; taken: number; leaveType: { nameAr: string; nameEn: string } };
export type LeaveDoc = { id: string; number: string; status: string; employeeId: string; employeeAr: string; employeeEn: string; leaveTypeId: string; startDate: string; endDate: string; days: number; startTime: string | null; endTime: string | null; hours: number | null; proofDueDate: string | null; reason: string | null; approvals: { step: number; decision: string; comment: string | null; at: string; user: { nameAr: string; nameEn: string } | null }[] };

export function LeaveEditor({ doc, employees, types, defaultEmployeeId, balances, perms, attachments, canAttach, calendar, restricted }: { doc: LeaveDoc | null; employees: Opt[]; types: TypeOpt[]; defaultEmployeeId: string; balances: Bal[]; perms: { create: boolean; edit: boolean; delete: boolean; approve: boolean; allEmployees: boolean }; attachments: AttachmentItem[]; canAttach: { upload: boolean; delete: boolean }; calendar: Calendar; restricted: boolean }) {
  const t = useTranslations("hr"); const tf = useTranslations("fields"); const tc = useTranslations("common"); const tk = useTranslations("enums");
  const locale = useLocale(); const ar = locale === "ar"; const toast = useToast(); const router = useRouter();
  const editable = !restricted && (!doc || doc.status === "DRAFT" || doc.status === "REJECTED");
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = React.useState({ employeeId: doc?.employeeId ?? defaultEmployeeId, leaveTypeId: doc?.leaveTypeId ?? (types.find((x) => x.code === "ANNUAL")?.value ?? types[0]?.value ?? ""), startDate: doc?.startDate.slice(0, 10) ?? today, endDate: doc?.endDate.slice(0, 10) ?? today, startTime: doc?.startTime ?? "", endTime: doc?.endTime ?? "", reason: doc?.reason ?? "" });
  const [busy, setBusy] = React.useState<string | null>(null);
  const type = types.find((x) => x.value === f.leaveTypeId);
  const cal = React.useMemo(() => ({ weekendDays: calendar.weekendDays, holidays: new Set(calendar.holidays) }), [calendar]);
  const permission = type?.kind === "PERMISSION";
  const endDate = permission ? f.startDate : f.endDate;
  const valid = Boolean(type && f.startDate && endDate && endDate >= f.startDate);
  const start = new Date(f.startDate), end = new Date(endDate);
  const hours = permission ? permissionHours(f.startTime, f.endTime) : 0;
  // A short permission uses a share of a working day; everything else is counted the way its type says.
  const days = !valid || !type ? 0 : permission ? Math.round((hours / calendar.dailyHours) * 100) / 100 : leaveDays(start, end, type, cal);
  const bal = balances.find((b) => b.leaveTypeId === type?.balanceTypeId);
  const notice = valid && type ? noticeCheck(new Date(today), start, days, type, cal) : null;
  const back = valid && type?.kind === "LEAVE" ? isoDay(returnDate(end, cal)) : null;
  const proofDue = doc?.proofDueDate?.slice(0, 10) ?? (valid && type ? (proofDueDate(start, type, cal)?.toISOString().slice(0, 10) ?? null) : null);
  const ready = valid && (permission ? hours > 0 : days > 0) && (!type?.requiresReason || f.reason.trim().length > 0);
  const errorText = useActionError();
  const pending = usePendingAttachments();
  const ta = useTranslations("foundation.attachments");
  const attachEntity = "LeaveRequest";
  const flushPending = async (id: string) => {
    if (!pending.files.length) return;
    const f = await pending.flush(attachEntity, id);
    if (f.failed.length) toast.error(ta("pendingFailed", { files: f.failed.join(", ") }));
  };
  const save = async () => {
    setBusy("save");
    const r = await saveLeaveAction({ id: doc?.id ?? null, ...f, endDate, startTime: permission ? f.startTime : null, endTime: permission ? f.endTime : null, reason: f.reason || null });
    setBusy(null);
    if (r.ok) { toast.success(tc("saved")); if (!doc) { await flushPending((r.data as { id: string }).id); router.replace(`/${locale}/hr/leave/${(r.data as { id: string }).id}`); } else router.refresh(); } else toast.error(errorText(r));
  };
  const onEmployee = (v: string | null) => { setF({ ...f, employeeId: v ?? "" }); if (!doc && v) router.replace(`/${locale}/hr/leave/new?employeeId=${v}`); };
  return (
    <>
      <PageHeader title={doc ? `${t("leave.one")} ${doc.number}` : t("leave.new")} description={doc ? (ar ? doc.employeeAr : doc.employeeEn) : undefined} actions={<><Button variant="ghost" size="sm" asChild><Link href={perms.allEmployees ? "/hr/leave" : restricted ? "/approvals" : "/hr/self"}><ArrowLeft className="rtl:rotate-180" /> {tc("back")}</Link></Button>{doc && <DocStatus status={doc.status} />}</>} />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2"><CardContent className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2"><Label>{t("employee")} *</Label><Combobox options={employees} value={f.employeeId} disabled={!editable || employees.length <= 1} onChange={onEmployee} allowClear={false} /></div>
          <div className="space-y-1 sm:col-span-2"><Label>{t("leaveType")} *</Label><Combobox options={types} value={f.leaveTypeId} disabled={!editable} onChange={(v) => setF({ ...f, leaveTypeId: v ?? "" })} allowClear={false} /></div>
          <div className="space-y-1"><Label>{tf("startDate")} *</Label><Input type="date" dir="ltr" value={f.startDate} disabled={!editable} onChange={(e) => setF({ ...f, startDate: e.target.value, endDate: f.endDate < e.target.value ? e.target.value : f.endDate })} /></div>
          {permission
            ? <div className="grid grid-cols-2 gap-3"><div className="space-y-1"><Label>{tf("from")} *</Label><Input type="time" dir="ltr" value={f.startTime} disabled={!editable} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></div><div className="space-y-1"><Label>{tf("to")} *</Label><Input type="time" dir="ltr" value={f.endTime} disabled={!editable} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></div></div>
            : <div className="space-y-1"><Label>{tf("endDate")} *</Label><Input type="date" dir="ltr" value={f.endDate} disabled={!editable} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></div>}
          {!restricted && <div className="space-y-1 sm:col-span-2"><Label>{t("reason")}{type?.requiresReason ? " *" : ""}</Label><Textarea value={f.reason} disabled={!editable} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>}
          {restricted && <p className="text-xs text-muted-foreground sm:col-span-2">{t("leave.restrictedHint")}</p>}
        </CardContent></Card>
        <Card><CardHeader><CardTitle className="text-base">{t("leave.summary")}</CardTitle></CardHeader><CardContent className="text-sm space-y-2">
          {permission
            ? <div className="flex justify-between"><span className="text-muted-foreground">{t("leave.hours")}</span><b dir="ltr">{hours}</b></div>
            : <div className="flex justify-between"><span className="text-muted-foreground">{type?.countsWorkingDays || type?.kind === "REMOTE" ? t("leave.workingDays") : t("days")}</span><b dir="ltr">{days}</b></div>}
          {back && <div className="flex justify-between"><span className="text-muted-foreground">{t("leave.returnDate")}</span><span dir="ltr">{back}</span></div>}
          {type && <div className="flex justify-between"><span className="text-muted-foreground">{t("isPaid")}</span><Badge variant={type.isPaid ? "success" : "warning"}>{type.isPaid ? tc("yes") : tc("no")}</Badge></div>}
          {type?.max && <div className="flex justify-between"><span className="text-muted-foreground">{t("leaveTypes.maxDays")}</span><span dir="ltr">{type.max}</span></div>}
          {bal && <><div className="flex justify-between"><span className="text-muted-foreground">{t("balances.remaining")}</span><b dir="ltr" className={bal.remaining - days < 0 ? "text-red-600" : ""}>{bal.remaining}</b></div><div className="flex justify-between"><span className="text-muted-foreground">{t("balances.afterRequest")}</span><span dir="ltr">{Math.round((bal.remaining - days) * 100) / 100}</span></div></>}
          {editable && notice && notice.required > 0 && <div className={`rounded-md border p-2 text-xs ${notice.ok ? "text-muted-foreground" : calendar.enforceNotice ? "border-red-300 text-red-700" : "border-amber-300 text-amber-700"}`}>{t(notice.working ? "leave.noticeWorking" : "leave.noticeCalendar", { required: notice.required, given: notice.given })}{!notice.ok && <> {t(calendar.enforceNotice ? "leave.noticeBlocked" : "leave.noticeHrOverride")}</>}</div>}
          {type?.requiresProof && !restricted && <div className="rounded-md border p-2 text-xs text-muted-foreground">{proofDue ? t("leave.proofBy", { date: proofDue }) : t("leave.proofNow")}</div>}
          {doc?.approvals?.length ? <div className="pt-2 border-t"><div className="font-medium mb-1">{t("leave.decisions")}</div><ul className="space-y-0.5 text-xs">{doc.approvals.map((a, i) => <li key={i}>#{a.step} {a.user ? (ar ? a.user.nameAr : a.user.nameEn) : "Safina"}: <Badge variant={a.decision === "APPROVED" ? "success" : a.decision === "REJECTED" ? "destructive" : "secondary"}>{tk.has(`ApprovalActionType.${a.decision}`) ? tk(`ApprovalActionType.${a.decision}`) : a.decision}</Badge> <span className="text-muted-foreground" dir="ltr">{formatDateTime(a.at, locale)}</span>{a.comment ? ` — ${a.comment}` : ""}</li>)}</ul></div> : null}
        </CardContent></Card>
      </div>
      {(doc || canAttach.upload) && <div className="mt-4"><AttachmentsPanel entityType="LeaveRequest" entityId={doc?.id ?? null} items={doc ? attachments : []} canUpload={canAttach.upload} canDelete={canAttach.delete} pending={pending} /></div>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {editable && (perms.create || perms.edit) && <Button onClick={save} disabled={busy !== null || !f.employeeId || !f.leaveTypeId || !ready}>{busy === "save" ? <Loader2 className="animate-spin" /> : <Save />} {tc("save")}</Button>}
        {doc && editable && <ConfirmButton title={tc("submit")} description={t("leave.submitHint")} action={() => submitLeaveAction(doc.id)} variant="secondary"><Send /> {tc("submit")}</ConfirmButton>}
        {doc && perms.approve && ["DRAFT", "PENDING_APPROVAL"].includes(doc.status) && <ConfirmButton title={tc("approve")} action={() => decideLeaveAction({ id: doc.id, decision: "APPROVED" })} variant="default"><Check /> {tc("approve")}</ConfirmButton>}
        {doc && perms.approve && ["DRAFT", "PENDING_APPROVAL"].includes(doc.status) && <ConfirmButton title={tc("reject")} action={() => decideLeaveAction({ id: doc.id, decision: "REJECTED" })} variant="outline"><X /> {tc("reject")}</ConfirmButton>}
        {doc && !restricted && ["DRAFT", "PENDING_APPROVAL", "APPROVED"].includes(doc.status) && <ConfirmButton title={t("leave.cancelConfirm")} action={() => cancelLeaveAction(doc.id)} variant="ghost"><Ban /> {tc("cancel")}</ConfirmButton>}
        {doc && doc.status === "DRAFT" && perms.delete && <ConfirmButton title={tc("deleteConfirmTitle")} action={() => deleteLeaveAction(doc.id)} onSuccess={() => router.push(`/${locale}${perms.allEmployees ? "/hr/leave" : "/hr/self"}`)}><Trash2 /> {tc("delete")}</ConfirmButton>}
      </div>
    </>
  );
}
