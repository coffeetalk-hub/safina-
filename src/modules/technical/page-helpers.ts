import { getLocale, getTranslations } from "next-intl/server";
import { requirePagePermission, type SP } from "@/modules/foundation/_shared/page-helpers";
import { can } from "@/core/auth/session";
import { parseListParams, plain } from "@/components/data-table/types";
import { attachmentRights } from "@/modules/foundation/attachments/service";
import { enumOptions } from "@/modules/foundation/_shared/lookups";
import { listProposals, proposalColumns, proposalLookups, PROPOSAL_ENTITY, PROPOSAL_STATUSES } from "./proposals";

export type { SP };

/**
 * Everything the proposals list needs. The Technical page and the Sales page show the same list:
 * what a user may do on it comes from their `technical.proposal` permissions, not from the page.
 */
export async function proposalsPage(searchParams: SP) {
  const session = await requirePagePermission("technical.proposal:view");
  const [locale, sp, t, tf, te] = await Promise.all([getLocale(), searchParams, getTranslations("technical"), getTranslations("fields"), getTranslations("enums")]);
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const [data, lookups] = await Promise.all([listProposals(session, parseListParams(sp)), proposalLookups(session.companyId, locale)]);
  const files = attachmentRights(session, PROPOSAL_ENTITY);
  const perms = { create: can(session, "technical.proposal:create"), edit: can(session, "technical.proposal:edit"), delete: can(session, "technical.proposal:delete") };
  // "New proposal" from an opportunity page arrives as ?new=1&opportunityId=…
  const prefill = perms.create && one(sp.new) === "1" ? { opportunityId: one(sp.opportunityId), customerId: one(sp.customerId) } : null;
  return {
    t,
    props: {
      data: plain(data) as { rows: Record<string, unknown>[]; total: number; page: number; pageSize: number },
      columns: proposalColumns(tf, t),
      statuses: enumOptions(te, "ProposalStatus", [...PROPOSAL_STATUSES]),
      customers: lookups.customers,
      opportunities: lookups.opportunities,
      can: perms,
      canAttach: { upload: files.upload, delete: files.delete },
      prefill,
    },
  };
}
