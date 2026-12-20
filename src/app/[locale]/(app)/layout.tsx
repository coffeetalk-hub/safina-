import { setRequestLocale } from "next-intl/server";
import { requireSession } from "@/core/auth/session";
import { prisma } from "@/lib/prisma";
import { Header } from "@/components/shell/header";
import { Sidebar } from "@/components/shell/sidebar";
import { PunchProvider } from "@/components/punch/punch-context";
import { punchState } from "@/modules/hr/punch";
import { photoUrlFor } from "@/modules/foundation/profile/service";
import { Link } from "@/i18n/navigation";
import "@/modules/finance/register";

export default async function AppLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requireSession();
  const [me, companies, unread, punch] = await Promise.all([
    prisma.user.findUnique({ where: { id: session.userId }, select: { photoKey: true } }),
    prisma.company.findMany({ where: { id: { in: session.companyIds }, isActive: true }, select: { id: true, nameAr: true, nameEn: true }, orderBy: { code: "asc" } }),
    prisma.notification.count({ where: { userId: session.userId, isRead: false } }),
    punchState(session),
  ]);
  const permissions = Array.from(session.permissions);

  return (
    <PunchProvider initial={punch}>
    <div className="flex min-h-screen overflow-x-clip">
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-e bg-sidebar text-sidebar-foreground no-print">
        <div className="flex h-14 items-center border-b px-4 font-bold">
          <Link href="/dashboard">⛵ Safina ERP</Link>
        </div>
        <div className="flex-1 overflow-y-auto">
          <Sidebar permissions={permissions} />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <Header
          user={{ nameAr: session.nameAr, nameEn: session.nameEn, email: session.email, photoUrl: photoUrlFor(me?.photoKey ?? null) }}
          companies={companies}
          activeCompanyId={session.companyId}
          unread={unread}
          permissions={permissions}
        />
        <main className="flex-1 min-w-0 overflow-x-hidden p-4 md:p-6">{children}</main>
      </div>
    </div>
    </PunchProvider>
  );
}
