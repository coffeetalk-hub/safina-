import { z } from "zod";
import type { Db } from "@/lib/prisma";
import type { ExpenseRules } from "./rules";

/**
 * Expense limits of a company. They are settings, not code, because the amounts are still a draft:
 * change them under Finance → Expenses → Types and rules.
 */
export const expenseSettingsSchema = z.object({
  requireReceipt: z.coerce.boolean().default(true),
  purchaseRequestAbove: z.coerce.number().min(0).max(1_000_000).default(500),
  preApprovalAbove: z.coerce.number().min(0).max(1_000_000).default(200),
  splitWindowDays: z.coerce.number().int().min(0).max(90).default(7),
  advanceSettleDays: z.coerce.number().int().min(1).max(60).default(3),
});
export type ExpenseSettings = z.infer<typeof expenseSettingsSchema> & ExpenseRules;

const PREFIX = "expenses.";

export async function getExpenseSettings(db: Db, companyId: string): Promise<ExpenseSettings> {
  const rows = await db.companySetting.findMany({ where: { companyId, key: { startsWith: PREFIX } } });
  return expenseSettingsSchema.parse(Object.fromEntries(rows.map((r) => [r.key.slice(PREFIX.length), r.value])));
}

export async function saveExpenseSettings(db: Db, companyId: string, input: ExpenseSettings) {
  for (const [k, value] of Object.entries(input)) {
    const key = PREFIX + k;
    await db.companySetting.upsert({ where: { companyId_key: { companyId, key } }, create: { companyId, key, value }, update: { value } });
  }
  return true;
}
