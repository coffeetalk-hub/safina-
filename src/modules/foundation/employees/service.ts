import { z } from "zod";
import { makeCrud, zStr, zOptStr, zDate } from "../_shared/crud";
import { allocateNumber } from "@/core/numbering";
import { riyadhToday } from "@/core/approvals/working-time";
import { prisma } from "@/lib/prisma";
import type { AppSession } from "@/core/auth/session";
import type { ColumnDef } from "@/components/data-table/types";

export const employeeSchema = z.object({
  id: z.string().nullable().optional(),
  code: z.string().trim().max(30).nullable().optional(),
  firstNameAr: zStr(80),
  lastNameAr: zStr(80),
  firstNameEn: zStr(80),
  lastNameEn: zStr(80),
  gender: z.enum(["MALE", "FEMALE"]).default("MALE"),
  nationality: z.string().trim().max(2).default("SA"),
  isSaudi: z.coerce.boolean().default(true),
  nationalId: zOptStr(20),
  dateOfBirth: zDate,
  email: z.string().trim().email().nullable().optional().or(z.literal("")).transform((v) => (v ? v : null)),
  phone: zOptStr(30),
  addressAr: zOptStr(),
  addressEn: zOptStr(),
  jobTitleAr: zOptStr(120),
  jobTitleEn: zOptStr(120),
  department: zOptStr(80),
  departmentId: zOptStr(40),
  managerId: zOptStr(40),
  branchId: zOptStr(40),
  costCenterId: zOptStr(40),
  hireDate: zDate,
  terminationDate: zDate,
  status: z.enum(["ACTIVE", "ON_LEAVE", "SUSPENDED", "TERMINATED"]).default("ACTIVE"),
  bankName: zOptStr(120),
  iban: zOptStr(34),
  gosiNumber: zOptStr(30),
  isSalesperson: z.coerce.boolean().default(false),
  isActive: z.coerce.boolean().default(true),
});

const crud = makeCrud({
  model: "employee",
  resource: "employee",
  schema: employeeSchema,
  searchFields: ["code", "firstNameAr", "lastNameAr", "firstNameEn", "lastNameEn", "nationalId", "email", "department"],
  sortFields: ["code", "firstNameEn", "lastNameEn", "hireDate", "department", "status"],
  defaultOrder: { code: "asc" },
  include: { branch: { select: { code: true, nameAr: true, nameEn: true } }, costCenter: { select: { code: true } }, manager: { select: { firstNameAr: true, lastNameAr: true, firstNameEn: true, lastNameEn: true } } },
  beforeSave: async (data, session, id) => {
    if (!id && !data.code) data.code = await allocateNumber(session.companyId, "EMPLOYEE");
    data.isSaudi = data.nationality === "SA";
    if (data.departmentId) {
      const dept = await prisma.department.findFirst({ where: { id: data.departmentId, companyId: session.companyId }, select: { nameEn: true, costCenterId: true } });
      if (!dept) throw new Error("NOT_FOUND");
      // The name is stored as well, for lists and reports; the cost center follows the department unless one was chosen.
      data.department = dept.nameEn;
      data.costCenterId = data.costCenterId ?? dept.costCenterId;
    }
    return data;
  },
});

type Placement = { id: string; companyId: string; departmentId: string | null; costCenterId: string | null; hireDate: Date | null };

/**
 * Keeps the dated history of an employee's department and cost center. When either changes, the
 * open row is closed the day before and a new one starts today, so old and new both stay on record.
 * A second change on the same day corrects that day's row.
 */
export async function recordAssignment(emp: Placement, userId: string | null, isNew = false) {
  const today = riyadhToday();
  const open = await prisma.employeeAssignment.findFirst({ where: { employeeId: emp.id, endDate: null }, orderBy: { startDate: "desc" } });
  if (open ? open.departmentId === emp.departmentId && open.costCenterId === emp.costCenterId : !emp.departmentId && !emp.costCenterId) return;
  const placement = { departmentId: emp.departmentId, costCenterId: emp.costCenterId };
  if (open && open.startDate >= today) {
    await prisma.employeeAssignment.update({ where: { id: open.id }, data: placement });
    return;
  }
  if (open) await prisma.employeeAssignment.update({ where: { id: open.id }, data: { endDate: new Date(today.getTime() - 86_400_000) } });
  await prisma.employeeAssignment.create({ data: { companyId: emp.companyId, employeeId: emp.id, ...placement, startDate: !open && isNew && emp.hireDate ? emp.hireDate : today, createdById: userId } });
}

export const employees = {
  ...crud,
  async save(session: AppSession, input: z.infer<typeof employeeSchema>) {
    const saved: Placement = await crud.save(session, input);
    await recordAssignment(saved, session.userId, !input.id);
    return saved;
  },
};

/** Department and cost center history of one employee, newest first. */
export async function assignmentHistory(companyId: string, employeeId: string) {
  const rows = await prisma.employeeAssignment.findMany({ where: { companyId, employeeId }, orderBy: { startDate: "desc" } });
  const [depts, ccs] = await Promise.all([
    prisma.department.findMany({ where: { id: { in: rows.flatMap((r) => (r.departmentId ? [r.departmentId] : [])) } }, select: { id: true, code: true, nameAr: true, nameEn: true } }),
    prisma.costCenter.findMany({ where: { id: { in: rows.flatMap((r) => (r.costCenterId ? [r.costCenterId] : [])) } }, select: { id: true, code: true, nameAr: true, nameEn: true } }),
  ]);
  return rows.map((r) => ({ id: r.id, startDate: r.startDate, endDate: r.endDate, department: depts.find((d) => d.id === r.departmentId) ?? null, costCenter: ccs.find((c) => c.id === r.costCenterId) ?? null }));
}

export function employeeColumns(tf: (k: string) => string, locale: string): ColumnDef[] {
  const ar = locale === "ar";
  return [
    { key: "code", label: tf("code"), sortable: true },
    { key: "firstName", label: tf(ar ? "firstNameAr" : "firstNameEn"), bilingual: "firstName", sortable: !ar },
    { key: "lastName", label: tf(ar ? "lastNameAr" : "lastNameEn"), bilingual: "lastName", sortable: !ar },
    { key: "jobTitle", label: tf(ar ? "jobTitleAr" : "jobTitleEn"), bilingual: "jobTitle" },
    { key: "department", label: tf("department"), sortable: true },
    { key: "branch", label: tf("branch"), bilingual: "branch.name" },
    { key: "nationality", label: tf("nationality"), align: "center" },
    { key: "nationalId", label: tf("nationalId"), hidden: true },
    { key: "hireDate", label: tf("hireDate"), type: "date", sortable: true },
    { key: "status", label: tf("employeeStatus"), type: "enum", enumName: "EmployeeStatus", tones: { ACTIVE: "success", ON_LEAVE: "info", SUSPENDED: "warning", TERMINATED: "destructive" } },
    { key: "phone", label: tf("phone"), hidden: true },
    { key: "email", label: tf("email"), hidden: true },
    { key: "iban", label: tf("iban"), hidden: true },
    { key: "gosiNumber", label: tf("gosiNumber"), hidden: true },
  ];
}
