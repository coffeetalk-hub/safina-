import { getSession } from "@/core/auth/session";
import { readMyPhoto } from "@/modules/foundation/profile/service";

/** The signed-in user's own photo. */
export async function GET() {
  const session = await getSession();
  if (!session) return new Response("Unauthorized", { status: 401 });
  const photo = await readMyPhoto(session).catch(() => null);
  if (!photo) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(photo.data), { headers: { "Content-Type": photo.mime, "Cache-Control": "private, max-age=300" } });
}
