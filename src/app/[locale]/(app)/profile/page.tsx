import { getLocale, getTranslations } from "next-intl/server";
import { requireSession } from "@/core/auth/session";
import { getMyProfile, MARITAL_STATUSES } from "@/modules/foundation/profile/service";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/dates";
import { ChangePasswordForm } from "./change-password";
import { PersonalInfoForm } from "./personal-info";
import { ProfilePhoto } from "./photo";

export default async function ProfilePage() {
  const session = await requireSession();
  const [locale, t, tf, te, profile] = await Promise.all([getLocale(), getTranslations("foundation.profile"), getTranslations("fields"), getTranslations("enums"), getMyProfile(session)]);
  const ar = locale === "ar";
  const name = ar ? session.nameAr : session.nameEn;
  const emp = profile.employee;
  return (
    <>
      <PageHeader title={t("title")} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="leading-snug [overflow-wrap:anywhere]">{name}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <ProfilePhoto name={name} photoUrl={profile.photoUrl} />
            <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
              <div className="text-muted-foreground">{tf("email")}</div><div dir="ltr" className="break-all rtl:text-end">{session.email}</div>
              <div className="text-muted-foreground">{tf("locale")}</div><div>{session.locale}</div>
              <div className="text-muted-foreground">{tf("companies")}</div><div>{session.companyIds.length}</div>
              <div className="text-muted-foreground">{tf("permissions")}</div><div>{session.permissions.has("*") ? "*" : session.permissions.size}</div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("changePassword")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ChangePasswordForm />
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>{t("personalInfo")}</CardTitle>
            <CardDescription>{t(emp ? "personalHint" : "noEmployeeRecord")}</CardDescription>
          </CardHeader>
          {emp && (
            <CardContent className="space-y-6">
              <PersonalInfoForm
                initial={{
                  phone: emp.phone ?? "",
                  dateOfBirth: emp.dateOfBirth ? emp.dateOfBirth.toISOString().slice(0, 10) : "",
                  maritalStatus: (MARITAL_STATUSES as readonly string[]).includes(emp.maritalStatus ?? "") ? (emp.maritalStatus as string) : "",
                  addressAr: emp.addressAr ?? "",
                  addressEn: emp.addressEn ?? "",
                  emergencyContactName: emp.emergencyContactName ?? "",
                  emergencyContactPhone: emp.emergencyContactPhone ?? "",
                }}
                maritalStatuses={MARITAL_STATUSES.map((s) => ({ value: s, label: te(`MaritalStatus.${s}`) }))}
              />
              <div className="border-t pt-4">
                <div className="text-sm font-medium">{t("employment")}</div>
                <p className="mb-3 text-xs text-muted-foreground">{t("employmentHint")}</p>
                <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]">
                  <div className="text-muted-foreground">{tf("code")}</div><div dir="ltr" className="rtl:text-end">{emp.code}</div>
                  <div className="text-muted-foreground">{tf("name")}</div><div>{ar ? `${emp.firstNameAr} ${emp.lastNameAr}` : `${emp.firstNameEn} ${emp.lastNameEn}`}</div>
                  <div className="text-muted-foreground">{t("jobTitle")}</div><div>{(ar ? emp.jobTitleAr : emp.jobTitleEn) || "—"}</div>
                  <div className="text-muted-foreground">{tf("department")}</div><div>{emp.department || "—"}</div>
                  <div className="text-muted-foreground">{tf("nationalId")}</div><div dir="ltr" className="rtl:text-end">{emp.nationalId || "—"}</div>
                  <div className="text-muted-foreground">{tf("hireDate")}</div><div dir="ltr" className="rtl:text-end">{formatDate(emp.hireDate, locale) || "—"}</div>
                </div>
              </div>
            </CardContent>
          )}
        </Card>
      </div>
    </>
  );
}
