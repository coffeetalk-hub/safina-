"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Check, CheckSquare, Loader2, Plus, Undo2, X } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { useActionError } from "@/lib/action-errors";
import { decideAction, revokeDelegationAction, saveDelegationAction } from "@/modules/foundation/approvals/actions";
import { formatMoney } from "@/lib/money";
import { formatDate, formatDateTime } from "@/lib/dates";

type Opt = { value: string; label: string };
type Action = { step: number; user: string; onBehalfOf: string; decision: string; comment: string | null; at: string };
type Pending = { id: string; docType: string; docNumber: string | null; amount: number; currentStep: number; totalSteps: number; stepName: string; requester: string; onBehalfOf: string; createdAt: string; link: string; actions: Action[] };
type Hist = { id: string; docType: string; docNumber: string | null; amount: number; status: string; updatedAt: string; link: string; actions: Action[] };
type Delegation = { id: string; from: string; to: string; startDate: string; endDate: string; note: string | null; active: boolean; canRevoke: boolean };
type Decision = "APPROVED" | "REJECTED" | "RETURNED";
type Tone = "success" | "destructive" | "warning" | "secondary";

const tone: Record<string, Tone> = { APPROVED: "success", REJECTED: "destructive", PENDING: "warning", CANCELLED: "secondary", RETURNED: "warning", SUBMITTED: "secondary", REMINDED: "secondary", ESCALATED: "warning" };

/** The request's history: who did what, when, and with which comment. Read-only by design. */
function Trail({ actions }: { actions: Action[] }) {
  const t = useTranslations("foundation.approvals");
  const ta = useTranslations("enums.ApprovalActionType");
  const locale = useLocale();
  if (actions.length === 0) return null;
  return (
    <ul className="space-y-0.5 text-xs text-muted-foreground">
      {actions.map((a, i) => (
        <li key={i}>
          <span dir="ltr">{formatDateTime(a.at, locale)}</span> · {a.user || t("system")}
          {a.onBehalfOf ? ` (${t("onBehalfOf", { name: a.onBehalfOf })})` : ""}: <Badge variant={tone[a.decision] ?? "secondary"}>{ta.has(a.decision) ? ta(a.decision) : a.decision}</Badge> {a.comment && `— ${a.comment}`}
        </li>
      ))}
    </ul>
  );
}

export function ApprovalsClient({ pending, history, delegations, users, me, canDelegateForOthers }: { pending: Pending[]; history: Hist[]; delegations: Delegation[]; users: Opt[]; me: string; canDelegateForOthers: boolean }) {
  const t = useTranslations("foundation.approvals");
  const tc = useTranslations("common");
  const tf = useTranslations("fields");
  const ts = useTranslations("enums.ApprovalStatus");
  const locale = useLocale();
  const toast = useToast();
  const errorText = useActionError();
  const router = useRouter();
  const [comments, setComments] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState<string | null>(null);
  const [delegation, setDelegation] = React.useState({ fromUserId: me, toUserId: "", startDate: "", endDate: "", note: "" });

  const act = async (id: string, decision: Decision) => {
    const comment = comments[id]?.trim() || undefined;
    if (decision === "RETURNED" && !comment) return toast.error(t("returnReasonRequired"));
    setBusy(id);
    const res = await decideAction({ requestId: id, decision, comment });
    setBusy(null);
    if (res.ok) {
      toast.success(tc("done"));
      router.refresh();
    } else toast.error(errorText(res));
  };

  const addDelegation = async () => {
    setBusy("delegation");
    const res = await saveDelegationAction({ ...delegation, note: delegation.note || null });
    setBusy(null);
    if (res.ok) {
      toast.success(tc("saved"));
      setDelegation({ fromUserId: me, toUserId: "", startDate: "", endDate: "", note: "" });
      router.refresh();
    } else toast.error(errorText(res));
  };

  const revoke = async (id: string) => {
    setBusy(id);
    const res = await revokeDelegationAction(id);
    setBusy(null);
    if (res.ok) router.refresh();
    else toast.error(errorText(res));
  };

  return (
    <Tabs defaultValue="pending">
      <TabsList>
        <TabsTrigger value="pending">
          {t("pending")} {pending.length > 0 && <Badge variant="destructive">{pending.length}</Badge>}
        </TabsTrigger>
        <TabsTrigger value="history">{t("history")}</TabsTrigger>
        <TabsTrigger value="delegation">{t("delegation")}</TabsTrigger>
      </TabsList>
      <TabsContent value="pending" className="space-y-3">
        {pending.length === 0 && (
          <div className="flex flex-col items-center gap-2 py-16 text-muted-foreground">
            <CheckSquare className="size-8" /> {t("empty")}
          </div>
        )}
        {pending.map((r) => (
          <Card key={r.id}>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="font-mono" dir="ltr">{r.docType}</Badge>
                {r.link !== "#" ? <Link href={r.link} className="text-primary hover:underline" dir="ltr">{r.docNumber}</Link> : <span dir="ltr">{r.docNumber}</span>}
                <span className="tabular-nums" dir="ltr">{formatMoney(r.amount, locale)}</span>
                <Badge variant="warning">{t("step", { current: r.currentStep, total: r.totalSteps })} · {r.stepName}</Badge>
                {r.onBehalfOf && <Badge variant="secondary">{t("onBehalfOf", { name: r.onBehalfOf })}</Badge>}
              </CardTitle>
              <CardDescription>
                {r.requester} · <span dir="ltr">{formatDateTime(r.createdAt, locale)}</span>
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <Trail actions={r.actions} />
              <Textarea placeholder={tc("comment")} value={comments[r.id] ?? ""} onChange={(e) => setComments({ ...comments, [r.id]: e.target.value })} className="min-h-10" />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => act(r.id, "APPROVED")} disabled={busy === r.id}>
                  {busy === r.id ? <Loader2 className="animate-spin" /> : <Check />} {tc("approve")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => act(r.id, "RETURNED")} disabled={busy === r.id}>
                  <Undo2 /> {t("return")}
                </Button>
                <Button size="sm" variant="destructive" onClick={() => act(r.id, "REJECTED")} disabled={busy === r.id}>
                  <X /> {tc("reject")}
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </TabsContent>
      <TabsContent value="history">
        <ul className="divide-y rounded-md border bg-card">
          {history.length === 0 && <li className="p-6 text-center text-sm text-muted-foreground">{tc("noData")}</li>}
          {history.map((r) => (
            <li key={r.id} className="space-y-1 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="font-mono" dir="ltr">{r.docType}</Badge>
                {r.link !== "#" ? <Link href={r.link} className="text-primary hover:underline" dir="ltr">{r.docNumber}</Link> : <span dir="ltr">{r.docNumber}</span>}
                <span className="tabular-nums" dir="ltr">{formatMoney(r.amount, locale)}</span>
                <Badge variant={tone[r.status]}>{ts(r.status)}</Badge>
                <span className="ms-auto text-xs text-muted-foreground" dir="ltr">{formatDateTime(r.updatedAt, locale)}</span>
              </div>
              <Trail actions={r.actions} />
            </li>
          ))}
        </ul>
      </TabsContent>
      <TabsContent value="delegation" className="space-y-4">
        <p className="max-w-prose text-sm text-muted-foreground">{t("delegationHint")}</p>
        <Card>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {canDelegateForOthers && (
              <div className="space-y-1">
                <Label>{t("delegateFrom")}</Label>
                <Select value={delegation.fromUserId} onValueChange={(v) => setDelegation({ ...delegation, fromUserId: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{users.map((u) => <SelectItem key={u.value} value={u.value}>{u.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1">
              <Label>{t("delegateTo")}</Label>
              <Select value={delegation.toUserId} onValueChange={(v) => setDelegation({ ...delegation, toUserId: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{users.filter((u) => u.value !== delegation.fromUserId).map((u) => <SelectItem key={u.value} value={u.value}>{u.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label>{tf("startDate")}</Label><Input type="date" dir="ltr" value={delegation.startDate} onChange={(e) => setDelegation({ ...delegation, startDate: e.target.value })} /></div>
            <div className="space-y-1"><Label>{tf("endDate")}</Label><Input type="date" dir="ltr" value={delegation.endDate} min={delegation.startDate} onChange={(e) => setDelegation({ ...delegation, endDate: e.target.value })} /></div>
            <div className="space-y-1"><Label>{tf("notes")}</Label><Input value={delegation.note} onChange={(e) => setDelegation({ ...delegation, note: e.target.value })} /></div>
            <div className="sm:col-span-2 lg:col-span-5">
              <Button size="sm" onClick={addDelegation} disabled={busy === "delegation" || !delegation.toUserId || !delegation.startDate || !delegation.endDate}>
                {busy === "delegation" ? <Loader2 className="animate-spin" /> : <Plus />} {t("addDelegation")}
              </Button>
            </div>
          </CardContent>
        </Card>
        <ul className="divide-y rounded-md border bg-card">
          {delegations.length === 0 && <li className="p-6 text-center text-sm text-muted-foreground">{t("noDelegations")}</li>}
          {delegations.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2 p-3 text-sm">
              <span>{d.from} → {d.to}</span>
              <span className="text-muted-foreground" dir="ltr">{formatDate(d.startDate, locale)} – {formatDate(d.endDate, locale)}</span>
              <Badge variant={d.active ? "success" : "secondary"}>{d.active ? t("activeNow") : t("upcoming")}</Badge>
              {d.note && <span className="text-muted-foreground">— {d.note}</span>}
              {d.canRevoke && (
                <Button size="sm" variant="ghost" className="ms-auto" onClick={() => revoke(d.id)} disabled={busy === d.id}>
                  <X /> {t("revoke")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </TabsContent>
    </Tabs>
  );
}
