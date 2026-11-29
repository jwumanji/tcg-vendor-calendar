import { goingWeekends } from "./attendance.js";
import type { Event } from "./model";
import { occurrenceKey, weekendQuery } from "./occurrences.js";
import type { Entries, MilestoneEdits } from "./storage";

export const syncPath = "/api/calendar/sync";
export const syncFeedPath = "/api/calendar/feed.ics";
export const calendarOrigin = "https://planner.grailfoxtcg.com";
export const calendarZone = "Asia/Ho_Chi_Minh";

export const syncTypes = ["going", "deadline", "payment"] as const;
export type SyncItem = {
  id: string;
  type: typeof syncTypes[number];
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  url: string;
};
export type SyncSnapshot = {
  version: 1;
  timeZone: typeof calendarZone;
  updatedAt: string | null;
  items: SyncItem[];
};

function nextDay(date: string) {
  const result = new Date(date + "T00:00:00Z");
  result.setUTCDate(result.getUTCDate() + 1);
  return result.toISOString().split("T")[0];
}

export function buildSyncItems(events: readonly Event[], entries: Entries, localMilestones: MilestoneEdits = {}): SyncItem[] {
  return events.flatMap((event) => {
    if (event.event_status || event.scanner_archived) return [];
    const id = encodeURIComponent(event.id);
    const url = `${calendarOrigin}/event/${id}`;
    const going = goingWeekends(event, entries[event.id]).map((range): SyncItem => {
      const key = occurrenceKey(range);
      return {
        id: `going:${id}:${key}`, type: "going", title: event.name,
        start: range.start_date, end: nextDay(range.end_date), allDay: true,
        url: url + weekendQuery(key),
      };
    });
    const milestones = event.vendor_milestones?.flatMap((milestone): SyncItem[] => {
      const type = milestone.type === "application_closes" ? "deadline" : milestone.type === "payment_due" ? "payment" : undefined;
      const recorded = Object.hasOwn(localMilestones, event.id) && localMilestones[event.id].some((item) => item.id === milestone.id);
      if (!type || (!milestone.verified && !recorded)) return [];
      const allDay = milestone.at.length === 10;
      return [{
        id: `${type}:${id}:${encodeURIComponent(milestone.id)}`, type,
        title: event.name + (type === "deadline" ? " — Apply by" : " — Payment due"),
        start: milestone.at, end: allDay ? nextDay(milestone.at) : milestone.at, allDay, url,
      }];
    }) ?? [];
    return [...going, ...milestones];
  }).sort((a, b) => a.id.localeCompare(b.id));
}
