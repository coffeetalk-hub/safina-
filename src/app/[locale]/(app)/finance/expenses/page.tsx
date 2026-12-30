import { getLocale, getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { Plus } from "lucide-react";
import { requireSession, can, canAny } from "@/core/auth/session";
import { financeLookups } from "@/modules/finance/_shared/lookups";
import { enumOptions } from "@/modules/foundation/_shared/lookups";
import { listExpenses, expenseColumns } from "@/modules/finance/expenses/service";
import { PageHeader } from "@/components/shell/page-header";
import { DataTable } from "@/components/data-table/data-table";
import { plain, parseListParams } from "@/components/data-table/types";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import type { SP } from "@/modules/finance/_shared/page-helpers";

export default async function ExpensesPage({ searchParams }: { searchParams: SP }) {
  const session = await requireSession();
  if (!canAny(session, ["finance.expense:view", "finance.myExpense:view"])) forbidden();
  const [locale, sp, t, tf, te] = await Promise.all([getLocale(), searchParams, getTranslations("finance"), getTranslations("fields"), getTranslations("enums")]);
  const all = can(session, "finance.expense:view");
  const mayCreate = canAny(session, ["finance.expense:create", "finance.myExpense:create"]);
  const [data, lk] = await Promise.all([listExpenses(session, parseListParams(sp)), all ? financeLookups(session.companyId, locale) : null]);
  return (
    <>
      <PageHeader title={t("expenses.title")} description={t(all ? "expenses.hintAll" : "expenses.hintMine")} actions={<>
        {all && <Button variant="outline" asChild><Link href="/finance/expenses/types">{t("expenses.typesAndRules")}</Link></Button>}
        {mayCreate && <Button variant="outline" asChild><Link href="/finance/expenses/new?kind=ADVANCE"><Plus /> {t("expenses.newAdvance")}</Link></Button>}
        {mayCreate && <Button asChild><Link href="/finance/expenses/new"><Plus /> {t("expenses.new")}</Link></Button>}
      </>} />
      <DataTable tableKey="finance-expenses" columns={expenseColumns(tf, t)} data={plain(data)} exportResource={all ? "expenses" : undefined} rowHrefTemplate="/finance/expenses/{id}" filters={[
        { key: "status", label: tf("status"), type: "select", options: enumOptions(te, "ExpenseStatus", ["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED", "PAID", "SETTLED", "CANCELLED"]) },
        { key: "kind", label: tf("type"), type: "select", options: enumOptions(te, "ExpenseKind", ["EXPENSE", "ADVANCE"]) },
        ...(lk ? [{ key: "employeeId", label: t("expenses.employee"), type: "select" as const, options: lk.employees }] : []),
        { key: "from", label: tf("from"), type: "date" }, { key: "to", label: tf("to"), type: "date" },
      ]} />
    </>
  );
}
