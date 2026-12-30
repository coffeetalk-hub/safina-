"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { useActionError } from "@/lib/action-errors";
import { saveExpenseSettingsAction } from "@/modules/finance/actions";

type Rules = { requireReceipt: boolean; purchaseRequestAbove: number; preApprovalAbove: number; splitWindowDays: number; advanceSettleDays: number };
const NUMBERS = ["preApprovalAbove", "purchaseRequestAbove", "splitWindowDays", "advanceSettleDays"] as const;

/** Company limits for expenses. Who approves which amount is set under Approval policies. */
export function ExpenseRulesForm({ rules, canEdit, canPolicies }: { rules: Rules; canEdit: boolean; canPolicies: boolean }) {
  const t = useTranslations("finance.expenses.rules"); const tc = useTranslations("common");
  const toast = useToast(); const router = useRouter(); const errorText = useActionError();
  const [f, setF] = React.useState({ requireReceipt: rules.requireReceipt, preApprovalAbove: String(rules.preApprovalAbove), purchaseRequestAbove: String(rules.purchaseRequestAbove), splitWindowDays: String(rules.splitWindowDays), advanceSettleDays: String(rules.advanceSettleDays) });
  const [busy, setBusy] = React.useState(false);
  const save = async () => {
    setBusy(true);
    const res = await saveExpenseSettingsAction({ requireReceipt: f.requireReceipt, ...Object.fromEntries(NUMBERS.map((k) => [k, Number(f[k] || 0)])) });
    setBusy(false);
    if (res.ok) { toast.success(tc("saved")); router.refresh(); } else toast.error(errorText(res));
  };
  return (
    <Card className="mb-4">
      <CardHeader><CardTitle className="text-base">{t("title")}</CardTitle><CardDescription>{t("hint")}{canPolicies && <> <Link href="/foundation/approval-policies" className="text-primary hover:underline">{t("policiesLink")}</Link></>}</CardDescription></CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <div className="flex items-start gap-3 sm:col-span-2">
          <Switch checked={f.requireReceipt} disabled={!canEdit} onCheckedChange={(v) => setF({ ...f, requireReceipt: v })} />
          <div><Label>{t("requireReceipt")}</Label><p className="text-xs text-muted-foreground">{t("requireReceiptHint")}</p></div>
        </div>
        {NUMBERS.map((k) => (
          <div key={k} className="space-y-1"><Label>{t(k)}</Label><Input type="number" min={0} dir="ltr" disabled={!canEdit} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /><p className="text-xs text-muted-foreground">{t(`${k}Hint`)}</p></div>
        ))}
        {canEdit && <div className="sm:col-span-2"><Button size="sm" onClick={save} disabled={busy}>{busy && <Loader2 className="animate-spin" />} {tc("save")}</Button></div>}
      </CardContent>
    </Card>
  );
}
