import { listPage, type SP } from "@/modules/foundation/_shared/page-helpers";
import { lookups } from "@/modules/foundation/_shared/lookups";
import { departments, departmentColumns, departmentOptions } from "@/modules/foundation/departments/service";
import { saveDepartment, removeDepartment } from "@/modules/foundation/departments/actions";
import { PageHeader } from "@/components/shell/page-header";
import { CrudList } from "@/components/forms/crud-list";
import { plain } from "@/components/data-table/types";
import { prisma } from "@/lib/prisma";

export default async function DepartmentsPage({ searchParams }: { searchParams: SP }) {
  const { session, locale, params, t, tf, perms } = await listPage("department", searchParams);
  const [data, lk, parents, staff] = await Promise.all([
    departments.list(session, params),
    lookups(session.companyId, locale),
    departmentOptions(session.companyId, locale),
    prisma.employee.findMany({ where: { companyId: session.companyId, isActive: true }, select: { id: true, code: true, firstNameAr: true, lastNameAr: true, firstNameEn: true, lastNameEn: true }, orderBy: { code: "asc" } }),
  ]);

  return (
    <>
      <PageHeader title={t("departments.title")} description={t("departments.hint")} />
      <CrudList
        tableKey="departments"
        columns={departmentColumns(tf)}
        data={plain(data)}
        exportResource="departments"
        filters={[{ key: "isActive", label: tf("isActive"), type: "boolean" }]}
        fields={[
          { name: "code", label: tf("code"), required: true, dir: "ltr" },
          { name: "parentId", label: tf("parentDepartment"), type: "select", options: parents.map(({ value, label }) => ({ value, label })), description: t("departments.parentHint") },
          { name: "nameAr", label: tf("nameAr"), required: true, dir: "rtl" },
          { name: "nameEn", label: tf("nameEn"), required: true, dir: "ltr" },
          { name: "headId", label: tf("departmentHead"), type: "select", options: staff.map((m) => ({ value: m.id, label: `${m.code} · ${locale === "ar" ? `${m.firstNameAr} ${m.lastNameAr}` : `${m.firstNameEn} ${m.lastNameEn}`}` })) },
          { name: "costCenterId", label: tf("costCenter"), type: "select", options: lk.costCenters },
          { name: "isActive", label: tf("isActive"), type: "switch", description: t("departments.closeHint") },
        ]}
        titleNew={t("departments.new")}
        titleEdit={t("departments.edit")}
        newDefaults={{ isActive: true }}
        saveAction={saveDepartment}
        removeAction={removeDepartment}
        can={perms}
        dialogSize="md"
      />
    </>
  );
}
