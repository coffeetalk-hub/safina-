import { getLocale, getTranslations } from "next-intl/server";
import { can, requireSession } from "@/core/auth/session";
import { approvalHistory, listDelegations, myPendingApprovals } from "@/modules/foundation/approvals/service";
import { docLink } from "@/modules/foundation/approvals/hooks";
import { lookups } from "@/modules/foundation/_shared/lookups";
import { PageHeader } from "@/components/shell/page-header";
import { plain } from "@/components/data-table/types";
import { ApprovalsClient } from "./client";

type Named = { nameAr: string; nameEn: string } | null;

export default async function ApprovalsPage() {
  const session = await requireSession();
  const [locale, t, pending, history, delegations, lk] = await Promise.all([
    getLocale(),
    getTranslations("foundation.approvals"),
    myPendingApprovals(session),
    approvalHistory(session),
    listDelegations(session),
    lookups(session.companyId, await getLocale()),
  ]);
  const ar = locale === "ar";
  const name = (u: Named) => (u ? (ar ? u.nameAr : u.nameEn) : "");
  const trail = (actions: { step: number; user: Named; onBehalfOf: Named; decision: string; comment: string | null; at: Date }[]) =>
    actions.map((a) => ({ step: a.step, user: name(a.user), onBehalfOf: name(a.onBehalfOf), decision: a.decision, comment: a.comment, at: a.at }));
  return (
    <>
      <PageHeader title={t("title")} />
      <ApprovalsClient
        pending={plain(
          pending.map((r) => ({
            id: r.id,
            docType: r.docType,
            docNumber: r.docNumber,
            amount: Number(r.amount),
            currentStep: r.currentStep,
            totalSteps: r.totalSteps,
            stepName: r.stepName ? (ar ? r.stepName.nameAr : r.stepName.nameEn) : "",
            requester: name(r.requester),
            onBehalfOf: name(r.onBehalfOf),
            createdAt: r.createdAt,
            link: docLink(r.docType, r.docId),
            actions: trail(r.actions),
          })),
        )}
        history={plain(history.map((r) => ({ id: r.id, docType: r.docType, docNumber: r.docNumber, amount: Number(r.amount), status: r.status, updatedAt: r.updatedAt, link: docLink(r.docType, r.docId), actions: trail(r.actions) })))}
        delegations={plain(delegations.map((d) => ({ id: d.id, from: name(d.from), to: name(d.to), startDate: d.startDate, endDate: d.endDate, note: d.note, active: d.active, canRevoke: d.canRevoke })))}
        users={lk.users}
        me={session.userId}
        canDelegateForOthers={can(session, "foundation.approval:edit")}
      />
    </>
  );
}
