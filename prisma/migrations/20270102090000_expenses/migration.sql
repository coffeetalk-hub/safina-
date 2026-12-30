-- CreateEnum
CREATE TYPE "ExpenseKind" AS ENUM ('EXPENSE', 'ADVANCE');

-- CreateEnum
CREATE TYPE "ExpenseStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PAID', 'SETTLED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ExpensePayMethod" AS ENUM ('PETTY_CASH', 'BANK');

-- AlterEnum
ALTER TYPE "JournalSource" ADD VALUE 'EXPENSE';

-- CreateTable
CREATE TABLE "ExpenseType" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "expenseAccountId" TEXT NOT NULL,
    "taxCodeId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "updatedById" TEXT,

    CONSTRAINT "ExpenseType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseRequest" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "kind" "ExpenseKind" NOT NULL DEFAULT 'EXPENSE',
    "employeeId" TEXT NOT NULL,
    "expenseTypeId" TEXT,
    "expenseDate" DATE NOT NULL,
    "supplierName" TEXT,
    "invoiceNumber" TEXT,
    "purpose" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "taxCodeId" TEXT,
    "taxAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "total" DECIMAL(18,4) NOT NULL,
    "costCenterId" TEXT,
    "project" TEXT,
    "receiptMissing" BOOLEAN NOT NULL DEFAULT false,
    "receiptMissingReason" TEXT,
    "status" "ExpenseStatus" NOT NULL DEFAULT 'DRAFT',
    "submittedAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "paidById" TEXT,
    "payMethod" "ExpensePayMethod",
    "pettyCashFundId" TEXT,
    "bankAccountId" TEXT,
    "journalEntryId" TEXT,
    "settleDueDate" DATE,
    "settledAt" TIMESTAMP(3),
    "settledById" TEXT,
    "spentAmount" DECIMAL(18,4),
    "spentTaxAmount" DECIMAL(18,4),
    "returnedAmount" DECIMAL(18,4),
    "settleExpenseTypeId" TEXT,
    "settleTaxCodeId" TEXT,
    "settleJournalEntryId" TEXT,
    "remindedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "updatedById" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,

    CONSTRAINT "ExpenseRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseType_companyId_code_key" ON "ExpenseType"("companyId", "code");

-- CreateIndex
CREATE INDEX "ExpenseRequest_companyId_employeeId_expenseDate_idx" ON "ExpenseRequest"("companyId", "employeeId", "expenseDate");

-- CreateIndex
CREATE INDEX "ExpenseRequest_companyId_supplierName_invoiceNumber_idx" ON "ExpenseRequest"("companyId", "supplierName", "invoiceNumber");

-- CreateIndex
CREATE INDEX "ExpenseRequest_companyId_status_idx" ON "ExpenseRequest"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseRequest_companyId_number_key" ON "ExpenseRequest"("companyId", "number");

-- AddForeignKey
ALTER TABLE "ExpenseRequest" ADD CONSTRAINT "ExpenseRequest_expenseTypeId_fkey" FOREIGN KEY ("expenseTypeId") REFERENCES "ExpenseType"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ── Permissions ─────────────────────────────────────────────────────────────
-- finance.expense: every employee's expenses. finance.myExpense: the user's own.
INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", p.permission
FROM "Role" r
CROSS JOIN (VALUES
  ('finance.expense:view'), ('finance.expense:create'), ('finance.expense:edit'), ('finance.expense:approve'), ('finance.expense:delete'),
  ('finance.myExpense:view'), ('finance.myExpense:create'), ('finance.myExpense:edit'), ('finance.myExpense:approve'), ('finance.myExpense:delete')
) AS p(permission)
WHERE r."isSystem" AND r."code" IN ('ADMIN', 'FINANCE_MANAGER')
ON CONFLICT ("roleId", "permission") DO NOTHING;

INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", p.permission
FROM "Role" r
CROSS JOIN (VALUES
  ('finance.expense:view'), ('finance.expense:create'), ('finance.expense:edit'),
  ('finance.myExpense:view'), ('finance.myExpense:create'), ('finance.myExpense:edit')
) AS p(permission)
WHERE r."isSystem" AND r."code" = 'ACCOUNTANT'
ON CONFLICT ("roleId", "permission") DO NOTHING;

INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", p.permission
FROM "Role" r
CROSS JOIN (VALUES ('finance.expense:view'), ('finance.expense:approve')) AS p(permission)
WHERE r."isSystem" AND r."code" IN ('CEO', 'APPROVER')
ON CONFLICT ("roleId", "permission") DO NOTHING;

-- Everyone who can file leave for themselves can claim an expense for themselves.
INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", p.permission
FROM "Role" r
CROSS JOIN (VALUES ('finance.myExpense:view'), ('finance.myExpense:create'), ('finance.myExpense:edit'), ('finance.myExpense:delete')) AS p(permission)
WHERE r."isSystem" AND r."code" IN ('EMPLOYEE', 'HR', 'CEO')
ON CONFLICT ("roleId", "permission") DO NOTHING;

-- ── Starter expense types ───────────────────────────────────────────────────
-- They all post to the company's "other expenses" account until Finance points each one at its own account.
INSERT INTO "ExpenseType" ("id", "companyId", "code", "nameAr", "nameEn", "expenseAccountId", "taxCodeId", "sortOrder")
SELECT gen_random_uuid()::text, m."companyId", t.code, t.ar, t.en, m."accountId",
       (SELECT x."id" FROM "TaxCode" x WHERE x."companyId" = m."companyId" AND x."isDefault" AND x."isActive" AND x."deletedAt" IS NULL LIMIT 1),
       t.ord
FROM "AccountMapping" m
CROSS JOIN (VALUES
  ('TRAVEL', 'سفر وتنقلات', 'Travel and transport', 1),
  ('FUEL', 'وقود', 'Fuel', 2),
  ('MEALS', 'ضيافة ووجبات', 'Meals and hospitality', 3),
  ('OFFICE', 'مستلزمات مكتبية', 'Office supplies', 4),
  ('SOFTWARE', 'برامج واشتراكات', 'Software and subscriptions', 5),
  ('OTHER', 'أخرى', 'Other', 9)
) AS t(code, ar, en, ord)
WHERE m."key" = 'OTHER_EXPENSE'
ON CONFLICT ("companyId", "code") DO NOTHING;

-- ── Default approval routes (draft limits: change them under Approval policies) ──
-- Only for companies that have no policy of that kind yet.
DO $$
DECLARE
  c RECORD;
  pid TEXT;
  accountant TEXT;
  fin_manager TEXT;
BEGIN
  FOR c IN SELECT "id" FROM "Company" WHERE "deletedAt" IS NULL LOOP
    SELECT "id" INTO accountant FROM "Role" WHERE "companyId" = c."id" AND "code" = 'ACCOUNTANT' AND "deletedAt" IS NULL LIMIT 1;
    SELECT "id" INTO fin_manager FROM "Role" WHERE "companyId" = c."id" AND "code" = 'FINANCE_MANAGER' AND "deletedAt" IS NULL LIMIT 1;

    IF NOT EXISTS (SELECT 1 FROM "ApprovalPolicy" WHERE "companyId" = c."id" AND "docType" = 'EXPENSE' AND "deletedAt" IS NULL) THEN
      -- Up to 200: Finance (who keep the petty cash) against a valid receipt.
      IF accountant IS NOT NULL THEN
        pid := gen_random_uuid()::text;
        INSERT INTO "ApprovalPolicy" ("id", "companyId", "docType", "nameAr", "nameEn", "minAmount", "maxAmount", "isActive", "createdAt", "updatedAt")
        VALUES (pid, c."id", 'EXPENSE', 'مصروفات حتى 200', 'Expenses up to 200', 0, 200, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        INSERT INTO "ApprovalPolicyStep" ("id", "policyId", "order", "approverType", "roleId", "nameAr", "nameEn")
        VALUES (gen_random_uuid()::text, pid, 1, 'ROLE', accountant, 'أمين العهدة (المالية)', 'Petty cash custodian (Finance)');
      END IF;
      -- Above 200: line manager, then Finance checks.
      pid := gen_random_uuid()::text;
      INSERT INTO "ApprovalPolicy" ("id", "companyId", "docType", "nameAr", "nameEn", "minAmount", "isActive", "createdAt", "updatedAt")
      VALUES (pid, c."id", 'EXPENSE', 'مصروفات أعلى من 200', 'Expenses above 200', CASE WHEN accountant IS NULL THEN 0 ELSE 200.01 END, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
      INSERT INTO "ApprovalPolicyStep" ("id", "policyId", "order", "approverType", "nameAr", "nameEn")
      VALUES (gen_random_uuid()::text, pid, 1, 'LINE_MANAGER', 'المدير المباشر', 'Line manager');
      IF accountant IS NOT NULL THEN
        INSERT INTO "ApprovalPolicyStep" ("id", "policyId", "order", "approverType", "roleId", "nameAr", "nameEn")
        VALUES (gen_random_uuid()::text, pid, 2, 'ROLE', accountant, 'مراجعة المالية', 'Finance check');
      END IF;
    END IF;

    -- Lost receipt: line manager and the finance manager, whatever the amount.
    IF NOT EXISTS (SELECT 1 FROM "ApprovalPolicy" WHERE "companyId" = c."id" AND "docType" = 'EXPENSE_NO_RECEIPT' AND "deletedAt" IS NULL) THEN
      pid := gen_random_uuid()::text;
      INSERT INTO "ApprovalPolicy" ("id", "companyId", "docType", "nameAr", "nameEn", "minAmount", "isActive", "createdAt", "updatedAt")
      VALUES (pid, c."id", 'EXPENSE_NO_RECEIPT', 'مصروفات بدون إيصال', 'Expenses without a receipt', 0, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
      INSERT INTO "ApprovalPolicyStep" ("id", "policyId", "order", "approverType", "nameAr", "nameEn")
      VALUES (gen_random_uuid()::text, pid, 1, 'LINE_MANAGER', 'المدير المباشر', 'Line manager');
      IF COALESCE(fin_manager, accountant) IS NOT NULL THEN
        INSERT INTO "ApprovalPolicyStep" ("id", "policyId", "order", "approverType", "roleId", "nameAr", "nameEn")
        VALUES (gen_random_uuid()::text, pid, 2, 'ROLE', COALESCE(fin_manager, accountant), 'المدير المالي', 'Finance manager');
      END IF;
    END IF;

    -- Cash advance: line manager, then the finance manager.
    IF NOT EXISTS (SELECT 1 FROM "ApprovalPolicy" WHERE "companyId" = c."id" AND "docType" = 'CASH_ADVANCE' AND "deletedAt" IS NULL) THEN
      pid := gen_random_uuid()::text;
      INSERT INTO "ApprovalPolicy" ("id", "companyId", "docType", "nameAr", "nameEn", "minAmount", "isActive", "createdAt", "updatedAt")
      VALUES (pid, c."id", 'CASH_ADVANCE', 'السلف النقدية', 'Cash advances', 0, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
      INSERT INTO "ApprovalPolicyStep" ("id", "policyId", "order", "approverType", "nameAr", "nameEn")
      VALUES (gen_random_uuid()::text, pid, 1, 'LINE_MANAGER', 'المدير المباشر', 'Line manager');
      IF COALESCE(fin_manager, accountant) IS NOT NULL THEN
        INSERT INTO "ApprovalPolicyStep" ("id", "policyId", "order", "approverType", "roleId", "nameAr", "nameEn")
        VALUES (gen_random_uuid()::text, pid, 2, 'ROLE', COALESCE(fin_manager, accountant), 'المدير المالي', 'Finance manager');
      END IF;
    END IF;
  END LOOP;
END $$;
