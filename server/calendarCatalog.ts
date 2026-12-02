import { createHash, timingSafeEqual } from "node:crypto";
import { canonical, readCatalog } from "./catalog/release.ts";
import type { StoreName } from "./catalog/store.ts";

const headers = {
  "Cache-Control": "private, no-store",
  "Vary": "Authorization",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function authorised(request: Pick<Request, "headers">) {
  const secret = process.env.TCG_CATALOG_READ_TOKEN;
  const supplied = request.headers.get("authorization")?.match(/^Bearer ([^\s,]+)$/i)?.[1];
  if (!secret || !supplied || supplied.length > 1024) return false;
  const hash = (value: string) => createHash("sha256").update(value).digest();
  const expected = hash(secret);
  const sync = process.env.CALENDAR_SYNC_TOKEN;
  if (sync && timingSafeEqual(expected, hash(sync))) return false;
  return timingSafeEqual(expected, hash(supplied));
}

export async function handleCalendarCatalog(request: Pick<Request, "method" | "headers">, store?: StoreName): Promise<Response> {
  if (!authorised(request)) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers: { ...headers, "WWW-Authenticate": "Bearer" } });
  }
  if (request.method !== "GET") {
    return Response.json({ error: "Method not allowed" }, { status: 405, headers: { ...headers, Allow: "GET" } });
  }
  try {
    const release = await readCatalog(store);
    if (release) {
      const ETag = '"' + release.digest + '"';
      const condition = request.headers.get("if-none-match");
      if (condition === "*" || condition?.split(",").some(tag => tag.trim().replace(/^W\//, "") === ETag)) {
        return new Response(null, { status: 304, headers: { ...headers, ETag } });
      }
      return new Response(canonical(release), { headers: { ...headers, ETag, "Content-Type": "application/json; charset=utf-8" } });
    }
  } catch {
    // The reader receives the same response for missing, incomplete and corrupt storage.
  }
  return Response.json({ error: "Catalogue unavailable" }, { status: 503, headers });
}
