import { getCloudflareContext } from "@opennextjs/cloudflare";
import { setFavorite, authorizeWrite, type LibraryEnv } from "@/lib/library";
import { authorizeResponse } from "@/lib/auth";

export const dynamic = "force-dynamic";

// POST { userId, secret, favorited? } → { ok, favorited } - sets this user's
// favorite, or toggles it when `favorited` is not sent.
export async function POST(request: Request, ctx: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await ctx.params;
  let body: { userId?: unknown; secret?: unknown; favorited?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Bad request." }, { status: 400 });
  }
  const userId = typeof body.userId === "string" ? body.userId : "";
  const secret = typeof body.secret === "string" ? body.secret : "";
  const want = typeof body.favorited === "boolean" ? body.favorited : undefined;
  if (!userId) return Response.json({ ok: false, error: "Missing user." }, { status: 400 });
  let env: LibraryEnv = {};
  try {
    env = getCloudflareContext().env as unknown as LibraryEnv;
  } catch {
    /* not in the Cloudflare runtime */
  }
  const denied = authorizeResponse(await authorizeWrite(env, userId, secret));
  if (denied) return denied;
  const result = await setFavorite(env, userId, slug, want);
  return Response.json({ ok: true, ...result });
}
