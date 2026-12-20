"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable } from "@/components/data-table/data-table";
import type { ColumnDef, PagedResult } from "@/components/data-table/types";
import { EntityDialog } from "@/components/forms/entity-dialog";
import { ConfirmButton } from "@/components/forms/confirm-button";
import { DialogAttachments } from "@/components/attachments/attachments-panel";
import { usePendingAttachments } from "@/components/attachments/pending";
import { removeProposalAction, saveProposalAction } from "@/modules/technical/actions";
import { formatDate } from "@/lib/dates";

type Opt = { value: string; label: string };
type Row = Record<string, unknown>;
type Named = { nameAr: string; nameEn: string } | null | undefined;
type Titled = { titleAr: string; titleEn: string } | null | undefined;

const ENTITY = "TechnicalProposal";
const TONES: Record<string, "secondary" | "info" | "warning" | "success" | "destructive"> = { DRAFT: "secondary", READY: "info", SENT: "warning", ACCEPTED: "success", REJECTED: "destructive" };

export type ProposalsClientProps = {
  data: PagedResult<Row>;
  columns: ColumnDef[];
  statuses: Opt[];
  customers: Opt[];
  opportunities: Opt[];
  can: { create: boolean; edit: boolean; delete: boolean };
  canAttach: { upload: boolean; delete: boolean };
  /** Opens the "new proposal" form already linked to an opportunity. */
  prefill: { opportunityId: string; customerId: string } | null;
};

/** The proposals list. Authors get the form; everyone else (sales) gets a read-only view with the files. */
export function ProposalsClient({ data, columns, statuses, customers, opportunities, can, canAttach, prefill }: ProposalsClientProps) {
  const t = useTranslations("technical");
  const tf = useTranslations("fields");
  const tc = useTranslations("common");
  const te = useTranslations("enums");
  const locale = useLocale();
  const pending = usePendingAttachments();
  const [seed, setSeed] = React.useState(prefill);
  const [open, setOpen] = React.useState(Boolean(prefill));
  const [editing, setEditing] = React.useState<Row | null>(null);
  const [viewing, setViewing] = React.useState<Row | null>(null);

  const defaults = React.useMemo(() => {
    if (!editing) return { title: "", status: "DRAFT", proposalDate: new Date().toISOString().slice(0, 10), customerId: seed?.customerId ?? "", opportunityId: seed?.opportunityId ?? "", notes: "" };
    return {
      id: String(editing.id),
      title: String(editing.title ?? ""),
      customerId: String(editing.customerId ?? ""),
      opportunityId: String(editing.opportunityId ?? ""),
      status: String(editing.status ?? "DRAFT"),
      proposalDate: String(editing.proposalDate ?? "").slice(0, 10),
      notes: String(editing.notes ?? ""),
    };
  }, [editing, seed]);

  // A linked opportunity that has since closed is not in the list of open ones: keep it selectable.
  const opportunityOptions = React.useMemo(() => {
    const current = editing?.opportunity as (Titled & { id?: string }) | undefined;
    if (!current?.id || opportunities.some((o) => o.value === current.id)) return opportunities;
    return [{ value: current.id, label: locale === "ar" ? current.titleAr : current.titleEn }, ...opportunities];
  }, [editing, opportunities, locale]);

  const changeOpen = (o: boolean) => {
    setOpen(o);
    if (!o) setSeed(null);
  };
  const name = (r: Named) => (r ? (locale === "ar" ? r.nameAr : r.nameEn) : "—");
  const title = (r: Titled) => (r ? (locale === "ar" ? r.titleAr : r.titleEn) : "—");

  return (
    <>
      <DataTable
        tableKey="technical-proposals"
        columns={columns}
        data={data}
        filters={[{ key: "status", label: tf("status"), type: "select", options: statuses }, { key: "customerId", label: t("customer"), type: "select", options: customers }]}
        onRowClick={(r) => {
          if (can.edit) {
            setEditing(r);
            setOpen(true);
          } else setViewing(r);
        }}
        toolbar={can.create && <Button size="sm" onClick={() => { setEditing(null); setOpen(true); }}><Plus /> {t("proposals.new")}</Button>}
      />

      <EntityDialog
        open={open}
        onOpenChange={changeOpen}
        title={editing ? `${t("proposals.edit")} · ${String(editing.number)}` : t("proposals.new")}
        description={editing ? undefined : t("proposals.newHint")}
        size="lg"
        defaultValues={defaults}
        action={saveProposalAction}
        attach={{ entityType: ENTITY, entityId: editing ? String(editing.id) : null, canUpload: canAttach.upload, canDelete: canAttach.delete }}
        fields={[
          { name: "title", label: tf("title"), required: true, colSpan: 2 },
          { name: "opportunityId", label: t("opportunity"), type: "select", options: opportunityOptions },
          { name: "customerId", label: t("customer"), type: "select", options: customers, description: t("customerHint") },
          { name: "status", label: tf("status"), type: "select", options: statuses, required: true },
          { name: "proposalDate", label: tf("date"), type: "date", required: true },
          { name: "notes", label: tc("notes"), type: "textarea", colSpan: 2 },
        ]}
      >
        {editing && can.delete && (
          <div className="flex">
            <ConfirmButton title={tc("deleteConfirmTitle")} action={() => removeProposalAction(String(editing.id))} variant="ghost" size="sm" onSuccess={() => changeOpen(false)}>
              <Trash2 className="text-destructive" /> <span className="text-destructive">{tc("delete")}</span>
            </ConfirmButton>
          </div>
        )}
      </EntityDialog>

      <Dialog open={Boolean(viewing)} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent size="lg">
          {viewing && (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  <span dir="ltr">{String(viewing.number)}</span>
                  <Badge variant={TONES[String(viewing.status)] ?? "outline"}>{te(`ProposalStatus.${String(viewing.status)}`)}</Badge>
                </DialogTitle>
                <DialogDescription>{String(viewing.title)}</DialogDescription>
              </DialogHeader>
              <div className="grid grid-cols-2 gap-y-1 text-sm">
                <span className="text-muted-foreground">{t("customer")}</span><span>{name(viewing.customer as Named)}</span>
                <span className="text-muted-foreground">{t("opportunity")}</span><span>{title(viewing.opportunity as Titled)}</span>
                <span className="text-muted-foreground">{tf("date")}</span><span dir="ltr" className="text-start">{formatDate(String(viewing.proposalDate), locale)}</span>
                <span className="text-muted-foreground">{t("preparedBy")}</span><span>{String((locale === "ar" ? viewing.preparedByAr : viewing.preparedByEn) || "—")}</span>
                {viewing.notes ? <div className="col-span-2 mt-2 whitespace-pre-wrap text-muted-foreground">{String(viewing.notes)}</div> : null}
              </div>
              <DialogAttachments key={String(viewing.id)} entityType={ENTITY} entityId={String(viewing.id)} canUpload={false} canDelete={false} pending={pending} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
