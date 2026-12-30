import { hrPage, type SP } from "@/modules/hr/page-helpers";
import { leaveTypes, leaveTypeColumns, LEAVE_KINDS } from "@/modules/hr/settings";
import { saveLeaveTypeAction, removeLeaveTypeAction } from "@/modules/hr/actions";
import { PageHeader } from "@/components/shell/page-header";
import { CrudList } from "@/components/forms/crud-list";
import { plain } from "@/components/data-table/types";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";

export default async function LeaveTypesPage({ searchParams }: { searchParams: SP }) {
  const { session, params, t, tf, te, perms } = await hrPage("leave", searchParams);
  const data = await leaveTypes.list(session, params);
  return (
    <>
      <PageHeader title={t("leaveTypes.title")} description={t("leaveTypes.hint")} actions={<Button variant="ghost" asChild><Link href="/hr/leave">{t("leave.title")}</Link></Button>} />
      <CrudList tableKey="hr-leave-types" columns={leaveTypeColumns(tf, t)} data={plain(data)} exportResource="hr-leave-types" dialogSize="lg"
        titleNew={t("leaveTypes.new")} titleEdit={t("leaveTypes.edit")}
        newDefaults={{ code: "", nameAr: "", nameEn: "", kind: "LEAVE", entitlementDays: 0, isPaid: true, payPct: 100, deductsBalance: true, requiresApproval: true, maxDaysPerRequest: "", countsWorkingDays: false, noticeDays: 0, noticeWorkingDays: true, longLeaveDays: "", longLeaveNoticeDays: "", requiresProof: false, proofDueDays: "", requiresReason: false, balanceTypeCode: "", minServiceMonths: 0, oncePerService: false, isActive: true, sortOrder: 10 }}
        fields={[
          { name: "code", label: tf("code"), required: true, dir: "ltr" }, { name: "sortOrder", label: t("sortOrder"), type: "number" },
          { name: "nameAr", label: tf("nameAr"), required: true, dir: "rtl" }, { name: "nameEn", label: tf("nameEn"), required: true, dir: "ltr" },
          { name: "entitlementDays", label: t("entitlementDays"), type: "number", description: t("leaveTypes.entitlementHint") }, { name: "maxDaysPerRequest", label: t("leaveTypes.maxDays"), type: "number" },
          { name: "isPaid", label: t("isPaid"), type: "switch" }, { name: "payPct", label: t("payPct"), type: "number" },
          { name: "deductsBalance", label: t("deductsBalance"), type: "switch" }, { name: "requiresApproval", label: t("requiresApproval"), type: "switch" },
          { name: "kind", label: t("leaveTypes.kind"), type: "select", options: LEAVE_KINDS.map((k) => ({ value: k, label: te(`LeaveKind.${k}`) })), description: t("leaveTypes.kindHint") },
          { name: "countsWorkingDays", label: t("leaveTypes.countsWorkingDays"), type: "switch", description: t("leaveTypes.countsWorkingDaysHint") },
          { name: "noticeDays", label: t("leaveTypes.noticeDays"), type: "number", description: t("leaveTypes.noticeHint") }, { name: "noticeWorkingDays", label: t("leaveTypes.noticeWorkingDays"), type: "switch" },
          { name: "longLeaveDays", label: t("leaveTypes.longLeaveDays"), type: "number", description: t("leaveTypes.longLeaveHint") }, { name: "longLeaveNoticeDays", label: t("leaveTypes.longLeaveNoticeDays"), type: "number" },
          { name: "requiresProof", label: t("leaveTypes.requiresProof"), type: "switch" }, { name: "proofDueDays", label: t("leaveTypes.proofDueDays"), type: "number", description: t("leaveTypes.proofDueHint") },
          { name: "requiresReason", label: t("leaveTypes.requiresReason"), type: "switch" }, { name: "balanceTypeCode", label: t("leaveTypes.balanceTypeCode"), dir: "ltr", description: t("leaveTypes.balanceTypeHint") },
          { name: "minServiceMonths", label: t("leaveTypes.minServiceMonths"), type: "number" }, { name: "oncePerService", label: t("leaveTypes.oncePerService"), type: "switch" },
          { name: "isActive", label: tf("isActive"), type: "switch" },
        ]}
        saveAction={saveLeaveTypeAction} removeAction={removeLeaveTypeAction} can={{ create: perms.edit, edit: perms.edit, delete: perms.delete }} />
    </>
  );
}
