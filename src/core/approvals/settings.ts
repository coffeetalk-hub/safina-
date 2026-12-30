import { z } from "zod";
import type { Db } from "@/lib/prisma";

/**
 * Company-level routing rules. They are settings, not code, because Operations Excellence
 * has not finalised them: change them under Approval policies → Routing rules.
 */
export const approvalSettingsSchema = z.object({
  /** Nobody approves a request that is about themselves. */
  blockSelfApproval: z.coerce.boolean().default(true),
  /** A department head's request skips their line manager and goes to the CEO role. */
  departmentHeadsToCeo: z.coerce.boolean().default(true),
  /** Working days before the approver is reminded. 0 switches reminders off. */
  remindAfterDays: z.coerce.number().int().min(0).max(30).default(1),
  /** Working days before the request is escalated. 0 switches escalation off. */
  escalateAfterDays: z.coerce.number().int().min(0).max(60).default(2),
});
export type ApprovalSettings = z.infer<typeof approvalSettingsSchema>;

const PREFIX = "approvals.";

export async function getApprovalSettings(db: Db, companyId: string): Promise<ApprovalSettings> {
  const rows = await db.companySetting.findMany({ where: { companyId, key: { startsWith: PREFIX } } });
  return approvalSettingsSchema.parse(Object.fromEntries(rows.map((r) => [r.key.slice(PREFIX.length), r.value])));
}

export async function saveApprovalSettings(db: Db, companyId: string, input: ApprovalSettings) {
  for (const [k, value] of Object.entries(input)) {
    const key = PREFIX + k;
    await db.companySetting.upsert({ where: { companyId_key: { companyId, key } }, create: { companyId, key, value }, update: { value } });
  }
  return true;
}
