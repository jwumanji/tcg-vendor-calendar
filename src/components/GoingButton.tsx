import { MonthPreview } from "./MonthPreview";
import { Check, Plus } from "lucide-react";
import { createContext, useContext, useId, useState } from "react";
import { goingWeekends, isGoing, weekendsToReview } from "../attendance";
import type { Event } from "../model";
import { occurrenceKey, publishedWeekends, ranges } from "../occurrences";
import type { PrivateDate } from "../plannerRecords";
import type { Entries } from "../storage";
import { dateLabel, formatDateRange } from "../utils";
import { Modal } from "./Modal";

export type SetGoing = (ids: readonly string[], going: boolean, occurrence?: string) => void;

export const AttendanceContext = createContext<{
  events: ReadonlyMap<string, Event>;
  entries: Entries;
  attending: Event[];
  today: string;
  availability: Record<string, PrivateDate>;
  blockedGoing?: { ids: string[]; occurrence?: string; label: string };
} | null>(null);

function AttendanceToggle({ label, name, marked, toggle, compact }: {
  label: string; name: string; marked: boolean; toggle: () => void; compact?: boolean;
}) {
  const Icon = marked ? Check : Plus;
  return <button type="button" className={compact ? "going-button compact" : "going-button"}
    aria-label={`${label}: ${name}`} aria-pressed={marked}
    onClick={(event) => {
      event.stopPropagation();
      event.currentTarget.focus({ preventScroll: true });
      toggle();
    }}>
    <Icon size={16} strokeWidth={2.4} aria-hidden="true" /> <span>{label}</span>
  </button>;
}

export function GoingButton({ e, going, setGoing, compact = false, occurrence }: {
  e: { id: string; name: string };
  going: boolean;
  setGoing: SetGoing;
  compact?: boolean;
  occurrence?: string;
}) {
  const context = useContext(AttendanceContext);
  const event = context?.events.get(e.id);
  const entry = context?.entries[e.id];
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState<string>();
  const id = useId();
  if (!context || !event) return <AttendanceToggle name={e.name} label="Going" marked={going} compact={compact}
    toggle={() => setGoing([e.id], !going)} />;
  const dates = publishedWeekends(event);
  const chosen = goingWeekends(event, entry);
  const review = weekendsToReview(event, entry);
  const displayed = occurrence && dates.find((range) => occurrenceKey(range) === occurrence ||
    dateLabel({ ...event, ...range }) === occurrence);
  const series = ranges(event).length > 1;
  const wholeSeries = series && entry?.going && !entry.weekends;
  const label = wholeSeries ? "Whole series" : series && dates.length ? `${chosen.length} of ${dates.length} Going` : "Review dates";
  if (displayed || (!series && !review.length)) {
    const marked = displayed
      ? chosen.some((range) => occurrenceKey(range) === occurrenceKey(displayed))
      : isGoing(event, entry);
    if (!displayed && (event.event_status || event.scanner_archived)) return (
      <button type="button" className="going-button" disabled aria-label={`Going unavailable while dates are on hold: ${e.name}`}>
        <Plus size={16} aria-hidden="true" /> Going
      </button>
    );
    return <AttendanceToggle name={e.name} label="Going" marked={marked} compact={compact}
      toggle={() => setGoing([e.id], !marked, displayed ? occurrenceKey(displayed) : undefined)} />;
  }
  return <>
    <button type="button" className="going-button weekend-trigger" aria-haspopup="dialog" data-marked={chosen.length > 0}
      aria-label={`${label}: ${e.name}`}
      onClick={(action) => { action.stopPropagation(); setOpen(true); }}>
      {label}{review.length > 0 && series && label !== "Review dates" && <span className="weekend-review-label">Review dates</span>}
    </button>
    {open && <Modal title="Choose weekends" titleId={id} closeLabel="Close weekend picker"
      className="weekend-dialog" close={() => setOpen(false)}>
      <p><strong>{e.name}</strong></p>
      <p role="status">{wholeSeries ? "Whole series · " : ""}{chosen.length} of {dates.length} weekends Going
        {context.blockedGoing?.occurrence && context.blockedGoing.ids.includes(e.id) && <> · {context.blockedGoing.label}</>}
      </p>
      {wholeSeries && dates.length > 0 && <p>Change a weekend below to save individual dates.</p>}
      {!dates.length && <p>There are no confirmed published dates available.</p>}
      {!dates.length && wholeSeries && <button className="button" onClick={() => {
        setOpen(false);
        setGoing([e.id], false);
      }}>Unmark whole series</button>}
      <div className="weekend-picker-layout">
        {dates.length > 0 && <MonthPreview month={month ?? (chosen[0] ?? dates[0]).start_date.slice(0, 7)} dates={dates} marked={chosen} />}
        <ul className="weekend-list" aria-label="Published dates">
        {dates.map((range) => {
          const key = occurrenceKey(range);
          const date = formatDateRange(range.start_date, range.end_date);
          const marked = chosen.some((value) => occurrenceKey(value) === key);
          return <li key={key}>
            <div><strong>{date}</strong><small>Confirmed{range.venue && ` · ${range.venue}`}</small></div>
            <AttendanceToggle label="Going" name={date} marked={marked} toggle={() => { setMonth(range.start_date.slice(0, 7)); setGoing([e.id], !marked, key); }} />
          </li>;
        })}
        </ul>
      </div>
      {review.length > 0 && <section className="weekend-review" aria-label="Dates to review">
        <p>These marked dates moved or were withdrawn. Review the published dates above.</p>
        <ul className="weekend-list">{review.map((key) => {
          const [start, end] = key.split("/");
          const date = formatDateRange(start, end);
          return <li key={key}><span>{date}</span>
            <button className="button" aria-label={`Remove old date ${date}`} onClick={(action) => {
              action.currentTarget.closest("dialog")?.querySelector<HTMLElement>(".weekend-done")?.focus();
              if (review.length === 1 && !series) setOpen(false);
              setGoing([e.id], false, key);
            }}>Remove</button>
          </li>;
        })}</ul>
      </section>}
      <button className="button primary weekend-done" onClick={() => setOpen(false)}>Done</button>
    </Modal>}
  </>;
}
