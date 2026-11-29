import { validDate } from "./dates.js";
import type { Event, EventDateRange } from "./model";

export function ranges(event: Event): EventDateRange[] {
  return event.occurrences?.length ? event.occurrences
    : event.start_date ? [{ start_date: event.start_date, end_date: event.end_date || event.start_date }] : [];
}

export function occurrenceKey({ start_date, end_date }: EventDateRange) {
  return `${start_date}/${end_date}`;
}

export function parseOccurrenceKey(key: string): EventDateRange | undefined {
  const [start_date, end_date, extra] = key.split("/");
  if (validDate(start_date) && validDate(end_date) && start_date <= end_date && extra === undefined)
    return { start_date, end_date };
}

export function weekendQuery(key: string) {
  return `?weekend=${encodeURIComponent(key)}`;
}

export function overlappingDateRange(a: EventDateRange, b: EventDateRange) {
  const start_date = a.start_date > b.start_date ? a.start_date : b.start_date;
  const end_date = a.end_date < b.end_date ? a.end_date : b.end_date;
  return start_date <= end_date ? { start_date, end_date } : null;
}

export function publishedWeekends(event: Event) {
  if (event.date_status !== "confirmed" || event.event_status || event.scanner_archived) return [];
  return [...new Map(ranges(event).map((range) => [occurrenceKey(range), range])).values()]
    .sort((a, b) => occurrenceKey(a).localeCompare(occurrenceKey(b)));
}

export function monthEnd(m: string) {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
}
