import { getLocale } from "next-intl/server";
import { forbidden, notFound } from "next/navigation";
import { requireSession, can, canAny } from "@/core/auth/session";
import { prisma } from "@/lib/prisma";
import { financeLookups } from "@/modules/finance/_shared/lookups";
import { listForEntity } from "@/modules/foundation/attachments/service";
import { myEmployee, withEmployee } from "@/modules/hr/employees";
import { budgetRemaining, costCenterBudget, expenseWarnings, getExpense } from "@/modules/finance/expenses/service";
import { getExpenseSettings } from "@/modules/finance/expenses/settings";
import { plain } from "@/components/data-table/types";
import { ExpenseEditor } from "./client";

export default async function ExpensePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ kind?: string }> }) {
  const { id } = await params; const sp = await searchParams;
  const session = await requireSession();
  const finance = can(session, "finance.expense:view");
  const locale = await getLocale();
  const [me, lkLocal, rules, types, company] = await Promise.all([
    myEmployee(session), financeLookups(session.companyId, locale), getExpenseSettings(prisma, session.companyId),
    prisma.expenseType.findMany({ where: { companyId: session.companyId }, orderBy: [{ sortOrder: "asc" }, { code: "asc" }] }),
    prisma.company.findUnique({ where: { id: session.companyId }, select: { baseCurrency: true } }),
  ]);
  const typeOpts = (keep?: string | null) => types.filter((x) => x.isActive || x.id === keep).map((x) => ({ value: x.id, label: locale === "ar" ? x.nameAr : x.nameEn, taxCodeId: x.taxCodeId }));
  const taxCodes = lkLocal.taxCodes.map((x) => ({ value: x.value, label: x.label, rate: Number(x.meta?.rate ?? 0) }));
  const funds = finance ? (await prisma.pettyCashFund.findMany({ where: { companyId: session.companyId, isActive: true }, orderBy: { code: "asc" } })).map((f) => ({ value: f.id, label: `${f.code} · ${locale === "ar" ? f.nameAr : f.nameEn}` })) : [];
  const perms = {
    finance,
    create: canAny(session, ["finance.expense:create", "finance.myExpense:create"]),
    forOthers: can(session, "finance.expense:create"),
    pay: can(session, "finance.expense:edit"),
    reverse: can(session, "finance.expense:approve"),
    purchaseRequest: canAny(session, ["purchasing.request:create", "purchasing.myRequest:create"]),
  };
  const shared = { taxCodes, costCenters: lkLocal.costCenters, funds, bankAccounts: finance ? lkLocal.bankAccounts : [], rules, currency: company?.baseCurrency ?? "SAR" };

  if (id === "new") {
    if (!perms.create) forbidden();
    const employees = perms.forOthers ? lkLocal.employees : lkLocal.employees.filter((e) => e.value === me?.id);
    return <ExpenseEditor doc={null} kind={sp.kind === "ADVANCE" ? "ADVANCE" : "EXPENSE"} employees={employees} defaultEmployeeId={me?.id ?? ""} defaultCostCenterId={me?.costCenterId ?? ""} types={typeOpts()} perms={{ ...perms, edit: true, attach: true, review: false }} attachments={[]} review={null} {...shared} />;
  }

  const r = await getExpense(session, id);
  if (!r) notFound();
  const [row] = await withEmployee(session.companyId, [r]);
  const editableState = ["DRAFT", "REJECTED"].includes(r.status);
  const mayEdit = r.mine ? canAny(session, ["finance.expense:edit", "finance.myExpense:edit"]) : can(session, "finance.expense:edit");
  // Receipts are added while drafting, and again by the employee while an advance is waiting to be settled.
  const attach = (mayEdit && editableState) || ((r.mine || finance) && r.kind === "ADVANCE" && r.status === "PAID");
  // The checks are for the people deciding, not for the claimant.
  const showReview = !r.mine || finance;
  const [attachments, history, warnings, budget, journals] = await Promise.all([
    listForEntity(session.companyId, "ExpenseRequest", id),
    prisma.approvalRequest.findMany({ where: { docType: { in: ["EXPENSE", "EXPENSE_NO_RECEIPT", "CASH_ADVANCE"] }, docId: id }, include: { actions: { include: { user: { select: { nameAr: true, nameEn: true } } }, orderBy: { at: "asc" } } }, orderBy: { createdAt: "desc" }, take: 1 }),
    showReview ? expenseWarnings(session.companyId, id) : null,
    showReview && r.kind === "EXPENSE" ? costCenterBudget(session.companyId, r.costCenterId, r.expenseDate, id) : null,
    can(session, "finance.journal:view") ? prisma.journalEntry.findMany({ where: { id: { in: [r.journalEntryId, r.settleJournalEntryId].filter((x): x is string => Boolean(x)) } }, select: { id: true, number: true } }) : [],
  ]);
  const review = warnings ? { ...warnings, budget: budget ? { ...budget, ...budgetRemaining(budget, r.status === "APPROVED" || r.status === "PAID" ? 0 : Number(r.amount)) } : null } : null;
  const doc = { ...row, approvals: history[0]?.actions ?? [], journals };
  const employees = lkLocal.employees.filter((e) => perms.forOthers || e.value === r.employeeId);
  const employeeOpts = employees.length ? employees : [{ value: r.employeeId, label: locale === "ar" ? row.employeeAr : row.employeeEn }];
  return <ExpenseEditor doc={plain(doc)} kind={r.kind} employees={employeeOpts} defaultEmployeeId={r.employeeId} defaultCostCenterId="" types={typeOpts(r.expenseTypeId ?? r.settleExpenseTypeId)} perms={{ ...perms, edit: mayEdit, attach, review: showReview }} attachments={plain(attachments)} review={plain(review)} {...shared} />;
}
