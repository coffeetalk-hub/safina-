"use server";

import { z } from "zod";
import { runAction } from "@/core/action";
import { approvalSettingsSchema, decideRequest, delegationSchema, revokeDelegation, saveDelegation, saveRoutingSettings } from "./service";

export async function decideAction(input: unknown) {
  return runAction({ schema: z.object({ requestId: z.string(), decision: z.enum(["APPROVED", "REJECTED", "RETURNED"]), comment: z.string().max(1000).optional() }) }, input, (d, s) => decideRequest(s, d.requestId, d.decision, d.comment));
}

/** Any signed-in user may hand over their own approvals; the service checks who may act for others. */
export async function saveDelegationAction(input: unknown) {
  return runAction({ schema: delegationSchema }, input, (d, s) => saveDelegation(s, d));
}
export async function revokeDelegationAction(id: string) {
  return runAction({}, null, (_d, s) => revokeDelegation(s, id));
}

export async function saveRoutingSettingsAction(input: unknown) {
  return runAction({ permission: "foundation.approval:edit", schema: approvalSettingsSchema }, input, (d, s) => saveRoutingSettings(s, d));
}
