"use server";

import { runAction } from "@/core/action";
import { personalInfoSchema, savePersonalInfo, savePhoto } from "./service";

/** No permission key: both actions only ever touch the signed-in user's own record. */
export async function savePersonalInfoAction(input: unknown) {
  return runAction({ schema: personalInfoSchema }, input, (d, s) => savePersonalInfo(s, d));
}

export async function savePhotoAction(formData: FormData) {
  const file = formData.get("file");
  return runAction({}, null, (_d, s) => savePhoto(s, file instanceof File && file.size > 0 ? file : null));
}
