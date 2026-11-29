import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { get, put } from "@vercel/blob";
import raw from "../data/events.json";
import { buildSyncItems, calendarZone, syncFeedPath, syncPath } from "../src/calendarSync";
import { normalizeEvents } from "../src/data";
import { occurrenceKey } from "../src/occurrences";
import { emptyEntry } from "../src/storage";
import sync from "../api/calendar/sync";
import feed from "../api/calendar/feed";

vi.mock("@vercel/blob", () => ({ get: vi.fn(), put: vi.fn() }));
const events = normalizeEvents(raw);
const collect = events.find(({ id }) => id === "r-sunday")!;
const urban = events.find(({ id }) => id === "urban")!;
const [first, second] = collect.occurrences!;
const start = "2027-01-02T12:00:00+08:00";
const payment = { id: "balance", type: "payment_due" as const, at: start, timeZone: "Asia/Hong_Kong", label: "Balance", source: "Organizer reference", verified: false };
const unpublished = { ...payment, id: "speculative-payment" };
const urbanWithPayment = { ...urban, vendor_milestones: [...urban.vendor_milestones!, payment, unpublished] };

it("builds unique stable IDs, an exclusive date range, and known deadlines and payments", () => {
  const entries = { [collect.id]: { ...emptyEntry, going: true, weekends: [occurrenceKey(second)] } };
  const items = buildSyncItems([collect, urbanWithPayment], entries, { urban: [payment] });
  expect(items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: `going:r-sunday:${occurrenceKey(second)}`, type: "going", allDay: true, start: "2027-01-17", end: "2027-01-18" }),
    expect.objectContaining({ type: "deadline", start: "2026-12-20", end: "2026-12-21", allDay: true }),
    expect.objectContaining({ id: "payment:urban:balance", type: "payment", start, end: start, allDay: false }),
  ]));
  expect(items).toHaveLength(3);
  expect(buildSyncItems([urbanWithPayment, collect], entries, { urban: [payment] })).toEqual(items);
  const moved = { ...collect, occurrences: [first] };
  expect(buildSyncItems([moved, urban], entries)).toHaveLength(1);
  expect(buildSyncItems([collect], { [collect.id]: { ...emptyEntry, going: true } })).toHaveLength(2);
  expect(buildSyncItems([collect], {})).toEqual([]);
});

describe("Node calendar routes", () => {
  let secret: string;
  let saved: string | undefined;
  const origin = "https://planner.grailfoxtcg.com";
  function request(path = syncPath, method = "GET", body?: unknown, authenticated = true) {
    return new Request(origin + path, {
      method,
      headers: { ...(authenticated ? { Authorization: `Bearer ${secret}` } : {}), "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  const items = buildSyncItems([collect, urbanWithPayment], { [collect.id]: { ...emptyEntry, going: true, weekends: [occurrenceKey(first)] } }, { urban: [payment] });
  const input = { version: 1, timeZone: calendarZone, items };
  beforeEach(() => {
    saved = undefined;
    secret = randomUUID();
    vi.stubEnv("CALENDAR_SYNC_TOKEN", secret);
    vi.mocked(put).mockReset().mockImplementation(async (_path, body) => { saved = String(body); return {} as never; });
    vi.mocked(get).mockReset().mockImplementation(async () => saved
      ? { statusCode: 200, stream: new Response(saved).body } as never : null);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("rejects unauthenticated reads and writes on both routes before touching storage", async () => {
    for (const response of [
      await sync.fetch(request(syncPath, "GET", undefined, false)),
      await sync.fetch(request(syncPath, "PUT", input, false)),
      await sync.fetch(request(syncPath + "?token=" + secret, "GET", undefined, false)),
      await feed.fetch(request(syncFeedPath, "GET", undefined, false)),
    ]) {
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
      expect(await response.json()).toEqual({ error: "Unauthorized" });
    }
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("persists a private full snapshot, removes absent IDs, and excludes extra private fields", async () => {
    const before = await sync.fetch(request());
    expect(await before.json()).toEqual({ version: 1, timeZone: calendarZone, updatedAt: null, items: [] });
    const response = await sync.fetch(request(syncPath, "PUT", {
      ...input, availability: { reason: "Private dispatch note" }, items: items.map((item) => ({ ...item, privateReason: "Private dispatch note" })),
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ count: 3 });
    expect(get).toHaveBeenCalledWith("calendar-sync/snapshot-v1.json", { access: "private", useCache: false });
    expect(put).toHaveBeenCalledWith("calendar-sync/snapshot-v1.json", expect.any(String), expect.objectContaining({ access: "private", allowOverwrite: true }));
    expect(saved).not.toMatch(/Private dispatch note|privateReason|availability/);
    const full = await sync.fetch(request());
    expect(full.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await full.json()).toMatchObject({ items });
    await sync.fetch(request(syncPath, "PUT", { ...input, items: [] }));
    expect(await (await sync.fetch(request())).json()).toMatchObject({ items: [], updatedAt: expect.any(String) });
  });

  it("accepts query authorization only on the feed and formats stable UIDs and UTC instants", async () => {
    await sync.fetch(request(syncPath, "PUT", input));
    const response = await feed.fetch(request(syncFeedPath + "?token=" + encodeURIComponent(secret), "GET", undefined, false));
    expect(response.headers.get("Content-Type")).toContain("text/calendar");
    const text = await response.text();
    expect(text).toContain("UID:going:r-sunday:2027-01-03/2027-01-03@planner.grailfoxtcg.com");
    expect(text).toContain("DTEND;VALUE=DATE:20270104");
    expect(text).toContain("DTSTART:20270102T040000Z");
    expect(text).not.toContain(secret);
    expect(await (await feed.fetch(request(syncFeedPath))).text()).toBe(text);
  });

  it("returns retryable storage errors and rejects invalid snapshots, duplicates and methods", async () => {
    expect((await sync.fetch(request(syncPath, "PUT", { ...input, items: [items[0], items[0]] }))).status).toBe(400);
    expect((await sync.fetch(request(syncPath, "PUT", { ...input, items: [{ ...items[0], url: "https://example.test/event/id" }] }))).status).toBe(400);
    expect((await sync.fetch(request(syncPath, "PUT", { ...input, items: [{ ...items[0], start: "2027-02-30" }] }))).status).toBe(400);
    expect((await sync.fetch(request(syncPath, "DELETE"))).status).toBe(405);
    vi.mocked(put).mockRejectedValueOnce(new Error("provider failure"));
    expect((await sync.fetch(request(syncPath, "PUT", input))).status).toBe(503);
    vi.mocked(get).mockRejectedValueOnce(new Error("provider failure"));
    expect((await feed.fetch(request(syncFeedPath))).status).toBe(503);
  });
});
