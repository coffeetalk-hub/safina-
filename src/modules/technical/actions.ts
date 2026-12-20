"use server";

import { runAction } from "@/core/action";
import { proposalSchema, removeProposal, saveProposal } from "./proposals";

export async function saveProposalAction(input: unknown) {
  const editing = Boolean((input as { id?: string })?.id);
  return runAction({ permission: `technical.proposal:${editing ? "edit" : "create"}`, schema: proposalSchema }, input, async (d, s) => {
    const p = await saveProposal(s, d);
    return { id: p.id, number: p.number };
  });
}

export async function removeProposalAction(id: string) {
  return runAction({ permission: "technical.proposal:delete" }, null, (_d, s) => removeProposal(s, id));
}
