import { proposalsPage, type SP } from "@/modules/technical/page-helpers";
import { PageHeader } from "@/components/shell/page-header";
import { ProposalsClient } from "@/components/technical/proposals-client";

/** The sales team's window onto the technical team's proposals. Rights come from `technical.proposal`. */
export default async function SalesTechnicalProposalsPage({ searchParams }: { searchParams: SP }) {
  const { t, props } = await proposalsPage(searchParams);
  return (
    <>
      <PageHeader title={t("proposals.title")} description={t("proposals.salesHint")} />
      <ProposalsClient {...props} />
    </>
  );
}
