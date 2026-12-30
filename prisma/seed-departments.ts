/**
 * Departments, divisions and cost centers from "Safina ERP workflow requirements" (section 1).
 *
 * The cost center codes and two of the heads are still marked "to confirm" in that document,
 * so this script only prints what it would do. Pass --apply to write.
 *
 * - Safe to re-run: existing departments and cost centers (matched by code) are left as they are.
 *   Only missing ones are created, so later corrections made in Safina are never overwritten.
 * - A head is linked when exactly one employee of the company has that English name; otherwise
 *   the department is created without a head and listed at the end for HR to complete.
 * - The migration turned each department name typed on an employee into a department coded
 *   D001, D002… When one of those has the same name as a department below (ignoring case,
 *   punctuation and the word "Department", plus the known misspellings in `aliases`), it is
 *   merged into it: its employees and their history move over and the D-coded one is removed.
 *   D-coded departments with no clear match are left alone and listed at the end, because
 *   which division each of their employees belongs to is HR's decision.
 * - The company is TEAM_COMPANY_CODE when set, otherwise the only company that has employees.
 *
 * Run: npm run db:seed:departments              (dry run, writes nothing)
 *      npm run db:seed:departments -- --apply   (writes to DATABASE_URL)
 */
import { PrismaClient } from "@prisma/client";
import { transactionOptionsFromEnv } from "../src/lib/prisma";

type Row = { code: string; parent?: string; ar: string; en: string; costCenter: string; head?: [string, string]; aliases?: string[] };

const DEPARTMENTS: Row[] = [
  { code: "OPX", ar: "التميز التشغيلي", en: "Operations Excellence", costCenter: "1000", head: ["Samar", "Aljindan"] },
  { code: "OPX-FIN", parent: "OPX", ar: "المالية", en: "Finance", costCenter: "1100", head: ["Mohammed", "Alhaddad"] },
  { code: "OPX-SC", parent: "OPX", ar: "سلاسل الإمداد", en: "Supply Chain", costCenter: "1200", head: ["Najd", "Althumairy"] },
  { code: "OPX-CC", parent: "OPX", ar: "الاتصال المؤسسي", en: "Corporate Communication", costCenter: "1300", head: ["Mohammed", "Alnemer"] },
  { code: "OPX-MKT", parent: "OPX", ar: "التسويق", en: "Marketing", costCenter: "1400", head: ["Omar", "Alhaitali"] },
  { code: "OPX-IT", parent: "OPX", ar: "تقنية المعلومات", en: "IT", costCenter: "1500", head: ["Ali", "Nasser"] },
  // Head still to confirm.
  { code: "TECH", ar: "التقنية", en: "Technology", costCenter: "2000" },
  // Mohamed Mohsen is proposed as head but not confirmed, so none is set.
  { code: "SALES", ar: "المبيعات", en: "Sales", costCenter: "3000" },
  { code: "SALES-TND", parent: "SALES", ar: "المناقصات", en: "Tendering", costCenter: "3100" },
  { code: "SALES-PRT", parent: "SALES", ar: "الشركاء", en: "Partners", costCenter: "3200", head: ["Shahad", "Almulla"] },
  { code: "SALES-BD", parent: "SALES", ar: "تطوير الأعمال", en: "Business Development", costCenter: "3300", aliases: ["Bussiness Development"] },
];

const prisma = new PrismaClient(transactionOptionsFromEnv());

/** Departments the migration created from free text are coded D001, D002… */
const LEGACY_CODE = /^D\d{3,}$/;

/** "Technology Department" and "technology" compare equal; so do "Sales & BD" and "Sales and BD". */
function normalizeName(name: string) {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(department|dept)\b/g, " ")
    .replace(/(^|\s)(قسم|إدارة|ادارة)(?=\s)/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function matchesRow(row: Row, dept: { nameAr: string; nameEn: string }) {
  const wanted = new Set([row.en, row.ar, ...(row.aliases ?? [])].map(normalizeName));
  return wanted.has(normalizeName(dept.nameEn)) || wanted.has(normalizeName(dept.nameAr));
}

async function findCompany() {
  const code = process.env.TEAM_COMPANY_CODE;
  if (code) {
    const company = await prisma.company.findFirst({ where: { code, deletedAt: null } });
    if (!company) throw new Error(`Company "${code}" not found. Check TEAM_COMPANY_CODE.`);
    return company;
  }
  const withStaff = await prisma.company.findMany({ where: { deletedAt: null, employees: { some: { deletedAt: null } } } });
  if (withStaff.length === 1) return withStaff[0];
  const all = await prisma.company.findMany({ where: { deletedAt: null }, select: { code: true } });
  throw new Error(`${withStaff.length} companies have employees. Set TEAM_COMPANY_CODE to one of: ${all.map((c) => c.code).join(", ")}`);
}

function databaseLabel() {
  try {
    const u = new URL(process.env.DATABASE_URL ?? "");
    return `${u.hostname}:${u.port || "5432"}${u.pathname}`;
  } catch {
    return "(DATABASE_URL not set)";
  }
}

async function main() {
  const apply = process.argv.includes("--apply");
  console.log(`[departments] Database: ${databaseLabel()}${apply ? "" : "  (dry run: pass --apply to write)"}`);
  const company = await findCompany();
  const companyId = company.id;
  console.log(`[departments] Company: ${company.code} (${company.nameEn})`);

  const legacy = (await prisma.department.findMany({ where: { companyId, deletedAt: null }, include: { _count: { select: { employees: true } } } })).filter((d) => LEGACY_CODE.test(d.code));
  const merged = new Set<string>();

  const report: { code: string; department: string; costCenter: string; head: string; merged: string }[] = [];
  const ids = new Map<string, string>();
  for (const row of DEPARTMENTS) {
    const ccCode = row.costCenter;
    const parentCc = row.parent ? DEPARTMENTS.find((d) => d.code === row.parent)!.costCenter : null;
    let cc = await prisma.costCenter.findFirst({ where: { companyId, code: ccCode, deletedAt: null } });
    const ccStatus = cc ? "exists" : "create";
    if (!cc && apply) {
      const parent = parentCc ? await prisma.costCenter.findFirst({ where: { companyId, code: parentCc, deletedAt: null } }) : null;
      cc = await prisma.costCenter.create({ data: { companyId, code: ccCode, nameAr: row.ar, nameEn: row.en, parentId: parent?.id ?? null } });
    }

    let headId: string | null = null;
    let headStatus = "none set";
    if (row.head) {
      const matches = await prisma.employee.findMany({ where: { companyId, deletedAt: null, firstNameEn: { equals: row.head[0], mode: "insensitive" }, lastNameEn: { equals: row.head[1], mode: "insensitive" } }, select: { id: true } });
      headId = matches.length === 1 ? matches[0].id : null;
      headStatus = `${row.head.join(" ")}${matches.length === 1 ? "" : matches.length === 0 ? " (no employee record: set later)" : " (several matches: set later)"}`;
    }

    const existing = await prisma.department.findFirst({ where: { companyId, code: row.code, deletedAt: null } });
    if (existing) ids.set(row.code, existing.id);
    else if (apply) {
      const created = await prisma.department.create({ data: { companyId, code: row.code, nameAr: row.ar, nameEn: row.en, parentId: row.parent ? (ids.get(row.parent) ?? null) : null, headId, costCenterId: cc?.id ?? null } });
      ids.set(row.code, created.id);
    }
    // Fold same-named departments created by the migration into this one.
    const same = legacy.filter((d) => !merged.has(d.id) && matchesRow(row, d));
    const targetId = ids.get(row.code);
    for (const old of same) {
      merged.add(old.id);
      if (!apply || !targetId) continue;
      const ccId = cc?.id ?? existing?.costCenterId ?? null;
      await prisma.$transaction(async (tx) => {
        const target = await tx.department.findUniqueOrThrow({ where: { id: targetId } });
        await tx.employee.updateMany({ where: { departmentId: old.id }, data: { departmentId: targetId, department: target.nameEn } });
        await tx.employeeAssignment.updateMany({ where: { departmentId: old.id }, data: { departmentId: targetId } });
        const targetCc = target.costCenterId ?? ccId;
        if (targetCc) {
          // Only fill the cost center where none was chosen; never overwrite one set by hand.
          const moved = await tx.employee.findMany({ where: { departmentId: targetId, costCenterId: null }, select: { id: true } });
          const movedIds = moved.map((e) => e.id);
          await tx.employee.updateMany({ where: { id: { in: movedIds } }, data: { costCenterId: targetCc } });
          await tx.employeeAssignment.updateMany({ where: { employeeId: { in: movedIds }, departmentId: targetId, costCenterId: null, endDate: null }, data: { costCenterId: targetCc } });
        }
        await tx.department.updateMany({ where: { parentId: old.id }, data: { parentId: targetId } });
        if (!target.headId && old.headId) await tx.department.update({ where: { id: targetId }, data: { headId: old.headId } });
        await tx.department.update({ where: { id: old.id }, data: { deletedAt: new Date(), isActive: false } });
      });
    }

    report.push({
      code: row.code,
      department: `${existing ? "exists" : "create"}: ${row.en}`,
      costCenter: `${ccStatus}: ${ccCode}`,
      head: existing ? "(unchanged)" : headStatus,
      merged: same.map((d) => `${d.code} "${d.nameEn}" (${d._count.employees} staff)`).join(", ") || "-",
    });
  }

  console.table(report);
  const left = legacy.filter((d) => !merged.has(d.id));
  if (left.length) {
    console.log("[departments] No clear match, left as they are. HR moves these employees under Master data → Employees:");
    for (const d of left) console.log(`  ${d.code}  "${d.nameEn}"  ${d._count.employees} staff`);
  }
  console.log(apply ? "[departments] Done." : "[departments] Nothing was written. Re-run with --apply once the cost center codes are confirmed.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
