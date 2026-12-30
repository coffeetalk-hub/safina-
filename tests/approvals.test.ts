import { describe, expect, it } from "vitest";
import { chooseApprovers } from "@/core/approvals/routing";
import { riyadhToday, workingHoursBetween } from "@/core/approvals/working-time";
import { approvalMessage } from "@/core/approvals/messages";
import { approvalSettingsSchema } from "@/core/approvals/settings";
import { policySchema } from "@/modules/foundation/approval-policies/service";
import { ROLE_TEMPLATES } from "@/core/rbac/permissions";

const none = new Set<string>();

describe("choosing approvers", () => {
  it("uses the step's own approver when there is one", () => {
    expect(chooseApprovers([["manager"], ["ceo"], ["admin"]], none, []).userIds).toEqual(["manager"]);
  });

  it("never lets the person the request is about approve it", () => {
    const r = chooseApprovers([["ali", "sara"], ["ceo"]], new Set(["ali"]), []);
    expect(r.userIds).toEqual(["sara"]);
  });

  it("falls back to the CEO, then to administrators, so a request never waits on nobody", () => {
    expect(chooseApprovers([[], ["ceo"], ["admin"]], none, []).userIds).toEqual(["ceo"]);
    expect(chooseApprovers([["ali"], ["ceo"], ["admin"]], new Set(["ali"]), []).userIds).toEqual(["ceo"]);
    expect(chooseApprovers([["ceo"], ["ceo"], ["admin"]], new Set(["ceo"]), []).userIds).toEqual(["admin"]);
    expect(chooseApprovers([[], [], []], none, []).userIds).toEqual([]);
  });

  it("lets a delegate act and records whom they stand in for", () => {
    const r = chooseApprovers([["manager"]], none, [{ fromUserId: "manager", toUserId: "deputy" }]);
    expect(r.userIds).toEqual(["manager", "deputy"]);
    expect(r.direct).toEqual(["manager"]);
    expect(r.onBehalfOf).toEqual({ deputy: "manager" });
  });

  it("does not let delegation hand a request back to its own requester", () => {
    const r = chooseApprovers([["manager"]], new Set(["ali"]), [{ fromUserId: "manager", toUserId: "ali" }]);
    expect(r.userIds).toEqual(["manager"]);
  });

  it("ignores delegations of people who are not approvers of this step", () => {
    expect(chooseApprovers([["manager"]], none, [{ fromUserId: "someone", toUserId: "deputy" }]).userIds).toEqual(["manager"]);
  });
});

describe("working time", () => {
  // Riyadh is UTC+3. 2026-12-31 is a Thursday.
  const at = (iso: string) => new Date(`${iso}+03:00`);

  it("counts a plain working day in full", () => {
    expect(workingHoursBetween(at("2026-12-28T09:00:00"), at("2026-12-29T09:00:00"), "FRI,SAT")).toBe(24);
  });

  it("skips the weekend: one working day after Thursday 15:00 is Sunday 15:00", () => {
    expect(workingHoursBetween(at("2026-12-31T15:00:00"), at("2027-01-02T23:00:00"), "FRI,SAT")).toBe(9);
    expect(workingHoursBetween(at("2026-12-31T15:00:00"), at("2027-01-03T15:00:00"), "FRI,SAT")).toBe(24);
  });

  it("skips public holidays", () => {
    expect(workingHoursBetween(at("2026-12-28T12:00:00"), at("2026-12-30T12:00:00"), "FRI,SAT", new Set(["2026-12-29"]))).toBe(24);
  });

  it("is zero when nothing has passed", () => {
    const t = at("2026-12-28T12:00:00");
    expect(workingHoursBetween(t, t, "FRI,SAT")).toBe(0);
    expect(workingHoursBetween(t, at("2026-12-27T12:00:00"), "FRI,SAT")).toBe(0);
  });

  it("takes today's date in Riyadh, not in UTC", () => {
    expect(riyadhToday(new Date("2026-12-30T22:30:00Z")).toISOString()).toBe("2026-12-31T00:00:00.000Z");
  });
});

describe("approval emails", () => {
  const base = { docType: "LEAVE", docNumber: "LV-2026-0007", requester: { ar: "علي ناصر", en: "Ali Nasser" } };

  it("names the document and the requester for the approver, in both languages", () => {
    const m = approvalMessage("REQUESTED", { ...base, step: { ar: "المدير المباشر", en: "Line manager" } });
    expect(m.titleEn).toBe("Waiting for your approval: Leave request LV-2026-0007");
    expect(m.titleAr).toContain("طلب إجازة LV-2026-0007");
    expect(m.bodyEn).toBe("Requested by: Ali Nasser\nStep: Line manager");
    expect(m.bodyAr).toContain("علي ناصر");
  });

  it("gives the reason and the next action when a request is returned", () => {
    const m = approvalMessage("RETURNED", { ...base, actor: { ar: "سمر", en: "Samar" }, comment: "Dates overlap the audit" });
    expect(m.titleEn).toBe("Leave request LV-2026-0007 was returned for correction");
    expect(m.bodyEn).toBe("By: Samar\nReason: Dates overlap the audit\nCorrect the request and send it again.");
  });

  it("tells a delegate whom they are acting for", () => {
    const m = approvalMessage("REQUESTED", { ...base, onBehalfOf: { ar: "سمر", en: "Samar" } });
    expect(m.bodyEn).toContain("You are approving on behalf of: Samar");
  });

  it("falls back to the document type code for types it does not know", () => {
    expect(approvalMessage("APPROVED", { ...base, docType: "SITE_VISIT", docNumber: null }).titleEn).toBe("SITE_VISIT was approved");
  });
});

describe("configurable rules", () => {
  it("defaults to the proposed rules until Operations Excellence confirms them", () => {
    expect(approvalSettingsSchema.parse({})).toEqual({ blockSelfApproval: true, departmentHeadsToCeo: true, remindAfterDays: 1, escalateAfterDays: 2 });
  });

  it("accepts a line-manager step without a role or user, and still requires one for role steps", () => {
    const policy = { docType: "LEAVE", nameAr: "إجازة", nameEn: "Leave" };
    const ok = policySchema.safeParse({ ...policy, steps: [{ approverType: "LINE_MANAGER", nameAr: "المدير", nameEn: "Manager" }, { roleId: "r1", nameAr: "الموارد", nameEn: "HR" }] });
    expect(ok.success && ok.data.steps.map((s) => s.approverType)).toEqual(["LINE_MANAGER", "ROLE"]);
    expect(policySchema.safeParse({ ...policy, steps: [{ approverType: "ROLE", nameAr: "الموارد", nameEn: "HR" }] }).success).toBe(false);
  });

  it("lets only HR and the finance manager register departments, besides administrators", () => {
    const mayEdit = Object.entries(ROLE_TEMPLATES).filter(([, tpl]) => tpl.permissions().includes("foundation.department:edit")).map(([code]) => code);
    expect(mayEdit.sort()).toEqual(["ADMIN", "FINANCE_MANAGER", "HR"]);
  });

  it("gives the CEO approval rights without edit rights", () => {
    const ceo = ROLE_TEMPLATES.CEO.permissions();
    expect(ceo).toContain("hr.leave:approve");
    // Their own leave and their own expense claims are the only things they edit.
    expect(ceo.some((p) => p.endsWith(":edit") && !p.startsWith("hr.self") && !p.startsWith("finance.myExpense"))).toBe(false);
  });
});
