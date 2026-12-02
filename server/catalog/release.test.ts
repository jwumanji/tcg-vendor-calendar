import { isFileLoadingAllowed, resolveConfig } from "vite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fork, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync, openSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import textCases from "../../tests/fixtures/catalogue-text.json";
import fixture from "../../tests/fixtures/dashboard-catalogue.json";
import { canonical, publishCatalog, readCatalog, stateDirectory } from "./release.ts";

let temp: string, dir: string;
const script = resolve("scripts/publish-calendar-catalog.ts");
const fixturePath = resolve("tests/fixtures/dashboard-catalogue.json");
const one = { id: "quartz", name: "Quartz Folio", date_status: "confirmed", start_date: "2032-04-03", end_date: "2032-04-04" };
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "folio-publisher-"));
  dir = join(temp, "catalogue");
  vi.stubEnv("TCG_CATALOG_STATE_DIR", dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(temp, { recursive: true, force: true });
});
async function active() {
  const pointer = JSON.parse(await readFile(join(dir, "current.json"), "utf8"));
  return { pointer, generation: join(dir, pointer.generation) };
}

it("publishes only declared fields, canonical bytes, inclusive dates and the complete unfiltered catalogue", async () => {
  const release = await publishCatalog(fixture);
  const { digest, ...unsigned } = release;
  expect(Object.keys(release).sort()).toEqual("version sourceKey revision complete editionCount occurrenceCount digest editions".split(" ").sort());
  expect(release).toMatchObject({ version: 1, sourceKey: "tcg-vendor-calendar", revision: 1, complete: true, editionCount: 7, occurrenceCount: 5 });
  const keys = Object.keys(release).concat(Object.keys(release.editions[0]), Object.keys(release.editions[0].occurrences[0])).sort();
  expect(hash(JSON.stringify(unsigned, keys))).toBe(digest);
  const { generation } = await active();
  const bytes = await readFile(join(generation, "catalog.json"), "utf8");
  expect(bytes).toBe(JSON.stringify(release, keys));
  expect(bytes).not.toMatch(/CANARY|contact|outreach|budget|visible_ranges|original_start_date|scanner_export_id/);
  expect(release.editions.map(e => e.id)).toEqual(fixture.map(e => e.id).sort());
  for (const e of release.editions) {
    expect(Object.keys(e).sort()).toEqual("id title dateStatus estimatedMonth eventStatus archived verification venue city country countryCode occurrences".split(" ").sort());
    expect(e.occurrences.map(r => r.id)).toEqual(e.occurrences.map(r => r.id).sort());
    for (const r of e.occurrences) expect(Object.keys(r).sort()).toEqual(["endsOn", "id", "startsOn", "venue"]);
  }
  const series = release.editions.find(e => e.id === "lantern-deck")!;
  const first = series.occurrences.find(r => r.startsOn === "2032-01-17")!;
  expect(first.venue).toBeNull();
  expect(first.venue ?? series.venue).toBe("North Gallery");
  expect(series.occurrences).toContainEqual({ id: expect.any(String), startsOn: "2032-01-31", endsOn: "2032-02-02", venue: "Glass Hall" });
  expect(release.editions.find(e => e.id === "reed-court")).toMatchObject({
    dateStatus: "tba", estimatedMonth: null, eventStatus: null, verification: null,
    archived: false, venue: null, city: null, country: null, countryCode: null, occurrences: [],
  });
  expect(release.editions.find(e => e.id === "quill-arcade")).toMatchObject({ eventStatus: "cancelled", occurrences: [{ startsOn: "2032-04-10" }] });
  expect(release.editions.find(e => e.id === "birch-sleeve")).toMatchObject({ eventStatus: "postponed", estimatedMonth: "2032-08", occurrences: [] });
  expect(release.editions.find(e => e.id === "amber-steps")).toMatchObject({ archived: true, occurrences: [{ startsOn: "2031-10-25" }] });
  expect(await readCatalog()).toEqual(release);
});

it("validates every source range, certainty and identity before tolerant UI behavior can drop anything", async () => {
  const first = await publishCatalog([one]);
  const invalid = [
    null, {}, [null], [one, one], [{ ...one, id: " " }], [{ ...one, name: "" }],
    [{ ...one, date_status: "maybe" }], [{ ...one, event_status: "active" }], [{ ...one, scanner_archived: "yes" }],
    [{ ...one, occurrences: {} }], [{ ...one, start_date: "2032-02-30" }], [{ ...one, end_date: null }],
    [{ ...one, start_date: null, end_date: null }], [{ ...one, end_date: "2031-01-01" }],
    [{ ...one, original_start_date: "2032-04-45" }], [{ ...one, estimated_month: "2032-10" }],
    [{ ...one, date_status: "estimated", estimated_month: "2032-13", start_date: null, end_date: null }],
    [{ ...one, date_status: "tba" }], [{ ...one, occurrences: [null] }],
    [{ ...one, occurrences: [one, one] }], [{ ...one, occurrences: [one, { ...one, end_date: "2032-04-02" }] }],
    [{ ...one, occurrences: [{ ...one, original_start_date: 3 }] }],
    [{ ...one, occurrences: [{ ...one, venue: { private: "CANARY" } }] }],
    [{ ...one, start_date: "bad", occurrences: [one] }],
    [{ ...one, date_status: "estimated", start_date: null, end_date: null, occurrences: [one] }],
  ];
  for (const source of invalid) await expect(publishCatalog(source)).rejects.toThrow();
  expect(await readCatalog()).toEqual(first);
});

it("retains IDs through holds, absence, archive, cancellation and rearranged releases", async () => {
  const first = await publishCatalog([one]);
  const id = first.editions[0].occurrences[0].id;
  const held = await publishCatalog([{ ...one, event_status: "postponed", date_status: "tba", start_date: null, end_date: null }]);
  expect(held.editions[0].occurrences).toEqual([]);
  expect((await publishCatalog([])).editionCount).toBe(0);
  const move = { ...one, start_date: "2032-05-08", end_date: "2032-05-10", original_start_date: one.start_date };
  for (const status of [{ event_status: "cancelled" }, { scanner_archived: true }, {}]) {
    expect((await publishCatalog([{ ...move, ...status }])).editions[0].occurrences[0].id).toBe(id);
  }
  const last = await publishCatalog([one]);
  expect(last.editions[0].occurrences[0].id).toBe(id);
  expect(last.revision).toBe(7);
  expect(last.digest).not.toBe(first.digest);
});

it("pins operator decisions to an active digest and refuses ambiguous or stale input without activating", async () => {
  const first = await publishCatalog([one]);
  const id = first.editions[0].occurrences[0].id;
  const moved = { ...one, start_date: "2032-08-07", end_date: "2032-08-08" };
  await expect(publishCatalog([moved])).rejects.toThrow(id);
  const matches = [{ editionId: one.id, startsOn: moved.start_date, endsOn: moved.end_date, occurrenceId: id }];
  const review = { baseDigest: first.digest, matches };
  await expect(publishCatalog([moved], { review: { ...review, baseDigest: "stale" } })).rejects.toThrow(/active digest/);
  await expect(publishCatalog([moved], { review: { ...review, matches: [{ ...matches[0], editionId: "unknown" }] } })).rejects.toThrow(/missing edition/);
  expect(await readCatalog()).toEqual(first);
  const next = await publishCatalog([moved], { review });
  expect(next.editions[0].occurrences[0].id).toBe(id);
  expect((await publishCatalog([moved])).editions).toEqual(next.editions);
  await expect(publishCatalog([moved], { review })).rejects.toThrow(/active digest/);
});

it("runs the Node CLI and previews without creating or advancing private state", async () => {
  const cli = (...args: string[]) => {
    const output = join(temp, "cli.log");
    const fd = openSync(output, "w");
    try {
      const result = spawnSync(process.execPath, [script, ...args], { stdio: ["ignore", fd, fd] });
      if (result.error) throw result.error;
      return { status: result.status, text: readFileSync(output, "utf8") };
    } finally { closeSync(fd); }
  };
  const preview = cli("--dry-run", "--file", fixturePath);
  expect(preview.status, preview.text).toBe(0);
  expect(JSON.parse(preview.text)).toMatchObject({ dryRun: true, revision: 1, editionCount: 7, occurrenceCount: 5 });
  expect(await readdir(temp)).toEqual(["cli.log"]);
  const result = cli("--file", fixturePath);
  expect(result.status, result.text).toBe(0);
  const before = await readCatalog();
  expect(before?.digest).toBe(JSON.parse(result.text).digest);
  expect(cli("--dry-run", "--file", fixturePath).status).toBe(0);
  expect(cli("--mistyped").status).not.toBe(0);
  expect(await readCatalog()).toEqual(before);
});

it("defaults to private per-user state outside the project", async () => {
  vi.stubEnv("TCG_CATALOG_STATE_DIR", undefined);
  const state = await stateDirectory();
  expect(state).toBe(join(homedir(), ".local/state/tcg-vendor-calendar/catalogue"));
  const config = await resolveConfig({ envFile: false }, "serve");
  expect(isFileLoadingAllowed(config, join(state, "current.json"))).toBe(false);
  expect(isFileLoadingAllowed(config, resolve(".catalog-state/current.json"))).toBe(false);
});

it("rejects served paths and aliases into the project before creating state", async () => {
  const alias = join(temp, "gallery");
  await symlink(resolve("."), alias);
  for (const path of [resolve("."), resolve(".catalog-state"), join(alias, "private"), join(alias, "public/private")]) {
    vi.stubEnv("TCG_CATALOG_STATE_DIR", path);
    await expect(publishCatalog([])).rejects.toThrow(/outside served directories/);
  }
});

it("preserves the active release when a wire string cannot be stored as jsonb", async () => {
  const before = await publishCatalog([{ ...one, name: textCases.valid }]);
  for (const bad of textCases.invalid) {
    for (const field of ["id", "name", "city", "venue", "country", "country_code"]) {
      await expect(publishCatalog([{ ...one, [field]: bad }])).rejects.toThrow();
    }
    const occurrence = { start_date: one.start_date, end_date: one.end_date, venue: bad };
    await expect(publishCatalog([{ ...one, occurrences: [occurrence] }])).rejects.toThrow();
    expect(await readCatalog()).toEqual(before);
  }
});

it.each(["first preparation", "replacement preparation", "after activation"])("recovers when the writer dies during %s", async phase => {
  const before = phase === "first preparation" ? null : await publishCatalog([one]);
  const activated = phase === "after activation";
  // Pause at the real pointer switch. A crash on either side must expose one complete generation.
  const hook = `
    import fs from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      if (to.endsWith("/current.json") && (await fs.readFile(from, "utf8")) !== "null") {
        if (${activated}) await rename(from, to);
        process.send("prepared");
        await new Promise(resolve => process.once("message", resolve));
        if (${activated}) return;
      }
      return rename(from, to);
    };
    syncBuiltinESMExports();
  `;
  const child = fork(script, ["--file", fixturePath], {
    execArgv: ["--import", "data:text/javascript," + encodeURIComponent(hook)], silent: true,
  });
  const exited = once(child, "exit");
  let visible;
  try {
    const [message] = await Promise.race([once(child, "message"), exited]);
    expect(message).toBe("prepared");
    await expect(publishCatalog([])).rejects.toThrow(/writer lock/);
    visible = await readCatalog();
    if (activated) expect(visible).toMatchObject({ revision: 2, editionCount: 7, occurrenceCount: 5 });
    else expect(visible).toEqual(before);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
  expect(await readCatalog()).toEqual(visible);
  const retry = await publishCatalog(activated ? fixture : [one]);
  expect(retry.revision).toBe((visible?.revision ?? 0) + 1);
  if (visible) expect(retry.editions).toEqual(visible.editions);
});

it("fails closed on a truncated ledger, a damaged payload or a missing activation pointer", async () => {
  const before = await publishCatalog([one]);
  const { pointer, generation } = await active();
  const ledger = join(generation, "ledger.json");
  const original = await readFile(ledger, "utf8");
  await writeFile(ledger, original.slice(0, -2));
  await expect(publishCatalog([])).rejects.toThrow(/ledger digest/);
  expect(await readCatalog()).toEqual(before);
  const missingIdentities = canonical({ releaseDigest: before.digest, editions: [] });
  await writeFile(ledger, missingIdentities);
  await writeFile(join(dir, "current.json"), canonical({ ...pointer, ledgerDigest: hash(missingIdentities) }));
  await expect(publishCatalog([])).rejects.toThrow(/disagrees with its identity ledger/);
  await writeFile(ledger, original);
  await writeFile(join(dir, "current.json"), canonical(pointer));
  await writeFile(join(generation, "catalog.json"), canonical({ ...before, editionCount: 0 }));
  await expect(publishCatalog([])).rejects.toThrow(/Invalid catalogue/);
  await rm(join(dir, "current.json"));
  await expect(publishCatalog([])).rejects.toThrow(/Missing catalogue activation pointer/);
});
