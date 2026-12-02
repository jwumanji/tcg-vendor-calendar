import { expect, it } from "vitest";
import { reconcileEdition, type ScheduleRange, type Identity, type ReviewedMatch } from "./identity.ts";

const editionId = "paper-moon";
const first = range("2032-01-03", "2032-01-04");
const second = range("2032-01-17", "2032-01-19");
function range(startsOn: string, endsOn = startsOn, originalStart: string | null = null): ScheduleRange {
  return { startsOn, endsOn, originalStart, venue: null };
}
function run(ranges: ScheduleRange[], history: Identity[] = [], reviews: ReviewedMatch[] = []) {
  return reconcileEdition(editionId, ranges, history, reviews);
}
function review(r: ScheduleRange, occurrenceId: string | null) {
  return { editionId, startsOn: r.startsOn, endsOn: r.endsOn, occurrenceId };
}

it("assigns distinct opaque identities to same-start weekends and follows exact pairs across reordering and venue edits", () => {
  const long = { ...first, endsOn: "2032-01-05" };
  const seeded = run([first, long]);
  expect(new Set(seeded.occurrences.map(r => r.id)).size).toBe(2);
  const next = run([{ ...long, venue: "Lantern Court" }, first], seeded.identities);
  for (const row of seeded.occurrences) {
    expect(row.id).not.toContain(first.startsOn);
    expect(next.occurrences.find(r => r.endsOn === row.endsOn)?.id).toBe(row.id);
  }
  expect(next.occurrences.find(r => r.endsOn === long.endsOn)?.venue).toBe("Lantern Court");
  expect(() => run([first, first])).toThrow(/Duplicate date pair/);
});

it("uses unique original starts including pre-publication dates and retains exact historical pairs", () => {
  const before = run([{ ...first, originalStart: "2031-12-06" }]);
  const id = before.occurrences[0].id;
  const moved = run([{ ...second, originalStart: "2031-12-06" }], before.identities);
  const held = run([], moved.identities);
  expect(held.occurrences).toEqual([]);
  expect(run([first], held.identities).occurrences[0].id).toBe(id);
  expect(run([second], held.identities).occurrences[0].id).toBe(id);
  expect(() => run([range("2032-09-04")], held.identities)).toThrow(/retired weekend/);
});

it("keeps a one-off when it becomes the second weekend of a series", () => {
  const one = run([second]);
  const series = run([first, second], one.identities);
  expect(series.occurrences.find(r => r.startsOn === second.startsOn)?.id).toBe(one.occurrences[0].id);
  expect(run([first], series.identities).occurrences).toHaveLength(1);
  expect(run([second, first], series.identities).occurrences).toEqual(series.occurrences);
  expect(() => run([first, range("2032-05-01")], one.identities)).toThrow(/unfamiliar dates/);
});

it("holds ambiguous moves, reports candidate IDs and dates, and persists the reviewed choice", () => {
  const long = { ...first, endsOn: "2032-01-05" };
  const before = run([first, long]);
  const id = before.occurrences.find(r => r.endsOn === long.endsOn)!.id;
  const moved = { ...second, originalStart: first.startsOn };
  expect(() => run([moved], before.identities)).toThrow(id);
  expect(() => run([moved], before.identities)).toThrow(editionId + " " + second.startsOn);
  const fixed = run([moved], before.identities, [review(moved, id)]);
  expect(run([moved], fixed.identities).occurrences[0].id).toBe(id);
  expect(run([moved, first], before.identities).occurrences.find(r => r.startsOn === moved.startsOn)?.id).toBe(id);
  const fresh = run([moved], before.identities, [review(moved, null)]);
  expect(before.occurrences.map(r => r.id)).not.toContain(fresh.occurrences[0].id);
  expect(fresh.identities).toHaveLength(3);
});

it("rejects conflicting evidence, duplicate claims and reviews outside the edition or range", () => {
  const before = run([first, second]);
  const third = range("2032-02-07", "2032-02-08", first.startsOn);
  expect(() => run([{ ...second, originalStart: first.startsOn }], before.identities)).toThrow(/different occurrences/);
  expect(() => run([third, { ...third, endsOn: third.startsOn }], before.identities)).toThrow(/conflicting claims/);
  expect(() => run([first], before.identities, [review(first, "another-identity")])).toThrow(/does not belong/);
  expect(() => run([first], before.identities, [review(third, null)])).toThrow(/does not belong/);
  expect(() => run([first], before.identities, [review(first, null), review(first, null)])).toThrow(/conflicting claims/);
});

it("keeps the full history when a reviewer gives a reused date pair to a different weekend", () => {
  const before = run([first, second]);
  const old = before.occurrences.find(r => r.startsOn === first.startsOn)!.id;
  const continuing = before.occurrences.find(r => r.startsOn === second.startsOn)!.id;
  const reuse = { ...first, originalStart: second.startsOn };
  const decided = run([reuse], before.identities, [review(reuse, continuing)]);
  expect(decided.identities.find(r => r.id === old)?.pairs).toContain(first.startsOn + "/" + first.endsOn);
  expect(run([reuse], decided.identities).occurrences[0].id).toBe(continuing);
  expect(run([reuse], before.identities, [review(reuse, old)]).occurrences[0].id).toBe(old);
});
