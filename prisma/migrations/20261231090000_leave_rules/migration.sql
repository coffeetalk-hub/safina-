-- Stage 2, leave: notice, proof and counting rules per leave type, short permission and
-- remote work, the team email switch, and a default LEAVE approval policy.

-- CreateEnum
CREATE TYPE "LeaveKind" AS ENUM ('LEAVE', 'PERMISSION', 'REMOTE');

-- AlterTable
ALTER TABLE "HrSettings" ADD COLUMN     "leaveEmailTeam" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "leaveEnforceNotice" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "LeaveType" ADD COLUMN     "balanceTypeCode" TEXT,
ADD COLUMN     "countsWorkingDays" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "kind" "LeaveKind" NOT NULL DEFAULT 'LEAVE',
ADD COLUMN     "longLeaveDays" INTEGER,
ADD COLUMN     "longLeaveNoticeDays" INTEGER,
ADD COLUMN     "minServiceMonths" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "noticeDays" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "noticeWorkingDays" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "oncePerService" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "proofDueDays" INTEGER,
ADD COLUMN     "requiresProof" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "requiresReason" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "LeaveRequest" ADD COLUMN     "endTime" TEXT,
ADD COLUMN     "hours" DECIMAL(5,2),
ADD COLUMN     "proofDueDate" DATE,
ADD COLUMN     "startTime" TEXT;

-- Rules from the requirements document on the leave types every company starts with.
-- Only the columns added above are set, so nothing HR has already changed is overwritten.
-- Entitlement, pay and day counting are left as they are: those are HR's decisions.
UPDATE "LeaveType" SET "noticeDays" = 5, "longLeaveDays" = 10, "longLeaveNoticeDays" = 30 WHERE "code" = 'ANNUAL';
UPDATE "LeaveType" SET "requiresProof" = true, "proofDueDays" = 3 WHERE "code" = 'SICK';
UPDATE "LeaveType" SET "noticeDays" = 30, "noticeWorkingDays" = false, "minServiceMonths" = 24, "oncePerService" = true WHERE "code" = 'HAJJ';
UPDATE "LeaveType" SET "requiresProof" = true, "proofDueDays" = 5 WHERE "code" IN ('MATERNITY', 'PATERNITY', 'MARRIAGE', 'BEREAVEMENT');

-- Leave types the document adds. Only for companies that already have leave types, and
-- only where the code is not in use. HR can edit or switch off any of them.
INSERT INTO "LeaveType" ("id", "companyId", "code", "nameAr", "nameEn", "entitlementDays", "isPaid", "payPct", "deductsBalance", "requiresApproval", "maxDaysPerRequest", "kind", "noticeDays", "noticeWorkingDays", "requiresProof", "proofDueDays", "requiresReason", "balanceTypeCode", "sortOrder")
SELECT gen_random_uuid()::text, c."companyId", v.code, v."nameAr", v."nameEn", 0, true, 100, v.deducts, true, v.max, v.kind::"LeaveKind", v.notice, v."noticeWorking", v.proof, v."proofDue", v.reason, v."balanceCode", v.sort
FROM (SELECT DISTINCT "companyId" FROM "LeaveType") c
CROSS JOIN (VALUES
  ('EMERGENCY',        'إجازة اضطرارية',                'Emergency leave',                 true,  NULL::int, 'LEAVE',      0,  true,  false, NULL::int, true,  'ANNUAL', 9),
  ('BEREAVEMENT_SIB',  'إجازة وفاة: أخ أو أخت',         'Death leave: brother or sister',  false, 3,         'LEAVE',      0,  true,  true,  5,         false, NULL,     10),
  ('IDDAH',            'إجازة عدة',                     'Iddah leave',                     false, 130,       'LEAVE',      0,  true,  true,  5,         false, NULL,     11),
  ('EXAM',             'إجازة اختبارات',                'Exam leave',                      false, NULL,      'LEAVE',      15, false, true,  NULL,      false, NULL,     12),
  ('SHORT_PERMISSION', 'استئذان',                       'Short permission',                false, NULL,      'PERMISSION', 0,  true,  false, NULL,      true,  NULL,     20),
  ('REMOTE_WORK',      'عمل عن بعد',                    'Remote work',                     false, NULL,      'REMOTE',     2,  true,  false, NULL,      true,  NULL,     21)
) AS v(code, "nameAr", "nameEn", deducts, max, kind, notice, "noticeWorking", proof, "proofDue", reason, "balanceCode", sort)
WHERE NOT EXISTS (SELECT 1 FROM "LeaveType" t WHERE t."companyId" = c."companyId" AND t."code" = v.code);

-- Default LEAVE approval policy: line manager, then HR. Only for companies that have no
-- LEAVE policy, where leave was approved the moment it was sent. Editable under Approval policies.
WITH missing AS (
  SELECT c."id" AS "companyId", gen_random_uuid()::text AS "policyId"
  FROM "Company" c
  WHERE EXISTS (SELECT 1 FROM "Role" r WHERE r."companyId" = c."id" AND r."code" = 'HR' AND r."deletedAt" IS NULL)
    AND NOT EXISTS (SELECT 1 FROM "ApprovalPolicy" p WHERE p."companyId" = c."id" AND p."docType" = 'LEAVE' AND p."deletedAt" IS NULL)
), policy AS (
  INSERT INTO "ApprovalPolicy" ("id", "companyId", "docType", "nameAr", "nameEn", "minAmount", "isActive", "createdAt", "updatedAt")
  SELECT "policyId", "companyId", 'LEAVE', 'طلبات الإجازة', 'Leave requests', 0, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM missing
  RETURNING "id", "companyId"
), manager AS (
  INSERT INTO "ApprovalPolicyStep" ("id", "policyId", "order", "approverType", "nameAr", "nameEn")
  SELECT gen_random_uuid()::text, "id", 1, 'LINE_MANAGER', 'المدير المباشر', 'Line manager' FROM policy
)
INSERT INTO "ApprovalPolicyStep" ("id", "policyId", "order", "approverType", "roleId", "nameAr", "nameEn")
SELECT gen_random_uuid()::text, p."id", 2, 'ROLE', r."id", 'الموارد البشرية', 'HR'
FROM policy p JOIN "Role" r ON r."companyId" = p."companyId" AND r."code" = 'HR' AND r."deletedAt" IS NULL;
