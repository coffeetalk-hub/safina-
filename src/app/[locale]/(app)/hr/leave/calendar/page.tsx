import { getLocale, getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { requireSession, canAny } from "@/core/auth/session";
import { teamCalendar, workCalendar } from "@/modules/hr/leave";
import { isWorkingDay } from "@/modules/hr/leave-rules";
import { riyadhToday } from "@/core/approvals/working-time";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";

const TONE: Record<string, string> = { LEAVE: "bg-amber-400", REMOTE: "bg-sky-400", PERMISSION: "bg-violet-400" };

/** Who is away this month. HR sees every employee and the leave type; everyone else sees their department, names and dates only. */
export default async function LeaveCalendarPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const session = await requireSession();
  if (!canAny(session, ["hr.self:view", "hr.leave:view"])) forbidden();
  const [locale, t, sp] = await Promise.all([getLocale(), getTranslations("hr"), searchParams]);
  const ar = locale === "ar";
  const today = riyadhToday();
  const match = /^(\d{4})-(\d{2})$/.exec(sp.m ?? "");
  const year = match ? Number(match[1]) : today.getUTCFullYear();
  const month = match ? Math.min(12, Math.max(1, Number(match[2]))) : today.getUTCMonth() + 1;
  const [data, cal] = await Promise.all([teamCalendar(session, year, month), workCalendar(session.companyId)]);
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days = Array.from({ length: count }, (_, i) => new Date(Date.UTC(year, month - 1, i + 1)));
  const ym = (y: number, m: number) => { const d = new Date(Date.UTC(y, m - 1, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };
  const title = new Intl.DateTimeFormat(ar ? "ar-SA-u-ca-gregory" : "en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(days[0]);
  const away = data.people.filter((p) => data.entries.some((e) => e.employeeId === p.id));
  const todayIso = today.toISOString().slice(0, 10);
  return (
    <>
      <PageHeader title={t("calendar.title")} description={t("calendar.hint")} actions={<>
        <Button variant="outline" size="sm" asChild><Link href={`/hr/leave/calendar?m=${ym(year, month - 1)}`}><ChevronLeft className="rtl:rotate-180" /> {t("calendar.previous")}</Link></Button>
        <span className="px-2 text-sm font-medium">{title}</span>
        <Button variant="outline" size="sm" asChild><Link href={`/hr/leave/calendar?m=${ym(year, month + 1)}`}>{t("calendar.next")} <ChevronRight className="rtl:rotate-180" /></Link></Button>
      </>} />
      <Card><CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          {(["LEAVE", "REMOTE", "PERMISSION"] as const).map((k) => <span key={k} className="flex items-center gap-1.5"><span className={`inline-block size-3 rounded-sm ${TONE[k]}`} /> {t(`calendar.kind.${k}`)}</span>)}
          <span className="flex items-center gap-1.5"><span className="inline-block size-3 rounded-sm bg-muted" /> {t("calendar.nonWorking")}</span>
        </div>
        {away.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{t("calendar.empty", { count: data.people.length })}</p> : (
          <div className="overflow-x-auto">
            <table className="w-full border-separate border-spacing-0 text-xs">
              <thead><tr>
                <th className="sticky start-0 z-10 min-w-40 bg-background p-1 text-start font-medium">{t("employee")}</th>
                {days.map((d) => <th key={d.getUTCDate()} className={`w-6 min-w-6 p-1 text-center font-normal tabular-nums ${d.toISOString().slice(0, 10) === todayIso ? "font-semibold text-primary" : "text-muted-foreground"}`}>{d.getUTCDate()}</th>)}
              </tr></thead>
              <tbody>{away.map((p) => {
                const mine = data.entries.filter((e) => e.employeeId === p.id);
                return (
                  <tr key={p.id}>
                    <td className="sticky start-0 z-10 max-w-52 truncate border-t bg-background p-1">{ar ? p.nameAr : p.nameEn}</td>
                    {days.map((d) => {
                      const iso = d.toISOString().slice(0, 10);
                      const e = mine.find((x) => x.startDate <= iso && x.endDate >= iso);
                      const label = e ? [e.typeAr && (ar ? e.typeAr : e.typeEn), e.startDate === e.endDate ? e.startDate : `${e.startDate} → ${e.endDate}`, e.startTime && `${e.startTime}–${e.endTime}`].filter(Boolean).join(" · ") : undefined;
                      const cell = <span title={label} className={`block h-5 rounded-sm ${e ? TONE[e.kind] : isWorkingDay(d, cal) ? "" : "bg-muted"}`} />;
                      return <td key={iso} className="border-t p-0.5">{e?.id ? <Link href={`/hr/leave/${e.id}`} aria-label={label}>{cell}</Link> : cell}</td>;
                    })}
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
        <ul className="space-y-1 text-sm md:hidden">{data.entries.map((e, i) => { const p = data.people.find((x) => x.id === e.employeeId); return <li key={i} className="flex justify-between gap-3 border-t pt-1"><span>{p ? (ar ? p.nameAr : p.nameEn) : ""}</span><span dir="ltr" className="text-muted-foreground">{e.startDate === e.endDate ? e.startDate : `${e.startDate} → ${e.endDate}`}</span></li>; })}</ul>
      </CardContent></Card>
    </>
  );
}
