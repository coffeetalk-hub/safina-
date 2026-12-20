"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Loader2, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { useActionError } from "@/lib/action-errors";
import { savePhotoAction } from "@/modules/foundation/profile/actions";

const MAX_BYTES = 2 * 1024 * 1024;

/** The user's picture with upload and remove. The header avatar follows after the refresh. */
export function ProfilePhoto({ name, photoUrl }: { name: string; photoUrl: string | null }) {
  const t = useTranslations("foundation.profile");
  const tc = useTranslations("common");
  const toast = useToast();
  const errorText = useActionError();
  const router = useRouter();
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [loading, setLoading] = React.useState(false);

  const save = async (file: File | null) => {
    if (file && file.size > MAX_BYTES) {
      toast.error(t("photoTooLarge"));
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    setLoading(true);
    const fd = new FormData();
    if (file) fd.set("file", file);
    const res = await savePhotoAction(fd).catch(() => ({ ok: false as const, error: "UNKNOWN" }));
    setLoading(false);
    if (fileRef.current) fileRef.current.value = "";
    if (res.ok) {
      toast.success(tc("saved"));
      router.refresh();
    } else toast.error(errorText(res));
  };

  return (
    <div className="flex flex-wrap items-center gap-4">
      <Avatar name={name} src={photoUrl} className="size-20 text-xl" />
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => e.target.files?.[0] && save(e.target.files[0])} data-testid="photo-input" />
          <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => fileRef.current?.click()}>
            {loading ? <Loader2 className="animate-spin" /> : <Upload />} {t(photoUrl ? "changePhoto" : "uploadPhoto")}
          </Button>
          {photoUrl && (
            <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => save(null)}>
              <Trash2 className="text-destructive" /> {t("removePhoto")}
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{t("photoHint")}</p>
      </div>
    </div>
  );
}
