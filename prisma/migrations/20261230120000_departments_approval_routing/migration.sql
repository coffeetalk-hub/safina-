-- Stage 1 of the workflow requirements: department register, cost center history,
-- and the shared approval pattern (line-manager routing, return, delegation, reminders, escalation).

-- CreateEnum
CREATE TYPE "ApprovalActionType" AS ENUM ('SUBMITTED', 'APPROVED', 'REJECTED', 'RETURNED', 'CANCELLED', 'REMINDED', 'ESCALATED');

-- CreateEnum
CREATE TYPE "ApproverType" AS ENUM ('ROLE', 'USER', 'LINE_MANAGER', 'DEPARTMENT_HEAD');

-- AlterEnum
ALTER TYPE "ApprovalStatus" ADD VALUE 'RETURNED';

-- AlterTable
ALTER TABLE "ApprovalPolicyStep" ADD COLUMN     "approverType" "ApproverType" NOT NULL DEFAULT 'ROLE';

-- Steps that name a person keep doing so.
UPDATE "ApprovalPolicyStep" SET "approverType" = 'USER' WHERE "userId" IS NOT NULL;

-- AlterTable
ALTER TABLE "ApprovalRequest" ADD COLUMN     "escalatedAt" TIMESTAMP(3),
ADD COLUMN     "escalatedToUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "link" TEXT,
ADD COLUMN     "remindedAt" TIMESTAMP(3),
ADD COLUMN     "stepStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "subjectEmployeeId" TEXT;

-- Requests already waiting count from when they last moved, and are not reminded about the past:
-- marking them as already reminded and escalated stops a burst of emails on the first run.
UPDATE "ApprovalRequest" SET "stepStartedAt" = "updatedAt";
UPDATE "ApprovalRequest" SET "remindedAt" = CURRENT_TIMESTAMP, "escalatedAt" = CURRENT_TIMESTAMP WHERE "status" = 'PENDING';

-- AlterTable: the history keeps its rows; only the column type changes.
ALTER TABLE "ApprovalAction" ADD COLUMN     "onBehalfOfId" TEXT;
-- Reminders and escalations are recorded without a user.
ALTER TABLE "ApprovalAction" DROP CONSTRAINT "ApprovalAction_userId_fkey";
ALTER TABLE "ApprovalAction" ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE "ApprovalAction" ADD CONSTRAINT "ApprovalAction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ApprovalAction" ALTER COLUMN "decision" TYPE "ApprovalActionType" USING ("decision"::text::"ApprovalActionType");

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "departmentId" TEXT;

-- CreateTable
CREATE TABLE "ApprovalDelegation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "fromUserId" TEXT NOT NULL,
    "toUserId" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "ApprovalDelegation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Department" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "parentId" TEXT,
    "headId" TEXT,
    "costCenterId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "updatedById" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,

    CONSTRAINT "Department_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeAssignment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "departmentId" TEXT,
    "costCenterId" TEXT,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,

    CONSTRAINT "EmployeeAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ApprovalDelegation_companyId_fromUserId_startDate_endDate_idx" ON "ApprovalDelegation"("companyId", "fromUserId", "startDate", "endDate");

-- CreateIndex
CREATE UNIQUE INDEX "Department_companyId_code_key" ON "Department"("companyId", "code");

-- CreateIndex
CREATE INDEX "EmployeeAssignment_companyId_employeeId_startDate_idx" ON "EmployeeAssignment"("companyId", "employeeId", "startDate");

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Department" ADD CONSTRAINT "Department_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Department" ADD CONSTRAINT "Department_headId_fkey" FOREIGN KEY ("headId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Department" ADD CONSTRAINT "Department_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Existing data: every department name typed on an employee becomes a department record
-- (code D001, D002… per company, same name in both languages until HR corrects it).
INSERT INTO "Department" ("id", "companyId", "code", "nameAr", "nameEn", "updatedAt")
SELECT gen_random_uuid()::text, d."companyId", 'D' || lpad(row_number() OVER (PARTITION BY d."companyId" ORDER BY d.name)::text, 3, '0'), d.name, d.name, CURRENT_TIMESTAMP
FROM (SELECT DISTINCT "companyId", btrim("department") AS name FROM "Employee" WHERE btrim(coalesce("department", '')) <> '') d;

UPDATE "Employee" e SET "departmentId" = d."id", "department" = d."nameEn"
FROM "Department" d
WHERE d."companyId" = e."companyId" AND d."nameEn" = btrim(e."department");

-- Existing data: the history starts with where each employee is today.
INSERT INTO "EmployeeAssignment" ("id", "companyId", "employeeId", "departmentId", "costCenterId", "startDate")
SELECT gen_random_uuid()::text, e."companyId", e."id", e."departmentId", e."costCenterId", coalesce(e."hireDate", e."createdAt"::date)
FROM "Employee" e
WHERE e."departmentId" IS NOT NULL OR e."costCenterId" IS NOT NULL;

-- Built-in roles of existing companies: new companies get these from the role templates.

-- A CEO role in every company that does not have one yet.
INSERT INTO "Role" ("id", "companyId", "code", "nameAr", "nameEn", "isSystem", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, c."id", 'CEO', 'الرئيس التنفيذي', 'CEO', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Company" c
ON CONFLICT ("companyId", "code") DO NOTHING;

INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", p.permission
FROM "Role" r
CROSS JOIN (VALUES
  ('finance.journal:view'), ('finance.journal:approve'), ('finance.recurring:view'), ('finance.recurring:approve'), ('finance.bill:view'), ('finance.bill:approve'),
  ('finance.payment:view'), ('finance.payment:approve'), ('finance.invoice:view'), ('finance.invoice:approve'), ('finance.receipt:view'), ('finance.receipt:approve'),
  ('finance.bank:view'), ('finance.bank:approve'), ('finance.reconciliation:view'), ('finance.reconciliation:approve'), ('finance.pettyCash:view'),
  ('finance.pettyCash:approve'), ('finance.asset:view'), ('finance.asset:approve'), ('finance.vat:view'), ('finance.vat:approve'), ('finance.zatca:view'),
  ('finance.zatca:approve'), ('finance.budget:view'), ('finance.budget:approve'), ('finance.report:view'), ('finance.report:approve'), ('sales.lead:view'),
  ('sales.lead:approve'), ('sales.opportunity:view'), ('sales.opportunity:approve'), ('sales.quotation:view'), ('sales.quotation:approve'), ('sales.order:view'),
  ('sales.order:approve'), ('sales.priceList:view'), ('sales.priceList:approve'), ('sales.portal:view'), ('sales.portal:approve'), ('sales.report:view'),
  ('sales.report:approve'), ('purchasing.request:view'), ('purchasing.request:approve'), ('purchasing.rfq:view'), ('purchasing.rfq:approve'), ('purchasing.order:view'),
  ('purchasing.order:approve'), ('purchasing.contract:view'), ('purchasing.contract:approve'), ('purchasing.evaluation:view'), ('purchasing.evaluation:approve'),
  ('purchasing.report:view'), ('purchasing.report:approve'), ('hr.employee:view'), ('hr.employee:approve'), ('hr.contract:view'), ('hr.contract:approve'),
  ('hr.attendance:view'), ('hr.attendance:approve'), ('hr.leave:view'), ('hr.leave:approve'), ('hr.payroll:view'), ('hr.payroll:approve'), ('hr.loan:view'),
  ('hr.loan:approve'), ('hr.eosb:view'), ('hr.eosb:approve'), ('hr.report:view'), ('hr.report:approve'), ('hr.self:view'), ('hr.self:create'), ('hr.self:edit'),
  ('hr.self:delete'), ('foundation.department:view'), ('foundation.costCenter:view'), ('foundation.employee:view'), ('foundation.dashboard:view')
) AS p(permission)
WHERE r."isSystem" AND r."code" = 'CEO'
  AND NOT EXISTS (SELECT 1 FROM "RolePermission" x WHERE x."roleId" = r."id")
ON CONFLICT ("roleId", "permission") DO NOTHING;

-- Departments: HR and the finance manager register them, the accountant reads them.
INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", p.permission
FROM "Role" r
CROSS JOIN (VALUES ('foundation.department:view'), ('foundation.department:create'), ('foundation.department:edit')) AS p(permission)
WHERE r."isSystem" AND r."code" IN ('HR', 'FINANCE_MANAGER')
ON CONFLICT ("roleId", "permission") DO NOTHING;

INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", 'foundation.department:view'
FROM "Role" r
WHERE r."isSystem" AND r."code" = 'ACCOUNTANT'
ON CONFLICT ("roleId", "permission") DO NOTHING;

-- Administrators keep every permission.
INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", p.permission
FROM "Role" r
CROSS JOIN (VALUES
  ('foundation.department:view'), ('foundation.department:create'), ('foundation.department:edit'), ('foundation.department:approve'), ('foundation.department:delete')
) AS p(permission)
WHERE r."isSystem" AND r."code" = 'ADMIN'
ON CONFLICT ("roleId", "permission") DO NOTHING;
