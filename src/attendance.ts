import type { Event } from "./model";
import { occurrenceKey, publishedWeekends } from "./occurrences.js";
import type { Entry } from "./storage";

type Attendance = Pick<Entry, "going" | "weekends">;

export function goingWeekends(event: Event, entry?: Attendance) {
  if (!entry?.going) return [];
  const published = publishedWeekends(event);
  return entry.weekends ? published.filter((range) => entry.weekends!.includes(occurrenceKey(range))) : published;
}

export function weekendsToReview(event: Event, entry?: Attendance) {
  if (!entry?.going || !entry.weekends) return [];
  const published = new Set(publishedWeekends(event).map(occurrenceKey));
  return entry.weekends.filter((key) => !published.has(key));
}

export function isGoing(event: Event, entry?: Attendance) {
  if (!entry?.going) return false;
  if (entry.weekends || event.date_status === "confirmed") return goingWeekends(event, entry).length > 0;
  return !event.event_status && !event.scanner_archived;
}

export function occurrenceChoices(event: Event, entry: Attendance, going: boolean, key?: string) {
  const published = publishedWeekends(event).map(occurrenceKey);
  if (!key) {
    if (!going) return entry.going || entry.weekends ? [] : undefined;
    if (!entry.weekends && (entry.going || !published.length)) return undefined;
    return [...new Set([...published, ...(entry.weekends ?? [])])].sort();
  }
  const selected = new Set(entry.weekends ?? (entry.going ? published : []));
  if (going && published.includes(key)) selected.add(key);
  if (!going) selected.delete(key);
  return [...selected].sort();
}
