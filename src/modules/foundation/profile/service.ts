import { z } from "zod";
import { prisma } from "@/lib/prisma";
import type { AppSession } from "@/core/auth/session";
import { buildStorageKey, storage } from "@/core/attachments/storage";
import { zOptStr } from "../_shared/crud";

export const MARITAL_STATUSES = ["SINGLE", "MARRIED", "DIVORCED", "WIDOWED"] as const;
const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp"];
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

/**
 * What an employee may change about themselves. Everything else on the employee record
 * (name, ID number, job, bank details…) stays with HR.
 */
export const personalInfoSchema = z.object({
  phone: zOptStr(30),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().or(z.literal("")).transform((v) => (v ? v : null)),
  maritalStatus: z.enum(MARITAL_STATUSES).nullable().optional().or(z.literal("")).transform((v) => (v ? v : null)),
  addressAr: zOptStr(300),
  addressEn: zOptStr(300),
  emergencyContactName: zOptStr(120),
  emergencyContactPhone: zOptStr(30),
});
export type PersonalInfoInput = z.infer<typeof personalInfoSchema>;

const employeeSelect = {
  id: true, code: true, firstNameAr: true, lastNameAr: true, firstNameEn: true, lastNameEn: true,
  jobTitleAr: true, jobTitleEn: true, department: true, nationalId: true, hireDate: true,
  phone: true, dateOfBirth: true, maritalStatus: true, addressAr: true, addressEn: true,
  emergencyContactName: true, emergencyContactPhone: true,
} as const;

/** The signed-in user's own profile: their photo and, when linked, their employee record in the active company. */
export async function getMyProfile(session: AppSession) {
  const [user, employee] = await Promise.all([
    prisma.user.findUnique({ where: { id: session.userId }, select: { photoKey: true } }),
    prisma.employee.findFirst({ where: { companyId: session.companyId, userId: session.userId }, select: employeeSelect }),
  ]);
  return { photoUrl: photoUrlFor(user?.photoKey ?? null), employee };
}

/** The key changes with every upload, so a slice of it makes the browser fetch the new picture. */
export function photoUrlFor(photoKey: string | null) {
  return photoKey ? `/api/profile-photo?v=${encodeURIComponent(photoKey.slice(-16))}` : null;
}

export async function savePersonalInfo(session: AppSession, input: PersonalInfoInput) {
  const employee = await prisma.employee.findFirst({ where: { companyId: session.companyId, userId: session.userId }, select: { id: true } });
  if (!employee) throw new Error("NO_EMPLOYEE_RECORD");
  await prisma.employee.update({
    where: { id: employee.id },
    data: { ...input, dateOfBirth: input.dateOfBirth ? new Date(input.dateOfBirth) : null, updatedById: session.userId },
  });
  return true;
}

/** Sets or, with no file, removes the signed-in user's photo. */
export async function savePhoto(session: AppSession, file: File | null) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: session.userId }, select: { id: true, photoKey: true } });
  if (!file) {
    await prisma.user.update({ where: { id: user.id }, data: { photoKey: null } });
    if (user.photoKey) await storage.remove(user.photoKey);
    return { photoUrl: null };
  }
  if (!PHOTO_TYPES.includes(file.type) || file.size > MAX_PHOTO_BYTES) throw new Error("INVALID_FILE");
  const key = buildStorageKey(session.companyId, "user-photo", file.name);
  await storage.put(key, Buffer.from(await file.arrayBuffer()), file.type);
  await prisma.user.update({ where: { id: user.id }, data: { photoKey: key } });
  if (user.photoKey) await storage.remove(user.photoKey);
  return { photoUrl: photoUrlFor(key) };
}

/** Bytes of the signed-in user's own photo, or null. */
export async function readMyPhoto(session: AppSession) {
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { photoKey: true } });
  if (!user?.photoKey) return null;
  const key = user.photoKey;
  const mime = key.endsWith(".png") ? "image/png" : key.endsWith(".webp") ? "image/webp" : "image/jpeg";
  return { data: await storage.get(key), mime };
}
