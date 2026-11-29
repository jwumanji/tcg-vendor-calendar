import { goingWeekends, isGoing } from "../attendance";
import { GoingButton, type SetGoing } from "./GoingButton";
import { PriorityChip } from "./PriorityChip";
import type { ScoreResult } from "../scoring";
import { memo } from "react";
import type { Event } from "../model";
import type { OptionalColumn } from "../rows";
import type { DisplayEntry, Entries, Stage } from "../storage";
import { vendorApplyAction } from "../eventDecision";
import { displayDateLabel, formatDateRange, occurrenceKey, primaryGameKey, ranges, upcoming } from "../utils";
import { holo } from "../holo";
import {
  EventScheduleCues,
  Logo,
  Place,
  NoteTag,
} from "./EventIdentity";
import { StagePicker } from "./Pipeline";
import { ApplyLink } from "./ApplyLink";
import { VendorPriceCue } from "./VendorPriceCue";
import { EventDates, OptionalEventField } from "./EventFields";
import { SelectEvent, type EventSelection } from "./EventSelection";
import { EventMenu } from "./EventMenu";
import { CompareToggle } from "./CompareToggle";
import type { CompareSelection } from "../compare";
export const EventCard = memo(function EventCard({
  e,
  entry,
  entries,
  score,
  setGoing,
  setStage,
  today,
  now = Date.now(),
  occurrence,
  dateLabel,
  titleLevel = 3,
  columns = [],
  selection,
  comparison,
  open,
}: {
  e: Event;
  entry: DisplayEntry;
  entries: Entries;
  score: ScoreResult;
  setGoing: SetGoing;
  setStage: (id: string, stage: Stage) => void;
  today: string;
  now?: number;
  occurrence?: string;
  dateLabel?: string;
  titleLevel?: 3 | 4;
  columns?: OptionalColumn[];
  selection?: EventSelection;
  comparison?: CompareSelection;
  open: (e: Event, occurrence?: string) => void;
}) {
  const Title = titleLevel === 4 ? "h4" : "h3";
  const application = vendorApplyAction(e, now);
  const shown = occurrence && ranges(e).find((range) => occurrenceKey(range) === occurrence);
  const marked = shown
    ? goingWeekends(e, entry).some((range) => occurrenceKey(range) === occurrence)
    : isGoing(e, entry);
  const date = shown ? formatDateRange(shown.start_date, shown.end_date) : dateLabel ?? displayDateLabel(e, today);
  return (
    <article
      className={`event-card holo status-${e.date_status}`}
      data-game={primaryGameKey(e)}
      data-event-status={e.event_status}
      data-going={marked}
      data-selected={selection?.selected.has(e.id)}
      data-event-id={e.id}
      data-occurrence={shown ? occurrence : undefined}
      {...holo}
    >
      <Logo e={e} size="row" />
      <div className="card-details">
        <div className="card-heading">
          <Title className="card-title">
            <button className="stretched-button"
              aria-pressed={selection?.selected.has(e.id)}
              onClick={(ev) => selection ? selection.toggle(e.id, ev.shiftKey) : open(e, occurrence)}>
              {e.name}
              <span className="sr-only"> · {date} · {entry.stage}</span>
            </button>
          </Title>
          <div className="card-utilities">
            {selection && <div className="card-select"><SelectEvent e={e} selection={selection} /></div>}
            {!selection && <GoingButton e={e} going={marked} setGoing={setGoing} occurrence={occurrence} />}
          </div>
        </div>
        <div className="card-when">
          <EventDates e={e} date={date} />
          <EventScheduleCues event={e} occurrence={occurrence} score={score} entries={entries} />
        </div>
        <div className="card-location"><Place e={e} /></div>
        <div className="card-tags">
          <PriorityChip result={score} />
          {e.size_tier && <span className="source-chip">Size {e.size_tier}{e.size_tier_estimated && " estimated"}</span>}

          {e.is_new_find && <span className="source-chip new-find">New find</span>}
          {entry.note.trim() && <NoteTag />}
          {!upcoming(e, today) && <span className="source-chip">Past</span>}
          <VendorPriceCue event={e} now={now} />
        </div>
        {columns.map((field) => (
          <div className={`card-option card-option-${field}`} key={field}>
            {field === "notes" && <strong>Notes · </strong>}
            <OptionalEventField field={field} e={e} entry={entry} selecting={Boolean(selection)} />
          </div>
        ))}
        <div className="card-actions">
          <StagePicker name={e.name} entry={entry} onChange={(stage) => setStage(e.id, stage)} />
          {selection && marked && <span className="going-marker">Going</span>}
          {application && <ApplyLink action={application} name={e.name} compact />}
          {comparison && <EventMenu event={e} comparison={comparison} />}
          {comparison && comparison.pins.length > 0 && <CompareToggle event={e} selection={comparison} />}
        </div>
      </div>
    </article>
  );
});
