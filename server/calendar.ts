import { createHash, timingSafeEqual } from "node:crypto";
import { BlobPreconditionFailedError, get, head, put } from "@vercel/blob";
import { calendarOrigin, calendarZone, syncTypes, type SyncItem, type SyncSnapshot } from "../src/calendarSync.js";
import { validDate } from "../src/dates.js";
import { escapeICS, foldLine, icsInstant } from "../src/ics.js";
import { parseOccurrenceKey, weekendQuery } from "../src/occurrences.js";

const blobPath = "calendar-sync/snapshot-v1.json";
const MAX_BYTES = 512 * 1024;
const MAX_ITEMS = 1500;
const headers = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
const json = (value: unknown, status = 200, extra?: HeadersInit) =>
  Response.json(value, { status, headers: { ...headers, ...extra } });

function authorised(request: Request, feed: boolean) {
  const secret = process.env.CALENDAR_SYNC_TOKEN;
  if (!secret) return false;
  const fromHeader = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1];
  const token = fromHeader ?? (feed ? new URL(request.url).searchParams.get("token") : null);
  if (!token || token.length > 1024) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(token), digest(secret));
}

function validateItem(value: unknown): SyncItem {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid item");
  const row = value as Partial<SyncItem>;
  const { id, type, title, start, end, allDay, url } = row;
  if (!type || !syncTypes.includes(type) || typeof id !== "string" || !id.startsWith(type + ":") ||
      id.length > 300 || !/^[A-Za-z0-9%._!~*'():/\-]+$/.test(id) || typeof title !== "string" || !title.trim() ||
      title.length > 300 || typeof allDay !== "boolean" || typeof url !== "string" || url.length > 400 ||
      !url.startsWith(calendarOrigin + "/event/")) {
    throw new Error("Invalid item");
  }
  const [eventId, ...query] = url.slice((calendarOrigin + "/event/").length).split("?");
  const prefix = `${type}:${eventId}:`;
  const key = id.slice(prefix.length);
  const segment = /^[a-z0-9%._!~*'()\-]+$/i;
  if (!segment.test(eventId) || !id.startsWith(prefix)) throw new Error("Invalid event identity");
  if (type === "going") {
    const range = parseOccurrenceKey(key);
    if (!allDay || !range || start !== range.start_date || !validDate(end) ||
        Date.parse(end) - Date.parse(range.end_date) !== 86_400_000 ||
        query.length && "?" + query.join("?") !== weekendQuery(key)) throw new Error("Invalid weekend identity");
  } else if (query.length || !segment.test(key)) throw new Error("Invalid booking identity");
  const instant = (date: unknown): date is string => typeof date === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(date) &&
    validDate(date.slice(0, 10)) && Number.isFinite(Date.parse(date));
  if (allDay ? !validDate(start) || !validDate(end) || end <= start
    : !instant(start) || !instant(end) || Date.parse(end) < Date.parse(start)) throw new Error("Invalid item dates");
  return { id, type, title, start: start!, end: end!, allDay, url };
}

export function validateSyncItems(value: unknown): SyncItem[] {
  if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1 ||
      !("timeZone" in value) || value.timeZone !== calendarZone ||
      !("items" in value) || !Array.isArray(value.items) || value.items.length > MAX_ITEMS) throw new Error("Invalid snapshot");
  const items = value.items.map(validateItem);
  if (new Set(items.map(({ id }) => id)).size !== items.length) throw new Error("Duplicate item ID");
  return items;
}

export function syncCalendarIcs(snapshot: SyncSnapshot) {
  const stamp = icsInstant(new Date(snapshot.updatedAt ?? 0));
  const date = (value: string) => value.replaceAll("-", "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Holo Vault//GrailFox Planner Sync//EN",
    "CALSCALE:GREGORIAN", "X-WR-TIMEZONE:Asia/Ho_Chi_Minh"];
  for (const item of snapshot.items) {
    lines.push("BEGIN:VEVENT", `UID:${item.id}@planner.grailfoxtcg.com`, `DTSTAMP:${stamp}`);
    if (item.allDay) lines.push(`DTSTART;VALUE=DATE:${date(item.start)}`, `DTEND;VALUE=DATE:${date(item.end)}`);
    else {
      lines.push(`DTSTART:${icsInstant(new Date(item.start))}`);
      if (Date.parse(item.end) > Date.parse(item.start)) lines.push(`DTEND:${icsInstant(new Date(item.end))}`);
    }
    lines.push(`SUMMARY:${escapeICS(item.title)}`, `URL:${escapeICS(item.url)}`, "END:VEVENT");
  }
  return [...lines, "END:VCALENDAR"].map(foldLine).join("\r\n") + "\r\n";
}

async function loadSnapshot(): Promise<{ snapshot: SyncSnapshot; etag?: string }> {
  const blob = await get(blobPath, { access: "private", useCache: false });
  if (!blob) return { snapshot: { version: 1, timeZone: calendarZone, updatedAt: null, items: [] } };
  if (blob.statusCode !== 200) throw new Error("Storage read failed");
  return { snapshot: await new Response(blob.stream).json(), etag: blob.blob.etag };
}

const changed = () => json({ error: "Calendar snapshot changed" }, 412);

export async function handleCalendar(request: Request, feed = false): Promise<Response> {
  if (!authorised(request, feed)) return json({ error: "Unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
  const allowed = feed ? "GET" : "GET, PUT";
  if (request.method !== "GET" && (feed || request.method !== "PUT")) {
    return json({ error: "Method not allowed" }, 405, { Allow: allowed });
  }
  if (request.method === "PUT") {
    if (Number(request.headers.get("content-length")) > MAX_BYTES) return json({ error: "Snapshot too large" }, 413);
    let items: SyncItem[];
    try {
      const body = await request.arrayBuffer();
      if (body.byteLength > MAX_BYTES) return json({ error: "Snapshot too large" }, 413);
      items = validateSyncItems(JSON.parse(new TextDecoder().decode(body)));
    } catch {
      return json({ error: "Invalid calendar snapshot" }, 400);
    }
    const snapshot: SyncSnapshot = { version: 1, timeZone: calendarZone, updatedAt: new Date().toISOString(), items };
    const ifMatch = request.headers.get("if-match") ?? undefined;
    const create = request.headers.get("if-none-match") === "*";
    try {
      const blob = await put(blobPath, JSON.stringify(snapshot), {
        access: "private", allowOverwrite: !create, addRandomSuffix: false, ifMatch,
        contentType: "application/json", cacheControlMaxAge: 60,
      });
      return json({ updatedAt: snapshot.updatedAt, count: items.length }, 200, { ETag: blob.etag });
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError ||
          (create && await head(blobPath).catch(() => null))) return changed();
      return json({ error: "Calendar storage unavailable" }, 503);
    }
  }
  try {
    const { snapshot, etag } = await loadSnapshot();
    return feed ? new Response(syncCalendarIcs(snapshot), {
      headers: { ...headers, "Content-Type": "text/calendar; charset=utf-8" },
    }) : json(snapshot, 200, etag ? { ETag: etag } : undefined);
  } catch {
    return json({ error: "Calendar storage unavailable" }, 503);
  }
}
