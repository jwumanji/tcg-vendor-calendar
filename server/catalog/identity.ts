import { randomUUID } from "node:crypto";

export interface ScheduleRange {
  startsOn: string;
  endsOn: string;
  originalStart: string | null;
  venue: string | null;
}

export interface Occurrence {
  id: string;
  startsOn: string;
  endsOn: string;
  venue: string | null;
}

/** Pairs record the reviewed owner. Starts also retain original dates known only from notices. */
export interface Identity {
  id: string;
  pairs: string[];
  starts: string[];
  supersededPairs?: string[];
}

export interface EditionHistory {
  editionId: string;
  identities: Identity[];
}

export interface ReviewedMatch {
  editionId: string;
  startsOn: string;
  endsOn: string;
  occurrenceId: string | null;
}

const pairOf = (range: { startsOn: string; endsOn: string }) => range.startsOn + "/" + range.endsOn;

export function byId(a: { id: string }, b: { id: string }) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Resolve a whole edition together. Input position and venue never break a tie. */
export function reconcileEdition(editionId: string, ranges: ScheduleRange[], history: Identity[], reviews: ReviewedMatch[]) {
  const exact = new Map<string, Identity>();
  for (const identity of history) {
    for (const pair of identity.pairs) {
      if (!identity.supersededPairs?.includes(pair)) exact.set(pair, identity);
    }
  }
  const pairs = new Set(ranges.map(pairOf));
  if (pairs.size !== ranges.length) throw new Error(`Duplicate date pair in ${editionId}.`);

  const assignments = new Map<string, string>();
  const claimed = new Set<string>();
  function review(pair: string, candidates: Identity[], reason: string): never {
    const choices = candidates.map(({ id, pairs }) => `${id} [${pairs.join(", ")}]`);
    throw new Error(`Review required for ${editionId} ${pair}: ${reason}. Candidates: ${choices.join("; ")}. Supply a reviewed match or correct the original start.`);
  }
  function assign(pair: string, id: string) {
    if (assignments.has(pair) || claimed.has(id)) {
      review(pair, history.filter(identity => identity.id === id), "conflicting claims for an occurrence");
    }
    assignments.set(pair, id);
    claimed.add(id);
  }

  for (const match of reviews) {
    const pair = pairOf(match);
    if (match.editionId !== editionId || !pairs.has(pair) ||
        (match.occurrenceId !== null && !history.some(({ id }) => id === match.occurrenceId))) {
      throw new Error(`Reviewed match does not belong to ${editionId} ${pair}.`);
    }
    assign(pair, match.occurrenceId ?? randomUUID());
  }

  const hints = (range: ScheduleRange) => history.filter(row =>
    range.originalStart !== null && row.starts.includes(range.originalStart));
  for (const range of ranges) {
    const pair = pairOf(range);
    const owner = exact.get(pair);
    if (!owner || assignments.has(pair)) continue;
    const candidates = hints(range);
    if (candidates.length && !candidates.includes(owner)) {
      review(pair, [owner, ...candidates], "exact dates and original start identify different occurrences");
    }
    assign(pair, owner.id);
  }

  // Reserve exact matches first. A unique original-start match must also be one-to-one.
  const moved = new Map<string, Identity[]>();
  for (const range of ranges) {
    if (assignments.has(pairOf(range))) continue;
    const candidates = hints(range);
    if (candidates.length) moved.set(pairOf(range), candidates);
  }
  while (moved.size) {
    const size = moved.size;
    for (const [pair, candidates] of moved) {
      const available = candidates.filter(row => !claimed.has(row.id));
      if (!available.length) review(pair, candidates, "conflicting claims for an original start");
      if (available.length === 1) {
        assign(pair, available[0].id);
        moved.delete(pair);
      }
    }
    if (size === moved.size) {
      const [pair, candidates] = moved.entries().next().value!;
      review(pair, candidates, "original start is ambiguous");
    }
  }

  const unclaimed = history.filter(({ id }) => !claimed.has(id));
  for (const range of ranges) {
    const pair = pairOf(range);
    if (assignments.has(pair)) continue;
    if (unclaimed.length) review(pair, unclaimed, "unfamiliar dates could replace a missing or retired weekend");
    assign(pair, randomUUID());
  }

  const next = new Map(history.map(identity => [identity.id, structuredClone(identity)]));
  const occurrences = ranges.map(({ startsOn, endsOn, originalStart, venue }) => {
    const pair = pairOf({ startsOn, endsOn });
    const id = assignments.get(pair)!;
    const identity = next.get(id) ?? { id, pairs: [], starts: [] };
    const prior = exact.get(pair);
    if (prior && prior.id !== id) (next.get(prior.id)!.supersededPairs ??= []).push(pair);
    if (identity.supersededPairs) identity.supersededPairs = identity.supersededPairs.filter(old => old !== pair);
    if (!identity.pairs.includes(pair)) identity.pairs.push(pair);
    for (const start of [startsOn, originalStart]) {
      if (start && !identity.starts.includes(start)) identity.starts.push(start);
    }
    next.set(id, identity);
    return { id, startsOn, endsOn, venue };
  });
  return { occurrences: occurrences.sort(byId), identities: [...next.values()].sort(byId) };
}
