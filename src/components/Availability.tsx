import { MonthPreview } from "./MonthPreview";
import { useId, useRef, useState, type FormEvent } from "react";
import { validDate } from "../data";
import type { Event } from "../model";
import { availabilityMatches, type PrivateDate } from "../plannerRecords";
import { formatDateRange, monthLabel, placeLabel } from "../utils";
import { Modal } from "./Modal";

export function Availability({ events, dates, save, open, close, returnFocus }: {
  events: Event[];
  dates: Record<string, PrivateDate>;
  save: (id: string, date?: PrivateDate) => void;
  open: (event: Event, occurrence?: string) => void;
  close: () => void;
  returnFocus: () => HTMLElement | null;
}) {
  const title = useId();
  const [editing, setEditing] = useState<string>();
  const [error, setError] = useState("");
  const add = useRef<HTMLButtonElement>(null);
  const ordered = Object.entries(dates).sort(([, a], [, b]) => a.start_date.localeCompare(b.start_date));
  const [selected, setSelected] = useState(ordered[0]?.[0]);
  const active = selected && dates[selected] ? selected : ordered[0]?.[0];
  const blocked = active ? dates[active] : undefined;
  const overlaps = blocked && availabilityMatches(events, blocked);
  const draft = editing ? dates[editing] : undefined;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const start = fields.get("start");
    const end = fields.get("end") || start;
    if (!validDate(start) || !validDate(end) || end < start) {
      setError("Enter a valid date range. The end must be on or after the start.");
      return;
    }
    const id = editing || crypto.randomUUID();
    save(id, { start_date: start, end_date: end, reason: String(fields.get("reason") ?? "").trim() });
    setSelected(id);
    add.current?.focus();
    setEditing(undefined);
    setError("");
  }
  return <Modal title="My availability" titleId={title} closeLabel="Close availability" close={close}
    returnFocus={returnFocus} className="availability-dialog">
    <p>Private dates in Ho Chi Minh City. Saved on this device and in your JSON backup.</p>
    {ordered.length > 0 && <label className="availability-picker">Blocked date
      <select value={active} onChange={(e) => { setSelected(e.target.value); setEditing(undefined); setError(""); }}>
        {ordered.map(([id, date]) => <option key={id} value={id}>
          {formatDateRange(date.start_date, date.end_date)}{date.reason && ` · ${date.reason}`}
        </option>)}
      </select>
    </label>}
    <div className="availability-actions">
      <button className="button primary" ref={add} onClick={() => { setEditing(""); setError(""); }}>Add private date</button>
      {active && <>
        <button className="button" onClick={() => { setEditing(active); setError(""); }}>Edit date</button>
        <button className="button" onClick={(e) => {
          e.currentTarget.parentElement?.querySelector<HTMLElement>("button")?.focus();
          save(active);
          setEditing(undefined);
        }}>Remove date</button>
      </>}
    </div>
    {editing !== undefined && <form className="availability-form" key={editing} onSubmit={submit}>
      <div className="filter-range">
        <label>From<input name="start" type="date" defaultValue={draft?.start_date} required autoFocus /></label>
        <label>Through (optional)<input name="end" type="date" defaultValue={draft?.end_date} /></label>
      </div>
      <label>Reason (optional)<input name="reason" maxLength={200} defaultValue={draft?.reason} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="availability-actions">
        <button className="button primary" type="submit">Save private date</button>
        <button className="button" type="button" onClick={() => { add.current?.focus(); setEditing(undefined); }}>Cancel</button>
      </div>
    </form>}
    {blocked && overlaps && <>
      <MonthPreview month={blocked.start_date.slice(0, 7)} dates={[]} marked={[blocked]} />
      <section className="availability-results">
        <h3>{overlaps.confirmed.length} confirmed {overlaps.confirmed.length === 1 ? "overlap" : "overlaps"}</h3>
        {!overlaps.confirmed.length && <p>No confirmed events overlap this entry.</p>}
        <ul>{overlaps.confirmed.map(({ event, range, key }) => <li key={`${event.id}:${key}`}>
          <button className="button" onClick={() => open(event, key)}>
            <strong>{event.name}</strong>
            <small>{formatDateRange(range.start_date, range.end_date)} · {range.venue || placeLabel(event)}</small>
          </button>
        </li>)}</ul>
      </section>
      {overlaps.estimated.length > 0 && <section className="availability-results">
        <h3>Same month, check dates</h3>
        <ul>{overlaps.estimated.map((event) => <li key={event.id}>
          <button className="button" onClick={() => open(event)}><strong>{event.name}</strong>
            <small>{monthLabel(event.estimated_month!)} · Estimated</small>
          </button>
        </li>)}</ul>
      </section>}
    </>}
  </Modal>;
}
