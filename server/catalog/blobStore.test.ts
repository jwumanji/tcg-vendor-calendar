import { spawnSync } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BlobPreconditionFailedError, get, list, put } from "@vercel/blob";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import catalog from "../../api/calendar/catalog.ts";
import { localCatalogResponse } from "../localCalendarCatalog.ts";
import { canonical, publishCatalog, readCatalog, recoverFirstActivation } from "./release.ts";
import { sha256 } from "./generation.ts";

vi.mock("@vercel/blob", async (load) => ({
  ...await load<typeof import("@vercel/blob")>(), get: vi.fn(), list: vi.fn(), put: vi.fn(),
}));

const objects = new Map<string, { text: string; etag: string }>();
const current = "calendar-catalog/v1/current.json";
const initialization = "calendar-catalog/v1/initialization.json";
const generations = "calendar-catalog/v1/generations/";
const scene = { id: "aster-folio", name: "Aster Folio Fair", date_status: "confirmed",
  start_date: "2034-02-18", end_date: "2034-02-19", outreach: "private fixture note" };
const privateUrl = "file:///private/fictional-blob";
let temp: string, credential: string, providerCredential: string;
let beforeWrite: ((path: string) => Promise<void>) | undefined;
let afterWrite: ((path: string) => void) | undefined;

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "folio-blob-"));
  credential = randomUUID();
  providerCredential = randomUUID();
  vi.stubEnv("TCG_CATALOG_STATE_DIR", join(temp, "first-writer"));
  vi.stubEnv("TCG_CATALOG_STORE", "blob");
  vi.stubEnv("TCG_CATALOG_BLOB_TOKEN", providerCredential);
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", randomUUID());
  vi.stubEnv("TCG_CATALOG_READ_TOKEN", credential);
  vi.stubEnv("CALENDAR_SYNC_TOKEN", randomUUID());
  beforeWrite = undefined;
  afterWrite = undefined;
  objects.clear();
  const metadata = { contentDisposition: "", contentType: "application/json", url: privateUrl, downloadUrl: privateUrl };
  vi.mocked(list).mockReset().mockImplementation(async options => {
    expect(options?.token).toBe(providerCredential);
    expect(options?.prefix).toBe(options?.limit ? "calendar-catalog/v1/" : generations);
    const keys = [...objects.keys()].filter(path => path.startsWith(options!.prefix!));
    const blobs = keys.slice(0, options?.limit ?? keys.length).map(pathname => ({
      ...metadata, pathname, etag: objects.get(pathname)!.etag, size: objects.get(pathname)!.text.length,
      uploadedAt: new Date("2034-02-01"),
    }));
    return { blobs, hasMore: keys.length > blobs.length, folders: [] };
  });
  vi.mocked(get).mockReset().mockImplementation(async (path, options) => {
    expect(options).toMatchObject({ access: "private", token: providerCredential, useCache: path.startsWith(generations) });
    const entry = objects.get(path);
    if (!entry) return null;
    return {
      statusCode: 200, stream: new Response(entry.text).body!, headers: new Headers(),
      blob: { ...metadata, pathname: path, size: Buffer.byteLength(entry.text), etag: entry.etag,
        cacheControl: "private", uploadedAt: new Date("2034-02-01") },
    };
  });
  vi.mocked(put).mockReset().mockImplementation(async (path, body, options) => {
    expect(options).toMatchObject({ access: "private", token: providerCredential, addRandomSuffix: false, contentType: "application/json" });
    await beforeWrite?.(path);
    const stored = objects.get(path);
    if (options.ifMatch && options.ifMatch !== stored?.etag) throw new BlobPreconditionFailedError();
    if (stored && !options.allowOverwrite) throw new Error(privateUrl);
    const etag = '"' + randomUUID() + '"';
    objects.set(path, { text: String(body), etag });
    afterWrite?.(path);
    return { ...metadata, pathname: path, etag };
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(temp, { recursive: true, force: true });
});

function request(condition?: string, method = "GET", bearer = credential) {
  const headers = new Headers({ Authorization: "Bearer " + bearer });
  if (condition) headers.set("If-None-Match", condition);
  return catalog.fetch(new Request("file:///api/calendar/catalog", { method, headers }));
}

it("requires explicit Blob selection and its credential, and keeps the local server on disk", async () => {
  vi.stubEnv("TCG_CATALOG_STORE", undefined);
  const local = await publishCatalog([]);
  expect(await readCatalog()).toEqual(local);
  vi.stubEnv("TCG_CATALOG_STORE", "unknown");
  await expect(publishCatalog([])).rejects.toThrow(/local or blob/);
  expect((await request()).status).toBe(503);
  vi.stubEnv("TCG_CATALOG_STORE", "blob");
  vi.stubEnv("TCG_CATALOG_BLOB_TOKEN", undefined);
  await expect(publishCatalog([])).rejects.toThrow(/TCG_CATALOG_BLOB_TOKEN/);
  expect((await request()).status).toBe(503);
  const res = await localCatalogResponse("/api/calendar/catalog", "GET", { authorization: "Bearer " + credential });
  expect(await res.json()).toEqual(local);
  expect(get).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
});

it("honors the CLI store override and persists reviewed identities on local disk", async () => {
  const source = join(temp, "schedule.json");
  const resolutions = join(temp, "decisions.json");
  const log = join(temp, "cli.log");
  vi.stubEnv("TCG_CATALOG_BLOB_TOKEN", undefined);
  function cli(...args: string[]) {
    const fd = openSync(log, "w");
    try {
      const result = spawnSync(process.execPath, [resolve("scripts/publish-calendar-catalog.ts"), "--file", source, ...args],
        { stdio: ["ignore", fd, fd] });
      if (result.error) throw result.error;
      return { status: result.status, output: readFileSync(log, "utf8") };
    } finally { closeSync(fd); }
  }
  await writeFile(source, JSON.stringify([scene]));
  expect(cli("--dry-run").output).toContain("TCG_CATALOG_BLOB_TOKEN");
  expect(cli("--store", "unknown").status).toBe(1);
  expect(cli("--store", "blob", "--recover-first-activation").output).toContain("no publication inputs");
  expect(cli("--store", "local").status).toBe(0);
  const release = (await readCatalog("local"))!;
  const range = { ...scene, start_date: "2034-09-09", end_date: "2034-09-10" };
  const match = { editionId: scene.id, occurrenceId: release.editions[0].occurrences[0].id,
    startsOn: range.start_date, endsOn: range.end_date };
  const review = { baseDigest: release.digest, matches: [match] };
  await writeFile(source, JSON.stringify([range]));
  await writeFile(resolutions, JSON.stringify(review));
  expect(cli("--store", "local", "--resolutions", resolutions, "--dry-run").status).toBe(0);
  expect((await readCatalog("local"))?.digest).toBe(release.digest);
  expect(cli("--store", "local", "--resolutions", resolutions).status).toBe(0);
  const dir = join(temp, "first-writer");
  const pointer = JSON.parse(await readFile(join(dir, "current.json"), "utf8"));
  const record = await readFile(join(dir, pointer.generation, "review.json"), "utf8");
  expect(record).toBe(canonical(review));
  expect(pointer.reviewDigest).toBe(sha256(record));
});

it("authenticates before storage, previews without writes, and serves only the validated pointer's payload", async () => {
  expect((await request("*", "GET", process.env.CALENDAR_SYNC_TOKEN!)).status).toBe(401);
  expect((await request(undefined, "POST")).status).toBe(405);
  expect(get).not.toHaveBeenCalled();
  expect((await request("*")).status).toBe(503);
  const preview = await publishCatalog([scene], { dryRun: true });
  expect(preview.revision).toBe(1);
  expect(put).not.toHaveBeenCalled();
  expect(await readdir(temp)).toEqual([]);

  const release = await publishCatalog([scene]);
  const pointer = JSON.parse(objects.get(current)!.text);
  const { generation, ...metadata } = pointer;
  expect(generation).toBe(sha256(canonical(metadata)));
  const base = generations + generation + "/";
  const writes = vi.mocked(put).mock.calls;
  expect(writes.map(([path]) => path)).toEqual([initialization, base + "catalog.json", base + "ledger.json", initialization, current]);
  expect(writes.filter(([, , options]) => options.allowOverwrite).map(([path]) => path)).toEqual([initialization]);
  expect(writes[3][2].ifMatch).toBeTruthy();
  expect(objects.get(base + "catalog.json")!.text).toBe(canonical(release));
  expect(sha256(objects.get(base + "ledger.json")!.text)).toBe(pointer.ledgerDigest);

  vi.stubEnv("TCG_CATALOG_STATE_DIR", resolve(".")); // Blob reads need no usable local disk.
  vi.mocked(get).mockClear();
  const response = await request();
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(canonical(release));
  const etag = '"' + release.digest + '"';
  const cached = await request('W/' + etag);
  expect(cached.status).toBe(304);
  expect(await cached.text()).toBe("");
  for (const res of [response, cached]) {
    expect(res.headers.get("etag")).toBe(etag);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("vary")).toBe("Authorization");
    const headers = JSON.stringify(Object.fromEntries(res.headers));
    for (const privateValue of [privateUrl, credential, providerCredential]) expect(headers).not.toContain(privateValue);
  }
  expect(vi.mocked(get).mock.calls.map(([path]) => path)).toEqual([current, base + "catalog.json", current]);
});

it("uses the published ledger and retains only validated resolution fields in the private generation", async () => {
  const first = await publishCatalog([scene]);
  const firstPointer = objects.get(current)!;
  const moved = { ...scene, start_date: "2034-04-08", end_date: "2034-04-09" };
  const id = first.editions[0].occurrences[0].id;
  const match = { editionId: scene.id, occurrenceId: id, startsOn: moved.start_date, endsOn: moved.end_date };
  const review = { baseDigest: first.digest, matches: [{ ...match, privateMemo: "discard me" }] };
  vi.stubEnv("TCG_CATALOG_STATE_DIR", join(temp, "second-writer"));
  await expect(publishCatalog([moved])).rejects.toThrow(/Review required/);
  const next = await publishCatalog([moved], { review });
  expect(next.editions[0].occurrences[0].id).toBe(id);
  expect(put).toHaveBeenLastCalledWith(current, expect.any(String), expect.objectContaining({
    ifMatch: firstPointer.etag, allowOverwrite: true,
  }));
  const pointer = JSON.parse(objects.get(current)!.text);
  const record = objects.get(generations + pointer.generation + "/review.json")!;
  expect(JSON.parse(record.text)).toEqual({ baseDigest: first.digest, matches: [match] });
  expect(sha256(record.text)).toBe(pointer.reviewDigest);
  await expect(publishCatalog([moved], { review })).rejects.toThrow(/active digest/);
  expect(await (await request()).text()).toBe(canonical(next));
  expect(canonical(next)).not.toMatch(/discard me|private fixture note|baseDigest/);
  record.text = "{}";
  await expect(publishCatalog([moved])).rejects.toThrow(/validate/);
});

it.each(["first", "subsequent"])("rejects a competing %s publication that prepared from the same pointer", async phase => {
  if (phase === "subsequent") await publishCatalog([]);
  let winner;
  beforeWrite = async path => {
    if (phase === "first" ? !path.endsWith("/catalog.json") : path !== current) return;
    beforeWrite = undefined;
    await expect(publishCatalog([])).rejects.toThrow(/publication already running/);
    // A publisher on a different machine snapshots the same base and commits first.
    vi.stubEnv("TCG_CATALOG_STATE_DIR", join(temp, "second-writer"));
    winner = await publishCatalog([{ ...scene, name: "Wicker Deck Fair" }]);
  };
  await expect(publishCatalog([scene])).rejects.toThrow(/publication conflict/);
  expect(winner).toMatchObject({ revision: phase === "first" ? 1 : 2 });
  expect(await readCatalog()).toEqual(winner);
});

it.each(["creation", "replacement"])("recognizes a committed pointer %s after the reply is lost", async phase => {
  const first = phase === "replacement" ? await publishCatalog([scene]) : undefined;
  const moved = { ...scene, start_date: "2034-04-08", end_date: "2034-04-09" };
  const review = first && { baseDigest: first.digest, matches: [{ editionId: scene.id,
    occurrenceId: first.editions[0].occurrences[0].id, startsOn: moved.start_date, endsOn: moved.end_date }] };
  vi.mocked(put).mockClear();
  afterWrite = path => { if (path === current) throw new Error(privateUrl); };
  const applied = await publishCatalog([moved], { review });
  expect(applied.revision).toBe(first ? 2 : 1);
  expect(await readCatalog()).toEqual(applied);
  if (first) expect(applied.editions[0].occurrences[0].id).toBe(first.editions[0].occurrences[0].id);
  expect(vi.mocked(put).mock.calls.filter(([path]) => path === current)).toHaveLength(1);
});

it("can retry interrupted first-generation uploads while the store is still preparing", async () => {
  beforeWrite = async path => { if (path.endsWith("/ledger.json")) throw new Error(privateUrl); };
  await expect(publishCatalog([scene])).rejects.toThrow(/storage unavailable/);
  expect(objects.has(current)).toBe(false);
  expect((await request()).status).toBe(503);
  beforeWrite = undefined;
  const first = await publishCatalog([scene]);
  expect(first.revision).toBe(1);
  expect(await readCatalog()).toEqual(first);
  objects.delete(current);
  await expect(publishCatalog([scene])).rejects.toThrow(/Missing catalogue activation pointer/);
  expect(objects.has(current)).toBe(false);
});

it("retries a transient first pointer failure and rereads the pointer when a seal races a read", async () => {
  let attempts = 0;
  beforeWrite = async path => {
    if (path === current && ++attempts === 1) throw new Error(privateUrl);
  };
  const first = await publishCatalog([scene]);
  expect(attempts).toBe(2);
  vi.mocked(get).mockResolvedValueOnce(null); // First read of current preceded activation.
  expect(await readCatalog()).toEqual(first);
});

it("recovers the validated sealed generation exclusively after both pointer attempts fail", async () => {
  await expect(recoverFirstActivation()).rejects.toThrow(/sealed generation/);
  beforeWrite = async path => { if (path === current) throw new Error(privateUrl); };
  await expect(publishCatalog([scene])).rejects.toThrow(/storage unavailable/);
  expect(vi.mocked(put).mock.calls.filter(([path]) => path === current)).toHaveLength(2);
  beforeWrite = undefined;
  const seal = objects.get(initialization)!;
  const sealedBytes = seal.text;
  const { generation, publisher } = JSON.parse(sealedBytes);
  seal.text = canonical({ state: "preparing", generation, publisher });
  await expect(recoverFirstActivation()).rejects.toThrow(/sealed generation/);
  expect(objects.has(current)).toBe(false);
  seal.text = sealedBytes;
  const ledger = objects.get(generations + generation + "/ledger.json")!;
  const original = ledger.text;
  ledger.text = "{}";
  await expect(recoverFirstActivation()).rejects.toThrow(/validate/);
  expect(objects.has(current)).toBe(false);
  ledger.text = original;
  const pointer = await recoverFirstActivation();
  expect(pointer).toMatchObject({ revision: 1, generation });
  expect(put).toHaveBeenLastCalledWith(current, canonical(pointer), expect.objectContaining({ allowOverwrite: false }));
  expect(await readCatalog()).toMatchObject({ digest: pointer.digest, editions: [{ id: scene.id }] });
  await expect(recoverFirstActivation()).rejects.toThrow(/already has/);
  await publishCatalog([]);
  objects.delete(current);
  await expect(recoverFirstActivation()).rejects.toThrow(/Later or unknown/);
  expect(objects.has(current)).toBe(false);
});

it("requires evidence of an empty store before the first write", async () => {
  vi.mocked(list).mockRejectedValueOnce(new Error(privateUrl + providerCredential));
  await expect(publishCatalog([scene])).rejects.toThrow(/^Private catalogue storage unavailable\.$/);
  expect(put).not.toHaveBeenCalled();
});

it("blocks a delayed first publisher after another publisher activated and lost its pointer", async () => {
  beforeWrite = async path => {
    if (path !== initialization) return;
    beforeWrite = undefined;
    vi.stubEnv("TCG_CATALOG_STATE_DIR", join(temp, "second-writer"));
    await publishCatalog([scene]);
    await publishCatalog([scene]);
    objects.delete(current);
  };
  await expect(publishCatalog([])).rejects.toThrow(/publication conflict/);
  expect(objects.has(current)).toBe(false);
});

it("preserves the active release across partial uploads and verifies immutable bytes on retry", async () => {
  const first = await publishCatalog([]);
  const changed = [{ ...scene, date_status: "tba", start_date: null, end_date: null }];
  beforeWrite = async path => {
    if (path.endsWith("/ledger.json")) throw new Error(privateUrl + providerCredential);
  };
  await expect(publishCatalog(changed)).rejects.toThrow(/^Private catalogue storage unavailable\.$/);
  expect(await readCatalog()).toEqual(first);
  const lastCatalog = vi.mocked(put).mock.calls.map(([path]) => path).filter(path => path.endsWith("/catalog.json")).at(-1)!;
  const orphan = objects.get(lastCatalog)!;
  const bytes = orphan.text;
  orphan.text = "corrupt";
  beforeWrite = undefined;
  await expect(publishCatalog(changed)).rejects.toThrow(/storage unavailable/);
  expect(await readCatalog()).toEqual(first);
  orphan.text = bytes;
  const retry = await publishCatalog(changed);
  expect(retry.revision).toBe(2);
  expect(await readCatalog()).toEqual(retry);
});

it("fails closed on corrupt or missing bytes, a missing storage ETag, and private provider errors", async () => {
  const first = await publishCatalog([]);
  const pointer = objects.get(current)!;
  const bytes = objects.get(generations + JSON.parse(pointer.text).generation + "/catalog.json")!;
  const etag = '"' + first.digest + '"';
  async function unavailable() {
    const res = await request(etag);
    expect(res.status).toBe(503);
    expect(res.headers.has("etag")).toBe(false);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("vary")).toBe("Authorization");
    expect(await res.json()).toEqual({ error: "Catalogue unavailable" });
  }
  vi.mocked(get).mockRejectedValueOnce(new Error(privateUrl + providerCredential));
  await unavailable();
  const storedTag = pointer.etag;
  pointer.etag = "";
  await unavailable();
  await expect(publishCatalog([])).rejects.toThrow(/^Private catalogue storage unavailable\.$/);
  pointer.etag = storedTag;
  bytes.text = privateUrl + providerCredential;
  await unavailable();
  await expect(publishCatalog([])).rejects.toThrow(/^Cannot validate the active catalogue in private storage\.$/);
  objects.delete(generations + JSON.parse(pointer.text).generation + "/catalog.json");
  await unavailable();
  pointer.text = JSON.stringify({ ...JSON.parse(pointer.text), generation: privateUrl });
  await unavailable();
  objects.delete(current);
  await unavailable();
  // Older stores can retain only generation files and still have published history.
  objects.delete(initialization);
  vi.mocked(put).mockClear();
  await expect(publishCatalog([scene])).rejects.toThrow(/Missing catalogue activation pointer/);
  expect(objects.has(current)).toBe(false);
  expect(put).not.toHaveBeenCalled();
});
