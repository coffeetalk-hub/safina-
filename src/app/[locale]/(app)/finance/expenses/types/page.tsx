import { financePage, type SP } from "@/modules/finance/_shared/page-helpers";
import { financeLookups } from "@/modules/finance/_shared/lookups";
import { prisma } from "@/lib/prisma";
import { expenseTypes } from "@/modules/finance/expenses/service";
import { getExpenseSettings } from "@/modules/finance/expenses/settings";
import { saveExpenseTypeAction, removeExpenseTypeAction } from "@/modules/finance/actions";
import { PageHeader } from "@/components/shell/page-header";
import { CrudList } from "@/components/forms/crud-list";
import { plain } from "@/components/data-table/types";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { ExpenseRulesForm } from "./rules-client";

export default async function ExpenseTypesPage({ searchParams }: { searchParams: SP }) {
  const { session, locale, params, t, tf, perms } = await financePage("expense", searchParams);
  const [data, lk, rules] = await Promise.all([expenseTypes.list(session, params), financeLookups(session.companyId, locale), getExpenseSettings(prisma, session.companyId)]);
  const expenseAccounts = lk.accounts.filter((a) => a.meta?.type === "EXPENSE");
  return (
    <>
      <PageHeader title={t("expenses.typesAndRules")} description={t("expenses.typesHint")} actions={<Button variant="ghost" asChild><Link href="/finance/expenses">{t("expenses.title")}</Link></Button>} />
      <ExpenseRulesForm rules={rules} canEdit={perms.approve} canPolicies={session.permissions.has("*") || session.permissions.has("foundation.approval:view")} />
      <CrudList tableKey="finance-expense-types" columns={[
        { key: "code", label: tf("code"), sortable: true }, { key: "name", label: tf("name"), bilingual: "name" },
        { key: "sortOrder", label: t("expenses.sortOrder"), type: "number", align: "end", sortable: true }, { key: "isActive", label: tf("isActive"), type: "boolean" },
      ]} data={plain(data)}
        titleNew={t("expenses.newType")} titleEdit={t("expenses.editType")}
        newDefaults={{ code: "", nameAr: "", nameEn: "", expenseAccountId: "", taxCodeId: lk.taxCodes.find((x) => x.meta?.isDefault)?.value ?? "", sortOrder: 10, isActive: true }}
        fields={[
          { name: "code", label: tf("code"), required: true, dir: "ltr" }, { name: "sortOrder", label: t("expenses.sortOrder"), type: "number" },
          { name: "nameAr", label: tf("nameAr"), required: true, dir: "rtl" }, { name: "nameEn", label: tf("nameEn"), required: true, dir: "ltr" },
          { name: "expenseAccountId", label: t("expenses.expenseAccount"), type: "select", required: true, options: expenseAccounts.length ? expenseAccounts : lk.accounts, description: t("expenses.expenseAccountHint") },
          { name: "taxCodeId", label: t("expenses.defaultTax"), type: "select", options: lk.taxCodes },
          { name: "isActive", label: tf("isActive"), type: "switch" },
        ]}
        saveAction={saveExpenseTypeAction} removeAction={removeExpenseTypeAction} can={{ create: perms.create, edit: perms.edit, delete: perms.delete }} />
    </>
  );
}
