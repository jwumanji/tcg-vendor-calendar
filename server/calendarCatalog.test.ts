import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localCatalogResponse } from "./localCalendarCatalog.ts";
import catalog from "../api/calendar/catalog.ts";
import fixture from "../tests/fixtures/dashboard-catalogue.json";
import { canonical, publishCatalog } from "./catalog/release.ts";

let dir: string, credential: string, syncCredential: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lantern-catalog-api-"));
  credential = randomUUID();
  syncCredential = randomUUID();
  vi.stubEnv("TCG_CATALOG_STATE_DIR", dir);
  vi.stubEnv("TCG_CATALOG_READ_TOKEN", credential);
  vi.stubEnv("CALENDAR_SYNC_TOKEN", syncCredential);
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", randomUUID());
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function get(options: { method?: string; auth?: string | null; condition?: string; query?: string } = {}) {
  const headers = new Headers();
  if (options.auth !== null) headers.set("Authorization", options.auth ?? "Bearer " + credential);
  if (options.condition) headers.set("If-None-Match", options.condition);
  return catalog.fetch(new Request("file:///api/calendar/catalog" + (options.query ?? ""), { headers, method: options.method }));
}

it("requires a distinct server-side Bearer credential for every read, including conditional reads", async () => {
  const published = await publishCatalog([]);
  for (const auth of [null, "Bearer " + syncCredential, "Bearer " + process.env.BLOB_READ_WRITE_TOKEN,
    "Basic " + credential, "Bearer " + randomUUID()]) {
    const res = await get({ auth, condition: '"' + published.digest + '"', query: "?token=" + credential });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.has("ETag")).toBe(false);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  }
  vi.stubEnv("TCG_CATALOG_READ_TOKEN", syncCredential);
  expect((await get({ auth: "Bearer " + syncCredential })).status).toBe(401);
  vi.stubEnv("TCG_CATALOG_READ_TOKEN", undefined);
  expect((await get()).status).toBe(401);
});

it.each(["TCG_CATALOG_READ_TOKEN", "CALENDAR_SYNC_TOKEN"])("denies catalogue reads when %s reuses the Blob credential", async name => {
  await publishCatalog([]);
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", process.env[name]);
  expect((await get({ condition: "*" })).status).toBe(401);
});

it("logs fixed configuration reasons without reflecting credentials or consulting storage", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("TCG_CATALOG_STORE", undefined);
    expect((await get()).status).toBe(503);
    vi.stubEnv("TCG_CATALOG_STORE", "blob");
    vi.stubEnv("TCG_CATALOG_BLOB_TOKEN", undefined);
    expect((await get()).status).toBe(503);
    vi.stubEnv("TCG_CATALOG_BLOB_TOKEN", process.env.BLOB_READ_WRITE_TOKEN);
    expect((await get()).status).toBe(401);
    expect(log.mock.calls).toEqual([["CATALOG_HOSTED_STORE_REQUIRED"], ["CATALOG_BLOB_CREDENTIAL_MISSING"],
      ["CATALOG_CREDENTIAL_COLLISION"]]);
  } finally { log.mockRestore(); }
});

it("rejects every authenticated non-GET, distinguishes unpublished from deliberately empty, and honors ETags", async () => {
  const before = await get({ condition: "*" });
  expect(before.status).toBe(503);
  expect(before.headers.has("ETag")).toBe(false);
  for (const method of ["PUT", "POST", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    const res = await get({ method });
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("GET");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  }
  const empty = await publishCatalog([]);
  const first = await get();
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({ complete: true, revision: 1, editionCount: 0, occurrenceCount: 0, editions: [] });
  const etag = first.headers.get("ETag")!;
  expect(etag).toBe('"' + empty.digest + '"');
  for (const condition of [etag, "*", 'W/"other", W/' + etag]) {
    const res = await get({ condition });
    expect(res.status).toBe(304);
    expect(res.headers.get("ETag")).toBe(etag);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await res.text()).toBe("");
  }
  const next = await publishCatalog(fixture);
  const res = await get({ condition: etag });
  expect(res.status).toBe(200);
  expect(res.headers.get("ETag")).toBe('"' + next.digest + '"');
  expect(res.headers.get("Vary")).toBe("Authorization");
  expect(await res.text()).toBe(canonical(next));
  expect(await (await get()).text()).toBe(canonical(next));
});

it("rejects bad counts, wrong source, unexpected fields, digest errors and truncation even for conditional GET", async () => {
  const release = await publishCatalog(fixture);
  const { digest, ...unsigned } = release;
  const pointerPath = join(dir, "current.json");
  const pointer = JSON.parse(await readFile(pointerPath, "utf8"));
  const file = join(dir, pointer.generation, "catalog.json");
  const [first, ...rest] = unsigned.editions;
  const [occurrence] = first.occurrences;
  // Even correctly rehashed invalid content must not become readable.
  for (const body of [
    { ...unsigned, occurrenceCount: 0 }, { ...unsigned, editionCount: 100 }, { ...unsigned, complete: false },
    { ...unsigned, revision: 0 }, { ...unsigned, version: 2 }, { ...unsigned, sourceKey: "another-catalogue" },
    { ...unsigned, contact: "CANARY envelope" },
    { ...unsigned, editions: [{ ...first, budget: "CANARY edition" }, ...rest] },
    { ...unsigned, editions: [{ ...first, occurrences: [{ ...occurrence, notes: "CANARY occurrence" }] }, ...rest] },
  ]) {
    const forged = createHash("sha256").update(canonical(body)).digest("hex");
    await writeFile(file, canonical({ ...body, digest: forged }));
    await writeFile(pointerPath, JSON.stringify({ ...pointer, digest: forged }));
    const res = await get({ condition: "*" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Catalogue unavailable" });
    expect(res.headers.has("ETag")).toBe(false);
  }
  await writeFile(pointerPath, JSON.stringify(pointer));
  for (const bytes of [canonical({ ...unsigned, digest: digest.toUpperCase() }), canonical(release).slice(0, -12)]) {
    await writeFile(file, bytes);
    expect((await get({ condition: '"' + digest + '"' })).status).toBe(503);
  }
  await rm(file);
  expect((await get()).status).toBe(503);
  await writeFile(pointerPath, "{");
  expect((await get()).status).toBe(503);
});

it("routes only the local catalogue and forwards authentication and conditional reads", async () => {
  const release = await publishCatalog(fixture);
  const headers = { authorization: "Bearer " + credential };
  const route = "/api/calendar/catalog";
  expect((await localCatalogResponse("/current.json", "GET", headers)).status).toBe(404);
  expect((await localCatalogResponse(route, "GET", {})).status).toBe(401);
  expect((await localCatalogResponse(route, "PUT", headers)).status).toBe(405);
  const response = await localCatalogResponse(route, "GET", headers);
  expect(await response.json()).toEqual(release);
  const cached = await localCatalogResponse(route, "GET", { ...headers, "if-none-match": response.headers.get("etag")! });
  expect(cached.status).toBe(304);
  expect(cached.headers.get("vary")).toBe("Authorization");
});
