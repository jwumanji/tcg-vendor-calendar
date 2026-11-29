import { describe, expect, it } from "vitest";
import data from "../data/events.json";
import { normalizeEvents } from "./data";
import { goingWeekends, isGoing, occurrenceChoices, weekendsToReview } from "./attendance";
import { goingConflicts } from "./eventDecision";
import { emptyFilters } from "./model";
import { occurrenceKey } from "./occurrences";
import { availabilityMatches, emptyPlannerRecords, importPlannerRecords, publishedTable, tableFit, tableLayoutKey } from "./plannerRecords";
import { applyGoing, backup, emptyEntry, importEntries, inverseGoingPatch, loadEntries, STORAGE_KEY, undoGoingPatch, validateBackup } from "./storage";
import { goingEvents, ics, matchingEvent } from "./utils";

const events = normalizeEvents(data);
const event = (id: string) => events.find((row) => row.id === id)!;
const series = event("r-sunday");
const [first, second] = series.occurrences!;
const firstKey = occurrenceKey(first);
const secondKey = occurrenceKey(second);
const now = "2026-11-29T10:00:00.000Z";
const today = now.slice(0, 10);
const privateDate = { start_date: "2027-01-09", end_date: "2027-01-09", reason: "Private example" };
const layoutKey = tableLayoutKey("urban", "area2");
const planner = {
  availability: { "private-one": privateDate },
  fixtures: { case: { name: "Measured case", width: 90, depth: 36 } },
  layouts: { [layoutKey]: [{ id: "placed", fixture: "case", rotated: false, x: 0, y: 0 }] },
};

describe("attendance by published weekend", () => {
  it("marks and exports just one confirmed date, preserving stage on unmark and undoing a stage promotion", () => {
    const choices = new Map([[series.id, occurrenceChoices(series, emptyEntry, true, firstKey)]]);
    const next = applyGoing({}, [series.id], true, now, undefined, choices);
    expect(next[series.id]).toMatchObject({ going: true, stage: "Considering", weekends: [firstKey] });
    expect(goingWeekends(series, next[series.id])).toEqual([first]);
    expect(goingEvents([series], next)[0].occurrences).toEqual([first]);
    const feed = ics(goingEvents([series], next));
    expect(feed).toContain("DTSTART;VALUE=DATE:20270103");
    expect(feed).not.toContain("DTSTART;VALUE=DATE:20270117");
    const removed = applyGoing(next, [series.id], false, now, undefined, new Map([[series.id, []]]));
    expect(removed[series.id]).toMatchObject({ going: false, stage: "Considering", weekends: [] });
    const patch = inverseGoingPatch({}, next, [series.id]);
    expect(undoGoingPatch(next, patch, now, "2026-11-29T10:00:01.000Z")[series.id])
      .toMatchObject({ going: false, stage: "Not reviewed", weekends: undefined });
  });

  it("keeps legacy whole series until individual choice, and undoes changes even when still Going", () => {
    const initial = { [series.id]: { ...emptyEntry, going: true, stage: "Contacted" as const } };
    expect(goingWeekends(series, initial[series.id])).toEqual([first, second]);
    const choices = occurrenceChoices(series, initial[series.id], false, firstKey);
    const next = applyGoing(initial, [series.id], false, now, undefined, new Map([[series.id, choices]]));
    expect(next[series.id]).toMatchObject({ going: true, stage: "Contacted", weekends: [secondKey] });
    const restored = undoGoingPatch(next, inverseGoingPatch(initial, next, [series.id]), now, now);
    expect(goingWeekends(series, restored[series.id])).toEqual([first, second]);
    expect(restored[series.id].weekends).toBeUndefined();
  });

  it("keeps legacy attendance and dates awaiting review when bulk-marking published weekends", () => {
    const legacy = { ...emptyEntry, going: true };
    expect(occurrenceChoices(series, legacy, true)).toBeUndefined();
    const moved = { ...series, occurrences: [second] };
    const marked = { ...legacy, weekends: [firstKey] };
    expect(occurrenceChoices(moved, marked, true)).toEqual([firstKey, secondKey]);
    expect(occurrenceChoices(moved, marked, false)).toEqual([]);
  });

  it("uses selected ranges for My Going, overlap cues, and review after a weekend moves", () => {
    const entries = { [series.id]: { ...emptyEntry, going: true, weekends: [firstKey] } };
    expect(matchingEvent(series, { ...emptyFilters, going: true, from: second.start_date }, entries, 0, today)).toBeNull();
    expect(matchingEvent(series, { ...emptyFilters, going: true }, entries, 0, today)?.occurrences).toEqual([first]);
    const candidate = { ...event("urban"), ...second };
    expect(goingConflicts(candidate, [series], entries, today)).toEqual([]);
    expect(goingConflicts({ ...candidate, ...first }, [series], entries, today)).toMatchObject([{ id: series.id }]);
    const moved = { ...series, occurrences: [second] };
    expect(weekendsToReview(moved, entries[series.id])).toEqual([firstKey]);
    expect(isGoing(moved, entries[series.id])).toBe(false);
    expect(goingEvents([moved], entries)).toEqual([]);
  });
});

it("keeps Jan–Jun separate from the optional L and XL filter, with month estimates and overlapping ranges", () => {
  const filters = { ...emptyFilters, from: "2027-01-01", to: "2027-06-30" };
  const overlap = { ...event("urban"), start_date: "2026-12-30", end_date: "2027-01-01", size_tier: "S" };
  const unknown = { ...overlap, size_tier: null };
  const estimated = { ...overlap, date_status: "estimated" as const, estimated_month: "2027-06", size_tier: "XL", size_tier_estimated: true };
  expect(matchingEvent(overlap, filters, {})).not.toBeNull();
  expect(matchingEvent(overlap, { ...filters, size: "large" }, {})).toBeNull();
  expect(matchingEvent(unknown, filters, {})).not.toBeNull();
  expect(matchingEvent(unknown, { ...filters, size: "large" }, {})).toBeNull();
  expect(matchingEvent(estimated, { ...filters, size: "large" }, {})).toMatchObject({ size_tier_estimated: true });
  expect(matchingEvent({ ...estimated, estimated_month: "2027-07" }, filters, {})).toBeNull();
  expect(matchingEvent({ ...overlap, date_status: "tba" }, filters, {})).not.toBeNull();
  expect(matchingEvent({ ...overlap, date_status: "tba" }, { ...filters, tba: false }, {})).toBeNull();
});

it("finds inclusive confirmed overlaps regardless of attendance and separates uncertain months", () => {
  const estimate = { ...event("urban"), id: "estimate", date_status: "estimated" as const, estimated_month: "2027-01" };
  const cancelled = { ...event("urban"), id: "cancelled", event_status: "cancelled" as const };
  const result = availabilityMatches([...events, estimate, cancelled], privateDate);
  expect(result.confirmed.map(({ event: row }) => row.id)).toEqual(expect.arrayContaining(["poke-showdown-my", "urban", "r-offcenter"]));
  expect(result.confirmed.some(({ event: row }) => row.id === "cancelled")).toBe(false);
  expect(result.estimated.map(({ id }) => id)).toContain("estimate");
  expect(result.confirmed.every(({ key, range }) => key === occurrenceKey(range))).toBe(true);
});

it("uses the published Area 2 table and reports bounds and overlaps after rotation or movement", () => {
  const area = event("urban").vendor_options!.find(({ name }) => name === "Area 2 table")!;
  const table = publishedTable(area)!;
  expect(area).toMatchObject({ amount: 1488, currency: "HKD" });
  expect(table).toEqual({ width: 150, depth: 60 });
  expect(publishedTable({ ...area, size: "" })).toBeUndefined();
  expect(publishedTable({ ...area, name: "Supa-Market · standard", size: "2 × 2 m" })).toBeUndefined();
  expect(publishedTable({ ...area, basis: "quote", size: "150 × 60 cm" })).toBeUndefined();
  const placed = planner.layouts[layoutKey][0];
  const neighbour = { ...placed, id: "second", x: 90 };
  expect(tableFit(table, planner.fixtures, [placed, neighbour]).map(({ overhang, overlaps }) => [overhang, overlaps]))
    .toEqual([[[], []], [["right"], []]]);
  const fit = tableFit(table, planner.fixtures, [{ ...placed, rotated: true, x: -1 }, { ...neighbour, x: 12 }]);
  expect(fit[0]).toMatchObject({ width: 36, depth: 90, overhang: ["left", "front"], overlaps: ["Measured case"] });
  expect(fit[1].overlaps).toEqual(["Measured case"]);
});

it("round-trips version-1 records and explicit weekends without changing older backup behavior", () => {
  const entries = { [series.id]: { ...emptyEntry, going: true, goingUpdatedAt: now, weekends: [firstKey] } };
  const exported = backup(entries, undefined, undefined, undefined, undefined, undefined, undefined, planner);
  const storage = { getItem: (key: string) => key === STORAGE_KEY ? JSON.stringify(exported) : null };
  expect(validateBackup(JSON.parse(JSON.stringify(exported)))).toEqual(exported);
  expect(loadEntries(storage)).toMatchObject({ entries, planner, dropped: 0, error: "" });
  expect(validateBackup(backup({})).planner).toBeUndefined();
  expect(importPlannerRecords(planner, undefined, "replace")).toBe(planner);
  expect(importEntries(entries, { [series.id]: { ...emptyEntry, going: true, goingUpdatedAt: now, weekends: [secondKey] } }, "merge"))
    .toEqual(entries);
});

it("lets local private records win on merge and recovers valid rows alongside corrupt records", () => {
  const incoming = {
    ...emptyPlannerRecords(),
    availability: { ...planner.availability, "private-one": { ...privateDate, reason: "Imported" }, new: privateDate },
    fixtures: { case: { name: "Imported", width: 10, depth: 10 } },
    layouts: { [layoutKey]: [] },
  };
  expect(importPlannerRecords(planner, incoming, "merge")).toEqual({
    ...planner, availability: { ...planner.availability, new: privateDate },
  });
  expect(importPlannerRecords(planner, incoming, "replace")).toBe(incoming);
  const broken = { ...planner, fixtures: { ...planner.fixtures, bad: { name: "Broken", width: -10, depth: 12 } } };
  const original = JSON.stringify({ ...backup({}), planner: broken });
  const saved: Record<string, string> = {};
  const recovered = loadEntries({ getItem: () => original, setItem: (key, value) => { saved[key] = value; } });
  expect(recovered.planner).toEqual(planner);
  expect(recovered.dropped).toBe(1);
  expect(recovered.error).toContain("Automatic saving is paused");
  expect(saved[recovered.recoveryKey!]).toBe(original);
});

it("recovers the stage and notes of an entry with corrupt weekend data without marking its whole series", () => {
  const original = JSON.stringify({
    ...backup({}),
    entries: { [series.id]: { ...emptyEntry, going: true, stage: "Booked", note: "Paid deposit", weekends: ["invalid"] } },
  });
  const recovered = loadEntries({ getItem: () => original });
  expect(recovered.dropped).toBe(1);
  expect(recovered.entries[series.id]).toMatchObject({ stage: "Booked", note: "Paid deposit", going: false });
  expect(goingWeekends(series, recovered.entries[series.id])).toEqual([]);
  const partiallyRecovered = loadEntries({ getItem: () => original.replace('"invalid"', `"invalid","${secondKey}"`) });
  expect(goingWeekends(series, partiallyRecovered.entries[series.id])).toEqual([second]);
});

it("ships the Scanner's forced updates alongside the retained curated planning terms", () => {
  const showdown = event("poke-showdown-my");
  expect(showdown).toMatchObject({
    start_date: "2027-01-09", end_date: "2027-01-10", logo: "logos/showdown27.webp",
    website: "https://asia.pokemon-card.com/my/archives/8760/",
  });
  expect(showdown.venue).toContain("Plaza Ombak KLCC");
  expect(showdown.source_urls).toContain(showdown.website);
  for (const id of ["bcs-sg", "bcs-my", "bcs-jkt"]) {
    expect(event(id).games).toEqual(expect.arrayContaining(["Vanguard", "Palworld OCG"]));
    expect(event(id).games_note).toContain("Palworld OCG Masters League");
  }
  expect(event("bcs-sg").games).toContain("Weiß Schwarz");
  const cardCon = event("cardcon3");
  expect(cardCon.date_note).toContain("11:00–21:00 daily");
  expect(cardCon.vendor_deadline).toContain("priority booking has ended");
  expect(cardCon.vendor_options?.map(({ id }) => id)).toEqual(expect.arrayContaining(["normal", "l-table", "power"]));
  expect(cardCon.vendor_milestones?.[0].id).toBe("general-booking");
  expect(cardCon.outreach?.contact).toBe("cardcon@myrepublic.net");
  expect(event("nexus-suntec").website).toBe("https://www.suntecsingapore.com/visit-events/nexus-collectibles-arca-2027");
  expect(event("r-nexus").website).not.toBe(event("nexus-suntec").website);
  expect(event("r-caps").occurrences).toMatchObject([
    { start_date: "2027-02-12", venue: "Junction 8" },
    { start_date: "2027-02-27", venue: "City Square Mall" },
    { start_date: "2027-03-20", end_date: "2027-03-21", venue: "Venue TBC" },
    { start_date: "2027-05-08", venue: "City Square Mall" },
  ]);
});
