import { z } from "zod";
import { prisma } from "@/lib/prisma";
import type { AppSession } from "@/core/auth/session";
import { zStr, zOptStr } from "@/modules/foundation/_shared/crud";
import { orderByFrom, skipTake, type ColumnDef, type ListParams, type PagedResult } from "@/components/data-table/types";
import { nextDocumentNumber } from "@/core/numbering";
import { notify } from "@/core/notifications";

/** Attachment.entityType of a proposal's files. The files are the proposal: the record only describes them. */
export const PROPOSAL_ENTITY = "TechnicalProposal";
export const PROPOSAL_STATUSES = ["DRAFT", "READY", "SENT", "ACCEPTED", "REJECTED"] as const;
export const PROPOSAL_TONES = { DRAFT: "secondary", READY: "info", SENT: "warning", ACCEPTED: "success", REJECTED: "destructive" } as const;

export const proposalSchema = z.object({
  id: z.string().nullable().optional(),
  title: zStr(200),
  customerId: zOptStr(40),
  opportunityId: zOptStr(40),
  status: z.enum(PROPOSAL_STATUSES).default("DRAFT"),
  proposalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
  notes: zOptStr(2000),
});
export type ProposalInput = z.infer<typeof proposalSchema>;

const include = {
  customer: { select: { id: true, code: true, nameAr: true, nameEn: true } },
  opportunity: { select: { id: true, titleAr: true, titleEn: true } },
};

type FileRow = { id: string; entityId: string; fileName: string; mimeType: string; size: number; description: string | null; createdAt: Date };

async function filesFor(companyId: string, proposalIds: string[]) {
  const byProposal = new Map<string, FileRow[]>();
  if (proposalIds.length === 0) return byProposal;
  const rows = await prisma.attachment.findMany({
    where: { companyId, entityType: PROPOSAL_ENTITY, entityId: { in: proposalIds } },
    orderBy: { createdAt: "desc" },
    select: { id: true, entityId: true, fileName: true, mimeType: true, size: true, description: true, createdAt: true },
  });
  for (const r of rows) byProposal.set(r.entityId, [...(byProposal.get(r.entityId) ?? []), r]);
  return byProposal;
}

function listWhere(session: AppSession, p: ListParams) {
  const where: Record<string, unknown> = { companyId: session.companyId };
  if (p.q) {
    const like = { contains: p.q, mode: "insensitive" };
    where.OR = [{ number: like }, { title: like }, { customer: { is: { nameAr: like } } }, { customer: { is: { nameEn: like } } }];
  }
  if ((PROPOSAL_STATUSES as readonly string[]).includes(p.filters.status)) where.status = p.filters.status;
  if (p.filters.customerId) where.customerId = p.filters.customerId;
  if (p.filters.opportunityId) where.opportunityId = p.filters.opportunityId;
  return where;
}

/** Rows for the list: each carries who prepared it and how many files it has. */
export async function listProposals(session: AppSession, p: ListParams): Promise<PagedResult<Record<string, unknown>>> {
  const where = listWhere(session, p);
  const [rows, total] = await Promise.all([
    prisma.technicalProposal.findMany({ where, include, orderBy: orderByFrom(p.sort, ["number", "title", "status", "proposalDate", "createdAt"], { createdAt: "desc" }), ...skipTake(p) }),
    prisma.technicalProposal.count({ where }),
  ]);
  const userIds = [...new Set(rows.map((r) => r.createdById).filter(Boolean))] as string[];
  const [users, files] = await Promise.all([
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, nameAr: true, nameEn: true } }) : Promise.resolve([]),
    filesFor(session.companyId, rows.map((r) => r.id)),
  ]);
  return {
    rows: rows.map((r) => {
      const author = users.find((u) => u.id === r.createdById);
      return { ...r, preparedByAr: author?.nameAr ?? "", preparedByEn: author?.nameEn ?? "", fileCount: files.get(r.id)?.length ?? 0 };
    }),
    total,
    page: p.page,
    pageSize: p.pageSize,
  };
}

export function proposalColumns(tf: (k: string) => string, t: (k: string) => string): ColumnDef[] {
  return [
    { key: "number", label: tf("number"), sortable: true },
    { key: "title", label: tf("title"), sortable: true },
    { key: "customer", label: t("customer"), bilingual: "customer.name" },
    { key: "opportunity", label: t("opportunity"), bilingual: "opportunity.title" },
    { key: "status", label: tf("status"), type: "enum", enumName: "ProposalStatus", tones: { ...PROPOSAL_TONES }, sortable: true },
    { key: "proposalDate", label: tf("date"), type: "date", sortable: true },
    { key: "preparedBy", label: t("preparedBy"), bilingual: "preparedBy" },
    { key: "fileCount", label: t("files"), type: "number", align: "center" },
  ];
}

/** Proposals linked to one opportunity, with their files, for the opportunity page. */
export async function proposalsForOpportunity(companyId: string, opportunityId: string) {
  const rows = await prisma.technicalProposal.findMany({ where: { companyId, opportunityId }, orderBy: { createdAt: "desc" }, select: { id: true, number: true, title: true, status: true, proposalDate: true, notes: true } });
  const files = await filesFor(companyId, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, files: (files.get(r.id) ?? []).map((f) => ({ id: f.id, fileName: f.fileName })) }));
}

/** Customers and open opportunities a proposal can be linked to (serialisable). */
export async function proposalLookups(companyId: string, locale: string) {
  const ar = locale === "ar";
  const [customers, opportunities] = await Promise.all([
    prisma.customer.findMany({ where: { companyId, isActive: true }, orderBy: { code: "asc" }, select: { id: true, code: true, nameAr: true, nameEn: true } }),
    prisma.opportunity.findMany({ where: { companyId, closedAt: null }, orderBy: { createdAt: "desc" }, take: 500, select: { id: true, titleAr: true, titleEn: true, customer: { select: { nameAr: true, nameEn: true } } } }),
  ]);
  return {
    customers: customers.map((c) => ({ value: c.id, label: `${c.code} · ${ar ? c.nameAr : c.nameEn}` })),
    opportunities: opportunities.map((o) => {
      const title = ar ? o.titleAr : o.titleEn;
      const customer = o.customer ? (ar ? o.customer.nameAr : o.customer.nameEn) : "";
      return { value: o.id, label: customer ? `${title} · ${customer}` : title };
    }),
  };
}

/**
 * The sales team for notifications: active users of the company who may read proposals and work the pipeline.
 * Administrators hold both permissions, so they are told as well.
 */
async function salesTeamUserIds(companyId: string, exceptUserId: string) {
  const holds = (permission: string) => ({ roles: { some: { role: { deletedAt: null, permissions: { some: { permission } } } } } });
  const members = await prisma.userCompany.findMany({
    where: { companyId, user: { isActive: true, deletedAt: null }, AND: [holds("technical.proposal:view"), holds("sales.opportunity:view")] },
    select: { userId: true },
  });
  return [...new Set(members.map((m) => m.userId))].filter((id) => id !== exceptUserId);
}

export async function saveProposal(session: AppSession, input: ProposalInput) {
  const { id, ...rest } = input;
  const opportunity = rest.opportunityId ? await prisma.opportunity.findFirst({ where: { id: rest.opportunityId, companyId: session.companyId }, select: { id: true, customerId: true } }) : null;
  if (rest.opportunityId && !opportunity) throw new Error("NOT_FOUND");
  // A proposal for a deal belongs to that deal's customer unless another one was picked.
  const customerId = rest.customerId || opportunity?.customerId || null;
  if (customerId && !(await prisma.customer.findFirst({ where: { id: customerId, companyId: session.companyId }, select: { id: true } }))) throw new Error("NOT_FOUND");
  const proposalDate = new Date(rest.proposalDate.slice(0, 10));
  const data = { title: rest.title, customerId, opportunityId: opportunity?.id ?? null, status: rest.status, proposalDate, notes: rest.notes ?? null };

  if (id) {
    const existing = await prisma.technicalProposal.findFirst({ where: { id, companyId: session.companyId }, select: { id: true } });
    if (!existing) throw new Error("NOT_FOUND");
    return prisma.technicalProposal.update({ where: { id }, data: { ...data, updatedById: session.userId } });
  }

  const created = await prisma.$transaction(async (tx) => {
    const number = await nextDocumentNumber(tx, session.companyId, "TECH_PROPOSAL", proposalDate);
    return tx.technicalProposal.create({ data: { ...data, number, companyId: session.companyId, branchId: session.branchId, createdById: session.userId } });
  });

  // Sales hears about it the moment it exists. A failed notification must not lose the proposal.
  try {
    const link = created.opportunityId ? `/sales/opportunities/${created.opportunityId}` : `/sales/technical-proposals?q=${encodeURIComponent(created.number)}`;
    for (const userId of await salesTeamUserIds(session.companyId, session.userId)) {
      await notify(prisma, {
        companyId: session.companyId,
        userId,
        type: "TECH_PROPOSAL_CREATED",
        titleAr: `عرض فني جديد: ${created.number}`,
        titleEn: `New technical proposal: ${created.number}`,
        bodyAr: created.title,
        bodyEn: created.title,
        link,
        entityType: PROPOSAL_ENTITY,
        entityId: created.id,
      });
    }
  } catch (e) {
    console.error("[technical] could not notify the sales team", e);
  }
  return created;
}

export async function removeProposal(session: AppSession, id: string) {
  const existing = await prisma.technicalProposal.findFirst({ where: { id, companyId: session.companyId }, select: { id: true } });
  if (!existing) throw new Error("NOT_FOUND");
  // Its files go with it (soft-deleted, like every attachment).
  await prisma.attachment.deleteMany({ where: { companyId: session.companyId, entityType: PROPOSAL_ENTITY, entityId: id } });
  await prisma.technicalProposal.delete({ where: { id } });
  return { id };
}
