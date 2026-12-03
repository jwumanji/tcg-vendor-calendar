import { validDate } from "../../src/dates.ts";
import type { Event } from "../../src/model.ts";
import { byId, reconcileEdition, type EditionHistory, type Occurrence, type ReviewedMatch, type ScheduleRange } from "./identity.ts";
import { acquirePublicationLock } from "./lock.ts";
import { blobGenerationKey, canonical, sha256, type Artifacts, type CatalogStore, type Pointer } from "./generation.ts";
import { catalogBlobStore, catalogStore, ensureStateDirectory, stateDirectory, type StoreName } from "./store.ts";

export { canonical } from "./generation.ts";
export { stateDirectory } from "./store.ts";

const sourceKey = "tcg-vendor-calendar";
const date = (value: unknown): value is string => validDate(value) && !value.startsWith("0000");
const byText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

interface Edition {
  id: string;
  title: string;
  dateStatus: Event["date_status"];
  estimatedMonth: string | null;
  eventStatus: NonNullable<Event["event_status"]> | null;
  archived: boolean;
  verification: NonNullable<Event["verification"]> | null;
  venue: string | null;
  city: string | null;
  country: string | null;
  countryCode: string | null;
  occurrences: Occurrence[];
}

export interface CatalogRelease {
  version: 1;
  sourceKey: string;
  revision: number;
  complete: true;
  editionCount: number;
  occurrenceCount: number;
  digest: string;
  editions: Edition[];
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function object(value: unknown, label: string): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value), `Expected object at ${label}.`);
  return value as Record<string, unknown>;
}
function list(value: unknown, label: string): unknown[] {
  check(Array.isArray(value), `Expected array at ${label}.`);
  return value;
}
// With the Unicode flag a valid surrogate pair is one astral code point.
function wireText(value: unknown): value is string {
  return typeof value === "string" && !/[\u0000\uD800-\uDFFF]/u.test(value);
}
function required(value: unknown, label: string) {
  check(wireText(value) && value.trim(), `Expected nonblank ${label}.`);
  return value;
}
function nullable(value: unknown, label: string) {
  if (value == null) return null;
  check(wireText(value), `Invalid ${label}.`);
  return value.trim() || null;
}
function choice<const T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  check(allowed.some(candidate => candidate === value), `Invalid ${label}.`);
  return value as T;
}
function unique(values: string[], label: string) {
  check(new Set(values).size === values.length, `Duplicate ${label}.`);
}

function editionFields(row: Record<string, unknown>): Omit<Edition, "occurrences"> {
  const id = required(row.id, "edition id");
  const dateStatus = choice(row.dateStatus, ["confirmed", "estimated", "tba"], id + " date status");
  const month = row.estimatedMonth;
  check(month == null || (dateStatus === "estimated" && typeof month === "string" &&
    /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && !month.startsWith("0000")), `Invalid estimated month for ${id}.`);
  check(typeof row.archived === "boolean", `Invalid archive flag for ${id}.`);
  return {
    id, title: required(row.title, id + " title"), dateStatus, estimatedMonth: month ?? null,
    eventStatus: row.eventStatus == null ? null : choice(row.eventStatus, ["cancelled", "postponed"], id + " event status"),
    archived: row.archived,
    verification: row.verification == null ? null : choice(row.verification, ["verified", "unverified", "scanner"], id + " verification"),
    venue: nullable(row.venue, id + " venue"), city: nullable(row.city, id + " city"),
    country: nullable(row.country, id + " country"), countryCode: nullable(row.countryCode, id + " country code"),
  };
}

function bounds(startsOn: unknown, endsOn: unknown, label: string) {
  check(date(startsOn) && date(endsOn) && startsOn <= endsOn, `Invalid inclusive dates at ${label}.`);
  return { startsOn, endsOn };
}
function original(value: unknown, label: string) {
  check(value == null || date(value), `Invalid original start at ${label}.`);
  return value ?? null;
}
function checkSchedule(status: Edition["dateStatus"], ranges: { startsOn: string; endsOn: string }[], id: string) {
  check((status === "confirmed") === Boolean(ranges.length), `Dates disagree with date status for ${id}.`);
  unique(ranges.map(r => r.startsOn + "/" + r.endsOn), id + " date pair");
}

function parseSource(value: unknown) {
  const editions = list(value, "catalogue").map((v, index) => {
    const row = object(v, `edition ${index}`);
    const fields = editionFields({
      id: row.id, title: row.name, dateStatus: row.date_status, estimatedMonth: row.estimated_month,
      eventStatus: row.event_status, archived: row.scanner_archived ?? false, verification: row.verification,
      venue: row.venue, city: row.city, country: row.country, countryCode: row.country_code,
    });
    const { id } = fields;
    const firstStart = original(row.original_start_date, id);
    const top = row.start_date == null && row.end_date == null ? null : bounds(row.start_date, row.end_date, id);
    const ranges: ScheduleRange[] = list(row.occurrences === undefined ? [] : row.occurrences, id + " occurrences").map((v, index) => {
      const label = `${id} occurrences[${index}]`;
      const r = object(v, label);
      return { ...bounds(r.start_date, r.end_date, label), originalStart: original(r.original_start_date, label), venue: nullable(r.venue, label + " venue") };
    });
    if (!ranges.length && top) ranges.push({ ...top, originalStart: firstStart, venue: null });
    checkSchedule(fields.dateStatus, ranges, id);
    return { ...fields, ranges };
  }).sort(byId);
  unique(editions.map(e => e.id), "edition id");
  return editions;
}

function buildRelease(editions: Edition[], revision: number): CatalogRelease {
  check(Number.isSafeInteger(revision) && revision > 0, "Invalid catalogue revision.");
  const unsigned = {
    version: 1 as const, sourceKey, revision, complete: true as const,
    editionCount: editions.length, occurrenceCount: editions.reduce((count, e) => count + e.occurrences.length, 0), editions,
  };
  return { ...unsigned, digest: sha256(canonical(unsigned)) };
}

/** Reconstruct every level through the allowlist, then verify the canonical artifact byte for byte. */
function parsePayload(text: string, revision: number, digest: string) {
  const raw = object(JSON.parse(text), "release");
  const editions = list(raw.editions, "editions").map(v => {
    const row = object(v, "edition");
    const fields = editionFields(row);
    const occurrences = list(row.occurrences, fields.id + " occurrences").map(v => {
      const r = object(v, "occurrence");
      return { id: required(r.id, "occurrence id"), ...bounds(r.startsOn, r.endsOn, fields.id), venue: nullable(r.venue, "occurrence venue") };
    }).sort(byId);
    checkSchedule(fields.dateStatus, occurrences, fields.id);
    return { ...fields, occurrences };
  }).sort(byId);
  unique(editions.map(e => e.id), "edition id");
  unique(editions.flatMap(e => e.occurrences.map(r => r.id)), "occurrence id");
  const release = buildRelease(editions, revision);
  check(release.digest === digest && canonical(release) === text, "Invalid catalogue release or digest.");
  return release;
}

function parseReviews(value: unknown, baseDigest: string | undefined) {
  if (value === undefined) return [];
  const review = object(value, "review");
  check(baseDigest && review.baseDigest === baseDigest, "Review does not match the active digest.");
  return list(review.matches, "review matches").map(v => {
    const row = object(v, "review match");
    return { editionId: required(row.editionId, "review edition"), ...bounds(row.startsOn, row.endsOn, "review"),
      occurrenceId: row.occurrenceId === null ? null : required(row.occurrenceId, "review occurrence") } satisfies ReviewedMatch;
  });
}

async function payload(store: CatalogStore, pointer: Pointer) {
  return parsePayload(await store.readArtifact(pointer, "catalog.json"), pointer.revision, pointer.digest);
}

let cached: { store: CatalogStore; generation: string; release: CatalogRelease } | undefined;

export async function readCatalog(name?: StoreName) {
  const store = await catalogStore(name);
  const active = await store.readPointer();
  if (!active) return null;
  if (store.localDirectory) return payload(store, active.pointer);
  if (cached?.store === store && cached.generation === active.pointer.generation) return cached.release;
  const release = await payload(store, active.pointer);
  for (const edition of release.editions) {
    edition.occurrences.forEach(Object.freeze);
    Object.freeze(edition.occurrences);
    Object.freeze(edition);
  }
  Object.freeze(release.editions);
  cached = { store, generation: active.pointer.generation, release: Object.freeze(release) };
  return cached.release;
}

function parseHistory(text: string, release: CatalogRelease): EditionHistory[] {
  const ledger = object(JSON.parse(text), "identity ledger");
  check(ledger.releaseDigest === release.digest, "Identity ledger belongs to another release.");
  const history = list(ledger.editions, "ledger editions").map(v => {
    const entry = object(v, "ledger edition");
    const editionId = required(entry.editionId, "ledger edition id");
    const pairOwners = new Map<string, string>();
    const identities = list(entry.identities, "identities").map(v => {
      const identity = object(v, "identity");
      const id = required(identity.id, "ledger occurrence id");
      const starts = list(identity.starts, "historical starts").map(start => {
        check(date(start), "Invalid historical start.");
        return start;
      });
      const pairs = list(identity.pairs, "historical pairs").map(v => {
        const pair = required(v, "historical pair");
        const [start, end, extra] = pair.split("/");
        bounds(start, end, "identity ledger");
        check(extra === undefined && starts.includes(start), "Invalid historical pair.");
        return pair;
      });
      check(pairs.length, "Identity has no date history.");
      const supersededPairs = list(identity.supersededPairs ?? [], "superseded pairs").map(v => {
        check(typeof v === "string" && pairs.includes(v), "Unknown superseded pair.");
        return v;
      });
      for (const pair of pairs) {
        if (supersededPairs.includes(pair)) continue;
        check(!pairOwners.has(pair), "Multiple owners for historical pair.");
        pairOwners.set(pair, id);
      }
      return { id, starts, pairs, ...(supersededPairs.length && { supersededPairs }) };
    });
    return { editionId, identities, pairOwners };
  });
  unique(history.map(e => e.editionId), "ledger edition id");
  unique(history.flatMap(e => e.identities.map(r => r.id)), "ledger occurrence id");
  const editions = new Map(history.map(e => [e.editionId, e.pairOwners]));
  for (const { id, occurrences } of release.editions) {
    const owners = editions.get(id);
    check(owners && occurrences.every(r => owners.get(r.startsOn + "/" + r.endsOn) === r.id),
      "Active release disagrees with its identity ledger.");
  }
  return history;
}

async function prepare(source: unknown, review: unknown, store: CatalogStore, pointer?: Pointer) {
  const rows = parseSource(source);
  let history: EditionHistory[] = [];
  if (pointer) {
    try {
      const release = await payload(store, pointer);
      const text = await store.readArtifact(pointer, "ledger.json");
      check(sha256(text) === pointer.ledgerDigest, "Invalid identity ledger digest.");
      history = parseHistory(text, release);
      if (pointer.reviewDigest) {
        const record = await store.readArtifact(pointer, "review.json");
        check(sha256(record) === pointer.reviewDigest, "Invalid catalogue review digest.");
      }
    } catch (err) {
      if (store.localDirectory) throw err;
      throw new Error("Cannot validate the active catalogue in private storage.");
    }
  }
  const reviews = parseReviews(review, pointer?.digest);
  const editionIds = new Set(rows.map(e => e.id));
  check(reviews.every(r => editionIds.has(r.editionId)), "Review refers to a missing edition.");
  const ledger = new Map(history.map(entry => [entry.editionId, entry.identities]));
  const editions = rows.map(({ ranges, ...edition }) => {
    const { occurrences, identities } = reconcileEdition(edition.id, ranges, ledger.get(edition.id) ?? [],
      reviews.filter(r => r.editionId === edition.id));
    ledger.set(edition.id, identities);
    return { ...edition, occurrences };
  });
  const release = buildRelease(editions, (pointer?.revision ?? 0) + 1);
  const ledgerText = canonical({ releaseDigest: release.digest, editions: [...ledger]
    .sort(([a], [b]) => byText(a, b)).map(([editionId, identities]) => ({ editionId, identities })) });
  const reviewText = review === undefined ? undefined : canonical({ baseDigest: pointer?.digest, matches: reviews });
  return { release, ledgerText, reviewText };
}

export async function publishCatalog(source: unknown, options: { store?: StoreName; dryRun?: boolean; review?: unknown } = {}) {
  const store = await catalogStore(options.store);
  async function publish() {
    const active = await store.readPointer();
    const { release, ledgerText, reviewText } = await prepare(source, options.review, store, active?.pointer);
    if (!options.dryRun) {
      const files: Artifacts = { "catalog.json": canonical(release), "ledger.json": ledgerText };
      if (reviewText !== undefined) files["review.json"] = reviewText;
      await store.commit(active, {
        revision: release.revision, digest: release.digest, ledgerDigest: sha256(ledgerText),
        ...(reviewText !== undefined && { reviewDigest: sha256(reviewText) }),
      }, files);
    }
    return release;
  }

  if (options.dryRun) return publish();
  return withWriterLock(publish, store.localDirectory);
}

async function withWriterLock<T>(work: () => Promise<T>, localDirectory?: string) {
  const dir = localDirectory ?? await stateDirectory();
  await ensureStateDirectory(dir);
  const releaseLock = acquirePublicationLock(dir);
  try { return await work(); }
  finally { releaseLock(); }
}

export async function recoverFirstActivation() {
  const store = catalogBlobStore();
  return withWriterLock(() => store.recoverFirstActivation((generation, catalog, ledger) => {
    const { digest } = JSON.parse(catalog);
    const release = parsePayload(catalog, 1, digest);
    parseHistory(ledger, release);
    const pointer = { revision: release.revision, digest: release.digest, ledgerDigest: sha256(ledger), generation };
    check(blobGenerationKey(pointer) === generation, "First generation does not match the initialization record.");
    return pointer;
  }));
}
