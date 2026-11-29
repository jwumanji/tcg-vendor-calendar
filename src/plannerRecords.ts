import { validDate } from "./data";
import type { Event, EventDateRange, VendorOption } from "./model";
import { monthEnd, occurrenceKey, overlappingDateRange, publishedWeekends } from "./occurrences";

export type PrivateDate = EventDateRange & { reason: string };
export type Dimensions = { width: number; depth: number };
export type Fixture = Dimensions & { name: string };
export type Placement = { id: string; fixture: string; x: number; y: number; rotated: boolean };
export type PlannerRecords = {
  availability: Record<string, PrivateDate>;
  fixtures: Record<string, Fixture>;
  layouts: Record<string, Placement[]>;
};

export const emptyPlannerRecords = (): PlannerRecords => ({ availability: {}, fixtures: {}, layouts: {} });

const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const positive = (value: unknown): value is number => finite(value) && value > 0;

const validRows = {
  availability: (value: unknown): value is PrivateDate => record(value) &&
    validDate(value.start_date) && validDate(value.end_date) && value.start_date <= value.end_date && typeof value.reason === "string",
  fixtures: (value: unknown): value is Fixture => record(value) &&
    typeof value.name === "string" && !!value.name.trim() && positive(value.width) && positive(value.depth),
  layouts: (value: unknown): value is Placement[] => Array.isArray(value) &&
    value.every((placement) => record(placement) && typeof placement.id === "string" && !!placement.id &&
      typeof placement.fixture === "string" && !!placement.fixture && finite(placement.x) && finite(placement.y) &&
      typeof placement.rotated === "boolean") &&
    new Set(value.map(({ id }) => id)).size === value.length,
};

export function validatePlannerRecords(value: unknown, drop?: () => void): PlannerRecords {
  const validated = emptyPlannerRecords();
  function invalid() {
    if (!drop) throw new Error("Invalid availability or table footprint record.");
    drop();
  }
  if (!record(value)) {
    invalid();
    return validated;
  }
  const source = value;
  function read<K extends keyof PlannerRecords>(field: K) {
    const records = source[field];
    if (records === undefined) return;
    if (!record(records)) { invalid(); return; }
    validated[field] = Object.fromEntries(Object.entries(records).filter(([key, row]) => {
      if (key.trim() && validRows[field](row)) return true;
      invalid();
      return false;
    })) as PlannerRecords[K];
  }
  read("availability");
  read("fixtures");
  read("layouts");
  return validated;
}

export function importPlannerRecords(current: PlannerRecords, incoming: PlannerRecords | undefined, mode: "merge" | "replace") {
  if (!incoming) return current;
  if (mode === "replace") return incoming;
  return {
    availability: { ...incoming.availability, ...current.availability },
    fixtures: { ...incoming.fixtures, ...current.fixtures },
    layouts: { ...incoming.layouts, ...current.layouts },
  };
}

function overlapsAvailability(range: EventDateRange, blocked: PrivateDate) {
  return overlappingDateRange(blocked, range) !== null;
}

export function blockedDatesForEvent(event: Event, availability: Record<string, PrivateDate>, occurrence?: string) {
  const blocks = Object.values(availability);
  if (!blocks.length) return [];
  const dates = publishedWeekends(event).filter((range) => !occurrence || occurrenceKey(range) === occurrence);
  const matches = blocks.filter((blocked) => dates.some((date) => overlapsAvailability(date, blocked)));
  return [...new Map(matches.map((date) => [occurrenceKey(date), date])).values()]
    .sort((a, b) => occurrenceKey(a).localeCompare(occurrenceKey(b)));
}

export function availabilityMatches(events: readonly Event[], blocked: PrivateDate) {
  const confirmed = events.flatMap((event) => publishedWeekends(event).flatMap((range) =>
    overlapsAvailability(range, blocked) ? [{ event, range, key: occurrenceKey(range) }] : [],
  )).sort((a, b) => a.key.localeCompare(b.key) || a.event.name.localeCompare(b.event.name));
  const estimated = events.filter((event) => !event.scanner_archived && !event.event_status &&
    event.date_status !== "confirmed" && event.estimated_month && overlappingDateRange(blocked, {
      start_date: event.estimated_month + "-01", end_date: monthEnd(event.estimated_month),
    }));
  return { confirmed, estimated };
}

export function publishedTable(option: VendorOption): Dimensions | undefined {
  if (option.basis !== "published" || option.kind !== "package" ||
      !/\btable\b/i.test(option.name) ||
      /\b(?:l[ -](?:table|booth|shaped)|pavilion|shell|space)\b/i.test(option.name)) return;
  const match = option.size.trim().match(/^(\d+(?:\.\d+)?)\s*(cm|m)?\s*[x×]\s*(\d+(?:\.\d+)?)\s*(cm|m)$/i);
  if (!match) return;
  const width = Number(match[1]) * ((match[2] || match[4]).toLowerCase() === "m" ? 100 : 1);
  const depth = Number(match[3]) * (match[4].toLowerCase() === "m" ? 100 : 1);
  if (positive(width) && positive(depth)) return { width, depth };
}

export function tableLayoutKey(eventId: string, optionId: string) {
  return JSON.stringify([eventId, optionId]);
}

export function tableFit(table: Dimensions, fixtures: PlannerRecords["fixtures"], placements: Placement[]) {
  const boxes = placements.flatMap((placement) => {
    const fixture = Object.hasOwn(fixtures, placement.fixture) ? fixtures[placement.fixture] : undefined;
    if (!fixture) return [];
    const { width, depth } = placement.rotated ? { width: fixture.depth, depth: fixture.width } : fixture;
    const { x, y } = placement;
    const overhang = [x < 0 && "left", x + width > table.width && "right",
      y < 0 && "back", y + depth > table.depth && "front"].filter(Boolean);
    return [{ ...placement, name: fixture.name, width, depth, overhang }];
  });
  return boxes.map((box) => ({
    ...box,
    overlaps: boxes.filter((other) => other.id !== box.id &&
      box.x < other.x + other.width && other.x < box.x + box.width &&
      box.y < other.y + other.depth && other.y < box.y + box.depth).map((other) => other.name),
  }));
}
