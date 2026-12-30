"use server";

import { runAction } from "@/core/action";
import { departments, departmentSchema } from "./service";

export async function saveDepartment(input: unknown) {
  const isEdit = Boolean((input as { id?: string })?.id);
  return runAction({ permission: `foundation.department:${isEdit ? "edit" : "create"}`, schema: departmentSchema }, input, (data, s) => departments.save(s, data));
}
export async function removeDepartment(id: string) {
  return runAction({ permission: "foundation.department:delete" }, null, (_d, s) => departments.remove(s, id));
}
