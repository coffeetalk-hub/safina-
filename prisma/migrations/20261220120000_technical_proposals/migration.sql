-- CreateEnum
CREATE TYPE "ProposalStatus" AS ENUM ('DRAFT', 'READY', 'SENT', 'ACCEPTED', 'REJECTED');

-- CreateTable
CREATE TABLE "TechnicalProposal" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "branchId" TEXT,
    "number" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "customerId" TEXT,
    "opportunityId" TEXT,
    "status" "ProposalStatus" NOT NULL DEFAULT 'DRAFT',
    "proposalDate" DATE NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "updatedById" TEXT,

    CONSTRAINT "TechnicalProposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TechnicalProposal_companyId_number_key" ON "TechnicalProposal"("companyId", "number");

-- CreateIndex
CREATE INDEX "TechnicalProposal_companyId_status_idx" ON "TechnicalProposal"("companyId", "status");

-- CreateIndex
CREATE INDEX "TechnicalProposal_companyId_opportunityId_idx" ON "TechnicalProposal"("companyId", "opportunityId");

-- AddForeignKey
ALTER TABLE "TechnicalProposal" ADD CONSTRAINT "TechnicalProposal_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TechnicalProposal" ADD CONSTRAINT "TechnicalProposal_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Built-in roles of existing companies: new companies get these from the role templates.

-- A Technical role in every company that does not have one yet.
INSERT INTO "Role" ("id", "companyId", "code", "nameAr", "nameEn", "isSystem", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, c."id", 'TECHNICAL', 'فني', 'Technical', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Company" c
ON CONFLICT ("companyId", "code") DO NOTHING;

INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", p.permission
FROM "Role" r
CROSS JOIN (VALUES
  ('technical.proposal:view'), ('technical.proposal:create'), ('technical.proposal:edit'), ('technical.proposal:delete'),
  ('foundation.customer:view')
) AS p(permission)
WHERE r."isSystem" AND r."code" = 'TECHNICAL'
  AND NOT EXISTS (SELECT 1 FROM "RolePermission" x WHERE x."roleId" = r."id")
ON CONFLICT ("roleId", "permission") DO NOTHING;

-- Sales reads technical proposals; it does not write them.
INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", 'technical.proposal:view'
FROM "Role" r
WHERE r."isSystem" AND r."code" = 'SALES'
ON CONFLICT ("roleId", "permission") DO NOTHING;

-- Administrators keep every permission.
INSERT INTO "RolePermission" ("id", "roleId", "permission")
SELECT gen_random_uuid()::text, r."id", p.permission
FROM "Role" r
CROSS JOIN (VALUES
  ('technical.proposal:view'), ('technical.proposal:create'), ('technical.proposal:edit'), ('technical.proposal:approve'), ('technical.proposal:delete')
) AS p(permission)
WHERE r."isSystem" AND r."code" = 'ADMIN'
ON CONFLICT ("roleId", "permission") DO NOTHING;
