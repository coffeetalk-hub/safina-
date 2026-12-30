import { z } from "zod";
import { prisma } from "@/lib/prisma";
import type { AppSession } from "@/core/auth/session";
import { makeCrud, zStr, zOptStr } from "../_shared/crud";
import type { ColumnDef, ListParams, PagedResult } from "@/components/data-table/types";

/**
 * Department register. A division is a department with a parent. Each one has a head
 * (approvals route through them) and a cost center (budgets and reports). Closing a
 * department sets it inactive; nothing is removed, so history stays readable.
 */
export const departmentSchema = z.object({
  id: z.string().nullable().optional(),
  code: zStr(30),
  nameAr: zStr(),
  nameEn: zStr(),
  parentId: zOptStr(40),
  headId: zOptStr(40),
  costCenterId: zOptStr(40),
  isActive: z.coerce.boolean().default(true),
});

const headSelect = { select: { code: true, firstNameAr: true, lastNameAr: true, firstNameEn: true, lastNameEn: true } };

const crud = makeCrud({
  model: "department",
  resource: "department",
  schema: departmentSchema,
  searchFields: ["code", "nameAr", "nameEn"],
  sortFields: ["code", "nameAr", "nameEn"],
  defaultOrder: { code: "asc" },
  include: {
    parent: { select: { code: true, nameAr: true, nameEn: true } },
    head: headSelect,
    costCenter: { select: { code: true, nameAr: true, nameEn: true } },
    _count: { select: { employees: { where: { deletedAt: null } } } },
  },
  beforeSave: async (data, session, id) => {
    const inCompany = { companyId: session.companyId };
    if (data.headId && !(await prisma.employee.count({ where: { id: data.headId, ...inCompany } }))) throw new Error("NOT_FOUND");
    if (data.costCenterId && !(await prisma.costCenter.count({ where: { id: data.costCenterId, ...inCompany } }))) throw new Error("NOT_FOUND");
    // A department cannot sit under itself or under one of its own divisions.
    let cursor = data.parentId;
    for (let depth = 0; cursor; depth++) {
      if (cursor === id || depth > 20) throw new Error("DEPARTMENT_LOOP");
      const p: { parentId: string | null } | null = await prisma.department.findFirst({ where: { id: cursor, ...inCompany }, select: { parentId: true } });
      if (!p) throw new Error("NOT_FOUND");
      cursor = p.parentId;
    }
    return data;
  },
});

type Row = Record<string, unknown> & { head?: { firstNameAr: string; lastNameAr: string; firstNameEn: string; lastNameEn: string } | null };
const withHeadName = <T extends Row>(r: T) => ({ ...r, headNameAr: r.head ? `${r.head.firstNameAr} ${r.head.lastNameAr}` : "", headNameEn: r.head ? `${r.head.firstNameEn} ${r.head.lastNameEn}` : "" });

export const departments = {
  ...crud,
  async list(session: AppSession, p: ListParams): Promise<PagedResult<Row>> {
    const res = await crud.list<Row>(session, p);
    return { ...res, rows: res.rows.map(withHeadName) };
  },
  async all(session: AppSession, p: ListParams) {
    return (await crud.all<Row>(session, p)).map(withHeadName);
  },
  async save(session: AppSession, input: z.infer<typeof departmentSchema>) {
    const saved: { id: string; nameEn: string } = await crud.save(session, input);
    // Lists and reports read the department name stored on the employee: keep it in step after a rename.
    if (input.id) await prisma.employee.updateMany({ where: { departmentId: saved.id, NOT: { department: saved.nameEn } }, data: { department: saved.nameEn } });
    return saved;
  },
  /** Only a department nobody ever used can be deleted; otherwise close it (inactive). */
  async remove(session: AppSession, id: string) {
    const [staff, divisions, history] = await Promise.all([
      prisma.employee.count({ where: { departmentId: id, companyId: session.companyId } }),
      prisma.department.count({ where: { parentId: id, companyId: session.companyId } }),
      prisma.employeeAssignment.count({ where: { departmentId: id, companyId: session.companyId } }),
    ]);
    if (staff || divisions || history) throw new Error("IN_USE");
    return crud.remove(session, id);
  },
};

export function departmentColumns(tf: (k: string) => string): ColumnDef[] {
  return [
    { key: "code", label: tf("code"), sortable: true },
    { key: "name", label: tf("name"), bilingual: "name" },
    { key: "parent", label: tf("parentDepartment"), bilingual: "parent.name" },
    { key: "head", label: tf("departmentHead"), bilingual: "headName" },
    { key: "costCenter", label: tf("costCenter"), path: "costCenter.code" },
    { key: "employees", label: tf("employeeCount"), path: "_count.employees", type: "number", align: "center" },
    { key: "isActive", label: tf("isActive"), type: "boolean", align: "center" },
  ];
}

/** Options for selects: active departments, with the parent shown for divisions. */
export async function departmentOptions(companyId: string, locale: string) {
  const rows = await prisma.department.findMany({ where: { companyId, isActive: true }, orderBy: { code: "asc" }, select: { id: true, code: true, nameAr: true, nameEn: true, costCenterId: true } });
  return rows.map((r) => ({ value: r.id, label: `${r.code} · ${locale === "ar" ? r.nameAr : r.nameEn}`, costCenterId: r.costCenterId }));
}
