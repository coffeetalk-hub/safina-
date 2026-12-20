import { proposalsPage, type SP } from "@/modules/technical/page-helpers";
import { PageHeader } from "@/components/shell/page-header";
import { ProposalsClient } from "@/components/technical/proposals-client";

export default async function TechnicalProposalsPage({ searchParams }: { searchParams: SP }) {
  const { t, props } = await proposalsPage(searchParams);
  return (
    <>
      <PageHeader title={t("proposals.title")} description={t("proposals.hint")} />
      <ProposalsClient {...props} />
    </>
  );
}
