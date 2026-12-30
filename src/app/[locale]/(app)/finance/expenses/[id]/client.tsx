"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, Ban, Banknote, Loader2, Receipt, Save, Send, Trash2, Undo2 } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Combobox } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useActionError } from "@/lib/action-errors";
import { ConfirmButton } from "@/components/forms/confirm-button";
import { JournalLink } from "@/components/finance/doc-toolbar";
import { PageHeader } from "@/components/shell/page-header";
import { AttachmentsPanel, type AttachmentItem } from "@/components/attachments/attachments-panel";
import { usePendingAttachments } from "@/components/attachments/pending";
import { cancelExpenseAction, deleteExpenseAction, payExpenseAction, reverseExpensePaymentAction, saveExpenseAction, settleExpenseAction, submitExpenseAction } from "@/modules/finance/actions";
import { expenseTotals, settleAdvance, type ExpenseRules } from "@/modules/finance/expenses/rules";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";

type Opt = { value: string; label: string };
type Kind = "EXPENSE" | "ADVANCE";
type Review = {
  duplicates: { id: string; number: string; reason: "INVOICE" | "SAME_DAY_AMOUNT" }[];
  split: { limit: number; sum: number; numbers: string[]; ids: string[] } | null;
  beforeApproval: boolean;
  budget: { budget: number; actual: number; committed: number; remaining: number; afterThis: number; over: boolean; fiscalYear: number } | null;
};
export type ExpenseDoc = {
  id: string; number: string; status: string; kind: Kind; mine: boolean; employeeId: string; employeeAr: string; employeeEn: string;
  expenseTypeId: string | null; expenseDate: string; supplierName: string | null; invoiceNumber: string | null; purpose: string;
  amount: number; taxCodeId: string | null; taxAmount: number; total: number; costCenterId: string | null; project: string | null;
  receiptMissing: boolean; receiptMissingReason: string | null;
  paidAt: string | null; payMethod: "PETTY_CASH" | "BANK" | null; journalEntryId: string | null;
  settleDueDate: string | null; settledAt: string | null; spentAmount: number | null; spentTaxAmount: number | null; returnedAmount: number | null; settleJournalEntryId: string | null;
  approvals: { step: number; decision: string; comment: string | null; at: string; user: { nameAr: string; nameEn: string } | null }[];
  journals: { id: string; number: string }[];
};
const TONES: Record<string, "secondary" | "warning" | "info" | "destructive" | "success"> = { DRAFT: "secondary", PENDING_APPROVAL: "warning", APPROVED: "info", REJECTED: "destructive", PAID: "success", SETTLED: "success", CANCELLED: "destructive" };
const Row = ({ label, children, strong }: { label: string; children: React.ReactNode; strong?: boolean }) => <div className="flex justify-between gap-3"><span className="text-muted-foreground">{label}</span><span dir="ltr" className={strong ? "font-semibold" : ""}>{children}</span></div>;

export function ExpenseEditor({ doc, kind, employees, defaultEmployeeId, defaultCostCenterId, types, taxCodes, costCenters, funds, bankAccounts, rules, currency, perms, attachments, review }: {
  doc: ExpenseDoc | null; kind: Kind; employees: Opt[]; defaultEmployeeId: string; defaultCostCenterId: string;
  types: (Opt & { taxCodeId: string | null })[]; taxCodes: (Opt & { rate: number })[]; costCenters: Opt[]; funds: Opt[]; bankAccounts: Opt[];
  rules: ExpenseRules; currency: string;
  perms: { finance: boolean; create: boolean; edit: boolean; forOthers: boolean; pay: boolean; reverse: boolean; attach: boolean; review: boolean; purchaseRequest: boolean };
  attachments: AttachmentItem[]; review: Review | null;
}) {
  const t = useTranslations("finance.expenses"); const tf = useTranslations("fields"); const tc = useTranslations("common"); const tk = useTranslations("enums"); const ta = useTranslations("foundation.attachments");
  const locale = useLocale(); const ar = locale === "ar"; const toast = useToast(); const router = useRouter(); const errorText = useActionError();
  const advance = kind === "ADVANCE";
  const editable = perms.edit && (!doc || doc.status === "DRAFT" || doc.status === "REJECTED");
  const today = new Date().toISOString().slice(0, 10);
  const money = (x: number) => formatMoney(x, locale, currency);
  const [f, setF] = React.useState({
    employeeId: doc?.employeeId ?? defaultEmployeeId, expenseTypeId: doc?.expenseTypeId ?? "", expenseDate: doc?.expenseDate.slice(0, 10) ?? today,
    supplierName: doc?.supplierName ?? "", invoiceNumber: doc?.invoiceNumber ?? "", purpose: doc?.purpose ?? "", amount: doc ? String(doc.amount) : "",
    taxCodeId: doc?.taxCodeId ?? "", costCenterId: doc?.costCenterId ?? defaultCostCenterId, project: doc?.project ?? "",
    receiptMissing: doc?.receiptMissing ?? false, receiptMissingReason: doc?.receiptMissingReason ?? "",
  });
  const [busy, setBusy] = React.useState<string | null>(null);
  const rate = taxCodes.find((x) => x.value === f.taxCodeId)?.rate ?? 0;
  const net = Number(f.amount) || 0;
  const totals = expenseTotals(net, advance ? 0 : rate);
  const overLimit = !advance && rules.purchaseRequestAbove > 0 && totals.total > rules.purchaseRequestAbove;
  const pending = usePendingAttachments();
  const hasReceipt = doc ? attachments.length > 0 : pending.files.length > 0;
  const ready = Boolean(f.employeeId) && net > 0 && f.purpose.trim().length >= 3 && (advance || (Boolean(f.expenseTypeId) && f.supplierName.trim().length > 0));
  const reasonOk = !f.receiptMissing || f.receiptMissingReason.trim().length >= 10;

  const onType = (v: string | null) => {
    const type = types.find((x) => x.value === v);
    setF({ ...f, expenseTypeId: v ?? "", taxCodeId: f.taxCodeId || type?.taxCodeId || "" });
  };
  const save = async () => {
    setBusy("save");
    const r = await saveExpenseAction({ id: doc?.id ?? null, kind, ...f, amount: net, expenseTypeId: f.expenseTypeId || null, taxCodeId: f.taxCodeId || null, costCenterId: f.costCenterId || null });
    setBusy(null);
    if (!r.ok) return toast.error(errorText(r));
    toast.success(tc("saved"));
    if (doc) return router.refresh();
    const id = (r.data as { id: string }).id;
    if (pending.files.length) { const res = await pending.flush("ExpenseRequest", id); if (res.failed.length) toast.error(ta("pendingFailed", { files: res.failed.join(", ") })); }
    router.replace(`/${locale}/finance/expenses/${id}`);
  };

  // Pay and settle dialogs (Finance)
  const [pay, setPay] = React.useState<null | { method: "PETTY_CASH" | "BANK"; pettyCashFundId: string; bankAccountId: string; paidDate: string }>(null);
  const [settle, setSettle] = React.useState<null | { spentAmount: string; expenseTypeId: string; taxCodeId: string; settleDate: string }>(null);
  const run = async (key: string, action: () => Promise<{ ok: boolean; error?: string }>, done: () => void) => {
    setBusy(key);
    const r = await action();
    setBusy(null);
    if (!r.ok) return toast.error(errorText(r as { ok: false; error: string }));
    toast.success(tc("saved")); done(); router.refresh();
  };
  const settleRate = taxCodes.find((x) => x.value === settle?.taxCodeId)?.rate ?? 0;
  const settled = settle && doc ? settleAdvance(doc.total, Number(settle.spentAmount) || 0, settleRate) : null;
  const journalNo = (id: string | null) => doc?.journals.find((j) => j.id === id)?.number;
  const backHref = doc && !doc.mine && !perms.finance ? "/approvals" : "/finance/expenses";

  return (
    <>
      <PageHeader title={doc ? `${t(advance ? "advanceOne" : "one")} ${doc.number}` : t(advance ? "newAdvance" : "new")} description={doc ? (ar ? doc.employeeAr : doc.employeeEn) : t(advance ? "advanceHint" : "newHint")} actions={<><Button variant="ghost" size="sm" asChild><Link href={backHref}><ArrowLeft className="rtl:rotate-180" /> {tc("back")}</Link></Button>{doc && <Badge variant={TONES[doc.status] ?? "outline"}>{tk(`ExpenseStatus.${doc.status}`)}</Badge>}</>} />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2"><CardContent className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2"><Label>{t("employee")} *</Label><Combobox options={employees} value={f.employeeId} disabled={!editable || employees.length <= 1} onChange={(v) => setF({ ...f, employeeId: v ?? "" })} allowClear={false} /></div>
          {!advance && <div className="space-y-1"><Label>{t("expenseType")} *</Label><Combobox options={types} value={f.expenseTypeId} disabled={!editable} onChange={onType} allowClear={false} /></div>}
          <div className="space-y-1"><Label>{advance ? t("neededOn") : t("expenseDate")} *</Label><Input type="date" dir="ltr" value={f.expenseDate} disabled={!editable} max={advance ? undefined : today} onChange={(e) => setF({ ...f, expenseDate: e.target.value })} /></div>
          {!advance && <div className="space-y-1"><Label>{t("supplier")} *</Label><Input value={f.supplierName} disabled={!editable} maxLength={200} onChange={(e) => setF({ ...f, supplierName: e.target.value })} /></div>}
          {!advance && <div className="space-y-1"><Label>{t("invoiceNumber")}</Label><Input dir="ltr" value={f.invoiceNumber} disabled={!editable} maxLength={60} onChange={(e) => setF({ ...f, invoiceNumber: e.target.value })} /></div>}
          <div className="space-y-1"><Label>{advance ? t("advanceAmount") : t("amountNet")} *</Label><Input type="number" min={0} step="0.01" dir="ltr" value={f.amount} disabled={!editable} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
          {!advance && <div className="space-y-1"><Label>{t("vat")}</Label><Combobox options={taxCodes} value={f.taxCodeId} disabled={!editable} onChange={(v) => setF({ ...f, taxCodeId: v ?? "" })} /></div>}
          <div className="space-y-1"><Label>{t("costCenter")}</Label><Combobox options={costCenters} value={f.costCenterId} disabled={!editable} onChange={(v) => setF({ ...f, costCenterId: v ?? "" })} /></div>
          <div className="space-y-1"><Label>{t("project")}</Label><Input value={f.project} disabled={!editable} maxLength={120} placeholder={t("projectHint")} onChange={(e) => setF({ ...f, project: e.target.value })} /></div>
          <div className="space-y-1 sm:col-span-2"><Label>{t("purpose")} *</Label><Textarea value={f.purpose} disabled={!editable} maxLength={500} onChange={(e) => setF({ ...f, purpose: e.target.value })} /></div>
          {!advance && <div className="sm:col-span-2 space-y-2 rounded-md border p-3">
            <div className="flex items-start gap-3"><Switch checked={f.receiptMissing} disabled={!editable} onCheckedChange={(v) => setF({ ...f, receiptMissing: v })} /><div><Label>{t("receiptMissing")}</Label><p className="text-xs text-muted-foreground">{t("receiptMissingHint")}</p></div></div>
            {f.receiptMissing && <div className="space-y-1"><Label>{t("receiptMissingReason")} *</Label><Textarea value={f.receiptMissingReason} disabled={!editable} maxLength={1000} onChange={(e) => setF({ ...f, receiptMissingReason: e.target.value })} />{!reasonOk && <p className="text-xs text-amber-700">{t("receiptMissingReasonHint")}</p>}</div>}
          </div>}
        </CardContent></Card>

        <div className="space-y-4">
          <Card><CardHeader><CardTitle className="text-base">{t("summary")}</CardTitle></CardHeader><CardContent className="text-sm space-y-2">
            {!advance && <Row label={t("amountNet")}>{money(net)}</Row>}
            {!advance && <Row label={t("vat")}>{money(totals.taxAmount)}</Row>}
            <Row label={tf("total")} strong>{money(totals.total)}</Row>
            {editable && overLimit && <div className="rounded-md border border-amber-300 p-2 text-xs text-amber-700">{t(perms.forOthers ? "overLimitFinance" : "overLimit", { limit: rules.purchaseRequestAbove })}{perms.purchaseRequest && <> <Link href="/purchasing/requests/new" className="underline">{t("raisePurchaseRequest")}</Link></>}</div>}
            {editable && !advance && rules.requireReceipt && !f.receiptMissing && !hasReceipt && <div className="rounded-md border p-2 text-xs text-muted-foreground">{t("attachReceipt")}</div>}
            {editable && advance && <div className="rounded-md border p-2 text-xs text-muted-foreground">{t("advanceSettleRule", { days: rules.advanceSettleDays })}</div>}
            {doc?.paidAt && <div className="pt-2 border-t space-y-1">
              <Row label={t(advance ? "paidOutOn" : "paidOn")}>{formatDate(doc.paidAt, locale)}</Row>
              {doc.payMethod && <div className="flex justify-between gap-3"><span className="text-muted-foreground">{t("payMethod")}</span><span>{tk(`ExpensePayMethod.${doc.payMethod}`)}</span></div>}
              {perms.finance && <JournalLink id={doc.journalEntryId} number={journalNo(doc.journalEntryId)} />}
            </div>}
            {advance && doc?.settleDueDate && doc.status === "PAID" && <div className={`rounded-md border p-2 text-xs ${doc.settleDueDate.slice(0, 10) < today ? "border-red-300 text-red-700" : "text-muted-foreground"}`}>{t(doc.settleDueDate.slice(0, 10) < today ? "settleOverdue" : "settleBy", { date: doc.settleDueDate.slice(0, 10) })}</div>}
            {doc?.settledAt && <div className="pt-2 border-t space-y-1">
              <Row label={t("settledOn")}>{formatDate(doc.settledAt, locale)}</Row>
              <Row label={t("spent")}>{money((doc.spentAmount ?? 0) + (doc.spentTaxAmount ?? 0))}</Row>
              {(doc.returnedAmount ?? 0) > 0 && <Row label={t("returned")}>{money(doc.returnedAmount ?? 0)}</Row>}
              {(doc.spentAmount ?? 0) + (doc.spentTaxAmount ?? 0) > doc.total && <Row label={t("owed")}>{money((doc.spentAmount ?? 0) + (doc.spentTaxAmount ?? 0) - doc.total)}</Row>}
              {perms.finance && <JournalLink id={doc.settleJournalEntryId} number={journalNo(doc.settleJournalEntryId)} />}
            </div>}
            {doc?.approvals?.length ? <div className="pt-2 border-t"><div className="font-medium mb-1">{t("decisions")}</div><ul className="space-y-0.5 text-xs">{doc.approvals.map((a, i) => <li key={i}>#{a.step} {a.user ? (ar ? a.user.nameAr : a.user.nameEn) : "Safina"}: <Badge variant={a.decision === "APPROVED" ? "success" : a.decision === "REJECTED" ? "destructive" : "secondary"}>{tk.has(`ApprovalActionType.${a.decision}`) ? tk(`ApprovalActionType.${a.decision}`) : a.decision}</Badge> <span className="text-muted-foreground" dir="ltr">{formatDateTime(a.at, locale)}</span>{a.comment ? ` — ${a.comment}` : ""}</li>)}</ul></div> : null}
          </CardContent></Card>

          {perms.review && review && doc && <Card><CardHeader><CardTitle className="text-base">{t("checks.title")}</CardTitle></CardHeader><CardContent className="text-sm space-y-2">
            {doc.receiptMissing && <Warn>{t("checks.noReceipt")}</Warn>}
            {review.duplicates.map((d) => <Warn key={d.id}>{t(d.reason === "INVOICE" ? "checks.duplicateInvoice" : "checks.duplicateSameDay")} <Link href={`/finance/expenses/${d.id}`} className="underline" dir="ltr">{d.number}</Link></Warn>)}
            {review.split && <Warn>{t("checks.split", { sum: money(review.split.sum), limit: review.split.limit, days: rules.splitWindowDays })} {review.split.numbers.map((n, i) => <Link key={n} href={`/finance/expenses/${review.split!.ids[i]}`} className="underline me-1" dir="ltr">{n}</Link>)}</Warn>}
            {review.beforeApproval && <Warn>{t("checks.beforeApproval", { limit: rules.preApprovalAbove })}</Warn>}
            {!doc.receiptMissing && !review.duplicates.length && !review.split && !review.beforeApproval && <p className="text-xs text-muted-foreground">{t("checks.none")}</p>}
            {!advance && <div className="pt-2 border-t space-y-1">
              <div className="font-medium">{t("budget.title")}</div>
              {review.budget ? <>
                <Row label={t("budget.budget", { year: review.budget.fiscalYear })}>{money(review.budget.budget)}</Row>
                <Row label={t("budget.spent")}>{money(review.budget.actual)}</Row>
                <Row label={t("budget.committed")}>{money(review.budget.committed)}</Row>
                <Row label={t("budget.remaining")} strong>{money(review.budget.remaining)}</Row>
                {review.budget.afterThis !== review.budget.remaining && <div className="flex justify-between gap-3"><span className="text-muted-foreground">{t("budget.afterThis")}</span><span dir="ltr" className={review.budget.over ? "font-semibold text-red-600" : ""}>{money(review.budget.afterThis)}</span></div>}
              </> : <p className="text-xs text-muted-foreground">{t(doc.costCenterId ? "budget.none" : "budget.noCostCenter")}</p>}
            </div>}
          </CardContent></Card>}
        </div>
      </div>

      {(doc || perms.attach) && <div className="mt-4"><AttachmentsPanel entityType="ExpenseRequest" entityId={doc?.id ?? null} items={doc ? attachments : []} canUpload={perms.attach} canDelete={perms.attach} pending={pending} /></div>}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {editable && <Button onClick={save} disabled={busy !== null || !ready || !reasonOk}>{busy === "save" ? <Loader2 className="animate-spin" /> : <Save />} {tc("save")}</Button>}
        {doc && editable && <ConfirmButton title={tc("submit")} description={t(advance ? "submitAdvanceHint" : "submitHint")} action={() => submitExpenseAction(doc.id)} variant="secondary"><Send /> {tc("submit")}</ConfirmButton>}
        {doc && perms.pay && doc.status === "APPROVED" && <Button onClick={() => setPay({ method: funds.length ? "PETTY_CASH" : "BANK", pettyCashFundId: funds[0]?.value ?? "", bankAccountId: bankAccounts[0]?.value ?? "", paidDate: today })}><Banknote /> {t(advance ? "payOut" : "pay")}</Button>}
        {doc && perms.pay && advance && doc.status === "PAID" && <Button onClick={() => setSettle({ spentAmount: String(doc.total), expenseTypeId: types[0]?.value ?? "", taxCodeId: "", settleDate: today })}><Receipt /> {t("settle")}</Button>}
        {doc && perms.reverse && doc.status === "PAID" && <ConfirmButton title={t("reversePayment")} description={t("reversePaymentHint")} action={() => reverseExpensePaymentAction(doc.id)} variant="outline"><Undo2 /> {t("reversePayment")}</ConfirmButton>}
        {doc && perms.edit && ["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED"].includes(doc.status) && <ConfirmButton title={t("cancelConfirm")} action={() => cancelExpenseAction(doc.id)} variant="ghost"><Ban /> {tc("cancel")}</ConfirmButton>}
        {doc && perms.edit && doc.status === "DRAFT" && <ConfirmButton title={tc("deleteConfirmTitle")} action={() => deleteExpenseAction(doc.id)} onSuccess={() => router.push(`/${locale}/finance/expenses`)}><Trash2 /> {tc("delete")}</ConfirmButton>}
      </div>

      <Dialog open={pay !== null} onOpenChange={(o) => !o && setPay(null)}>
        {pay && doc && <DialogContent>
          <DialogHeader><DialogTitle>{t(advance ? "payOut" : "pay")} {doc.number}</DialogTitle><DialogDescription>{t("payHint", { amount: money(doc.total), name: ar ? doc.employeeAr : doc.employeeEn })}</DialogDescription></DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1"><Label>{t("payMethod")}</Label><Combobox options={[{ value: "PETTY_CASH", label: tk("ExpensePayMethod.PETTY_CASH") }, { value: "BANK", label: tk("ExpensePayMethod.BANK") }]} value={pay.method} onChange={(v) => setPay({ ...pay, method: v === "BANK" ? "BANK" : "PETTY_CASH" })} allowClear={false} /></div>
            {pay.method === "PETTY_CASH"
              ? <div className="space-y-1"><Label>{t("fund")} *</Label><Combobox options={funds} value={pay.pettyCashFundId} onChange={(v) => setPay({ ...pay, pettyCashFundId: v ?? "" })} allowClear={false} />{!funds.length && <p className="text-xs text-amber-700">{t("noFunds")}</p>}</div>
              : <div className="space-y-1"><Label>{t("bankAccount")} *</Label><Combobox options={bankAccounts} value={pay.bankAccountId} onChange={(v) => setPay({ ...pay, bankAccountId: v ?? "" })} allowClear={false} /></div>}
            <div className="space-y-1"><Label>{t("paidOn")}</Label><Input type="date" dir="ltr" value={pay.paidDate} max={today} onChange={(e) => setPay({ ...pay, paidDate: e.target.value })} /></div>
          </div>
          <DialogFooter><Button variant="ghost" onClick={() => setPay(null)}>{tc("cancel")}</Button><Button disabled={busy !== null || !(pay.method === "PETTY_CASH" ? pay.pettyCashFundId : pay.bankAccountId)} onClick={() => run("pay", () => payExpenseAction({ id: doc.id, ...pay }), () => setPay(null))}>{busy === "pay" && <Loader2 className="animate-spin" />} {t(advance ? "payOut" : "pay")}</Button></DialogFooter>
        </DialogContent>}
      </Dialog>

      <Dialog open={settle !== null} onOpenChange={(o) => !o && setSettle(null)}>
        {settle && doc && settled && <DialogContent>
          <DialogHeader><DialogTitle>{t("settle")} {doc.number}</DialogTitle><DialogDescription>{t("settleHint")}</DialogDescription></DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label>{t("spentNet")} *</Label><Input type="number" min={0} step="0.01" dir="ltr" value={settle.spentAmount} onChange={(e) => setSettle({ ...settle, spentAmount: e.target.value })} /></div>
            <div className="space-y-1"><Label>{t("vat")}</Label><Combobox options={taxCodes} value={settle.taxCodeId} onChange={(v) => setSettle({ ...settle, taxCodeId: v ?? "" })} /></div>
            <div className="space-y-1"><Label>{t("expenseType")} *</Label><Combobox options={types} value={settle.expenseTypeId} onChange={(v) => setSettle({ ...settle, expenseTypeId: v ?? "" })} allowClear={false} /></div>
            <div className="space-y-1"><Label>{t("settledOn")}</Label><Input type="date" dir="ltr" value={settle.settleDate} max={today} onChange={(e) => setSettle({ ...settle, settleDate: e.target.value })} /></div>
            <div className="sm:col-span-2 rounded-md border p-3 text-sm space-y-1">
              <Row label={t("advanceAmount")}>{money(doc.total)}</Row>
              <Row label={t("spent")}>{money(settled.spentTotal)}</Row>
              {settled.owed > 0 ? <Row label={t("owed")} strong>{money(settled.owed)}</Row> : <Row label={t("returned")} strong>{money(settled.returned)}</Row>}
              {rules.requireReceipt && !attachments.length && Number(settle.spentAmount) > 0 && <p className="text-xs text-amber-700">{t("settleNeedsReceipt")}</p>}
            </div>
          </div>
          <DialogFooter><Button variant="ghost" onClick={() => setSettle(null)}>{tc("cancel")}</Button><Button disabled={busy !== null || (Number(settle.spentAmount) > 0 && !settle.expenseTypeId)} onClick={() => run("settle", () => settleExpenseAction({ id: doc.id, spentAmount: Number(settle.spentAmount) || 0, expenseTypeId: settle.expenseTypeId || null, taxCodeId: settle.taxCodeId || null, settleDate: settle.settleDate }), () => setSettle(null))}>{busy === "settle" && <Loader2 className="animate-spin" />} {t("settle")}</Button></DialogFooter>
        </DialogContent>}
      </Dialog>
    </>
  );
}

function Warn({ children }: { children: React.ReactNode }) {
  return <div className="flex items-start gap-2 rounded-md border border-amber-300 p-2 text-xs text-amber-800 dark:text-amber-300"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" /><div>{children}</div></div>;
}
