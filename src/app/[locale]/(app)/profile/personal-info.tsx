"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { useActionError } from "@/lib/action-errors";
import { savePersonalInfoAction } from "@/modules/foundation/profile/actions";

export type PersonalInfo = {
  phone: string;
  dateOfBirth: string;
  maritalStatus: string;
  addressAr: string;
  addressEn: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
};

/** The part of their employee record a person keeps up to date themselves. */
export function PersonalInfoForm({ initial, maritalStatuses }: { initial: PersonalInfo; maritalStatuses: { value: string; label: string }[] }) {
  const t = useTranslations("foundation.profile");
  const tf = useTranslations("fields");
  const tc = useTranslations("common");
  const toast = useToast();
  const errorText = useActionError();
  const router = useRouter();
  const [v, setV] = React.useState(initial);
  const [loading, setLoading] = React.useState(false);
  const set = (k: keyof PersonalInfo) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV((p) => ({ ...p, [k]: e.target.value }));

  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setLoading(true);
        const res = await savePersonalInfoAction(v).catch(() => ({ ok: false as const, error: "UNKNOWN" }));
        setLoading(false);
        if (res.ok) {
          toast.success(tc("saved"));
          router.refresh();
        } else toast.error(errorText(res));
      }}
    >
      <div className="space-y-1">
        <Label htmlFor="pi-phone">{tf("mobile")}</Label>
        <Input id="pi-phone" type="tel" dir="ltr" value={v.phone} onChange={set("phone")} maxLength={30} autoComplete="tel" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="pi-dob">{tf("dateOfBirth")}</Label>
        <Input id="pi-dob" type="date" dir="ltr" value={v.dateOfBirth} onChange={set("dateOfBirth")} max={new Date().toISOString().slice(0, 10)} />
      </div>
      <div className="space-y-1">
        <Label>{t("maritalStatus")}</Label>
        <Select value={v.maritalStatus || "__none"} onValueChange={(x) => setV((p) => ({ ...p, maritalStatus: x === "__none" ? "" : x }))}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__none">—</SelectItem>
            {maritalStatuses.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="max-sm:hidden" />
      <div className="space-y-1">
        <Label htmlFor="pi-address-ar">{tf("addressAr")}</Label>
        <Textarea id="pi-address-ar" dir="rtl" rows={2} value={v.addressAr} onChange={set("addressAr")} maxLength={300} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="pi-address-en">{tf("addressEn")}</Label>
        <Textarea id="pi-address-en" dir="ltr" rows={2} value={v.addressEn} onChange={set("addressEn")} maxLength={300} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="pi-ec-name">{t("emergencyContactName")}</Label>
        <Input id="pi-ec-name" value={v.emergencyContactName} onChange={set("emergencyContactName")} maxLength={120} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="pi-ec-phone">{t("emergencyContactPhone")}</Label>
        <Input id="pi-ec-phone" type="tel" dir="ltr" value={v.emergencyContactPhone} onChange={set("emergencyContactPhone")} maxLength={30} />
      </div>
      <div className="sm:col-span-2">
        <Button type="submit" disabled={loading}>
          {loading && <Loader2 className="animate-spin" />} {tc("save")}
        </Button>
      </div>
    </form>
  );
}
