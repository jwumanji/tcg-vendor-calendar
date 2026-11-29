import { isGoing } from "../attendance";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { orderedStages, type RowSort } from "../rows";
import { GoingButton, type SetGoing } from "./GoingButton";
import { PriorityChip } from "./PriorityChip";
import { FindBadges } from "./FindSource";
import type { ScoreResult } from "../scoring";
import { memo, useEffect, useRef, useState } from "react";
import {
  Ban,
  BadgeCheck,
  ChevronDown,
  CircleDollarSign,
  ClipboardCheck,
  ClipboardList,
  CreditCard,
  Send,
  Sparkles,
  Star,
  type LucideIcon,
} from "lucide-react";
import type { Event } from "../model";
import { stages, emptyEntry, type DisplayEntry, type Stage } from "../storage";
import { vendorApplyAction } from "../eventDecision";
import { displayDateLabel, games, gameKey, primaryGameKey } from "../utils";
import { holo } from "../holo";
import {
  EventScheduleCues,
  Logo,
  Place,
  NoteTag,
} from "./EventIdentity";
import { ApplyLink } from "./ApplyLink";
import { EventDates } from "./EventFields";
import { OutreachChip } from "./OutreachChip";

/** Every stage has an icon as well as a label, so stages never rely on colour alone. */
const stageIcons: Record<Stage, LucideIcon> = {
  "Not reviewed": Sparkles,
  Considering: Star,
  Contacted: Send,
  "Quote received": ClipboardList,
  Applied: ClipboardCheck,
  "Need to pay": CreditCard,
  Booked: BadgeCheck,
  Passed: Ban,
  "Too expensive": CircleDollarSign,
};
export function StageBadge({ stage }: { stage: Stage }) {
  const Icon = stageIcons[stage];
  // Plays a small "pop" when the stage changes (alternating names re-trigger the animation).
  const previous = useRef(stage);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    if (previous.current !== stage) {
      previous.current = stage;
      setBump((n) => n + 1);
    }
  }, [stage]);
  return (
    <span
      className={`badge stage${
        bump ? ` bump-${bump % 2 ? "a" : "b"}` : ""
      }`}
      data-stage={stage}
    >
      <Icon size={13} strokeWidth={2.4} aria-hidden="true" />
      {stage}
    </span>
  );
}
export function StagePicker({
  entry: { stage, stageSuggested },
  onChange,
  name,
  id,
  move = false,
}: {
  name: string;
  id?: string;
  move?: boolean;
  entry: DisplayEntry;
  onChange: (stage: Stage) => void;
}) {
  const Icon = stageIcons[stage];
  return (
    <span className="stage-control" data-stage={stage}>
      <Icon className="stage-icon" size={13} strokeWidth={2.4} aria-hidden="true" />
      <select id={id} className="stage-picker" aria-label={`${move ? "Move to stage" : "Pipeline stage"} for ${name}`}
        aria-description={stageSuggested ? `Suggested stage: ${stage}` : undefined}
        value={move || stageSuggested ? "" : stage} onChange={(e) => onChange(e.target.value as Stage)}>
        {(move || stageSuggested) && <option value="" disabled hidden>{move ? "Move to stage" : stage}</option>}
        {stages.map((s) => <option key={s} value={s} disabled={move && s === stage}>{s}</option>)}
      </select>
      <ChevronDown className="stage-chevron" size={13} aria-hidden="true" />
    </span>
  );
}
type PipelineProps = {
  today: string;
  now?: number;
  sort: RowSort;
  events: Event[];
  entries: Record<string, DisplayEntry>;
  scores: Record<string, ScoreResult>;
  open: (event: Event) => void;
  setGoing: SetGoing;
  change: (event: Event, stage: Stage) => void;
  browse?: () => void;
};

export function Pipeline({ sort, events, ...props }: PipelineProps) {
  const mobile = useMediaQuery("(max-width: 720px)");
  const [chosen, setChosen] = useState<Stage>();
  const [keepSource, setKeepSource] = useState<Stage>();
  const [moved, setMoved] = useState<{ name: string; stage: Stage }>();
  const board = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLSelectElement>(null);
  const itemsByStage = new Map(orderedStages(sort).map((stage) => [
    stage, events.filter((e) => (props.entries[e.id] || emptyEntry).stage === stage),
  ]));
  const activeStage = chosen ?? [...itemsByStage].find(([, items]) => items.length)?.[0] ?? stages[0];
  const visibleStages = [...itemsByStage].filter(([stage, items]) =>
    mobile ? stage === activeStage : items.length > 0 || stage === activeStage || stage === keepSource,
  );
  const hiddenEmpty = [...itemsByStage].filter(([stage, items]) =>
    items.length === 0 && !visibleStages.some(([visible]) => visible === stage),
  ).map(([stage]) => stage);
  function focusStage(stage: Stage) {
    requestAnimationFrame(() => {
      const section = board.current?.querySelector<HTMLElement>(`[data-column="${stage}"] > h3`);
      section?.focus({ preventScroll: true });
      section?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }
  function jump(stage: Stage, focus = true) {
    setChosen(stage);
    setKeepSource(undefined);
    if (focus) focusStage(stage);
  }
  return (
    <>
      <div className="pipeline-controls">
        <label>{mobile ? "Pipeline stage" : "Jump to stage"}
          <select ref={picker} value={activeStage} onChange={(e) => jump(e.target.value as Stage, !mobile)}>
            {[...itemsByStage].map(([stage, items]) => <option key={stage} value={stage}>{stage} ({items.length})</option>)}
          </select>
        </label>
        {moved && <div className="pipeline-moved">
          <span role="status">{moved.name} moved to {moved.stage}.</span>
          <button className="button" onClick={() => jump(moved.stage)}>Jump to {moved.stage}</button>
        </div>}
      </div>
      <div className="pipeline" ref={board}>
        {visibleStages.map(([stage, items]) => (
          <PipelineColumn key={stage} stage={stage} items={items} {...props}
            setGoing={(ids, going, occurrence) => {
              const event = items.find(({ id }) => id === ids[0]);
              if (event && going && stage === "Not reviewed") {
                setKeepSource(stage);
                setChosen(stage);
                setMoved({ name: event.name, stage: "Considering" });
                focusStage(stage);
              }
              props.setGoing(ids, going, occurrence);
            }}
            change={(event, destination) => {
              setKeepSource(stage);
              if (mobile) setChosen(stage);
              props.change(event, destination);
              setMoved({ name: event.name, stage: destination });
              focusStage(stage);
            }} />
        ))}
      </div>
      {hiddenEmpty.length > 0 && <p className="pipeline-explainer">
        <button type="button" className="text-button" onClick={() => picker.current?.focus()}>
          {hiddenEmpty.length} empty {hiddenEmpty.length === 1 ? "stage" : "stages"} hidden
        </button>
        {" · "}{hiddenEmpty.join(", ")}
      </p>}
    </>
  );
}

const pipelinePageSize = 6;

function PipelineColumn({
  stage, items, today, now = Date.now(), entries, scores, open, setGoing, change, browse,
}: Omit<PipelineProps, "sort" | "events"> & { stage: Stage; items: Event[] }) {
  const [page, setPage] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(items.length / pipelinePageSize) - 1));
  const start = currentPage * pipelinePageSize;
  const end = Math.min(start + pipelinePageSize, items.length);
  function turnPage(next: number) {
    setPage(next);
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  return (
    <section className="pipeline-column" data-column={stage}>
      <h3 ref={heading} tabIndex={-1}>
        <StageBadge stage={stage} /> <span>{items.length}</span>
      </h3>
      {items.length === 0 && (
        <div className="pipeline-empty">
          <p>{stage === "Considering" ? "Mark an event Going to see it here." : `Set an event’s stage to ${stage} to see it here.`}</p>
          {browse && <button className="text-button" onClick={browse}>Browse events</button>}
        </div>
      )}
      {items.slice(start, end).map((e) => (
        <PipelineCard today={today} now={now} key={e.id} e={e} entries={entries}
          score={scores[e.id]} stage={stage} going={isGoing(e, entries[e.id])}
          setGoing={setGoing} hasNote={!!entries[e.id]?.note.trim()} open={open} change={change} />
      ))}
      {items.length > pipelinePageSize && (
        <nav className="pipeline-pagination" aria-label={stage + " pages"}>
          <span role="status">{start + 1}–{end} of {items.length}</span>
          {start > 0 && <button className="button" onClick={() => turnPage(currentPage - 1)}>Previous</button>}
          {end < items.length && (
            <button className="button" onClick={() => turnPage(currentPage + 1)}>
              Show {Math.min(pipelinePageSize, items.length - end)} more
            </button>
          )}
        </nav>
      )}
    </section>
  );
}

/**
 * Compact Holo Vault card. The title button is stretched over the card to open
 * the detail panel; the stage select and price prompt sit above it (z-index) so
 * no interactive element is nested inside another.
 */
const PipelineCard = memo(function PipelineCard({
  today,
  now,
  e,
  stage,
  going,
  hasNote,
  entries,
  score,
  open,
  setGoing,
  change,
}: {
  today: string;
  now: number;
  e: Event;
  stage: Stage;
  going: boolean;
  hasNote: boolean;
  entries: Record<string, DisplayEntry>;
  score: ScoreResult;
  open: (event: Event) => void;
  setGoing: SetGoing;
  change: (event: Event, stage: Stage) => void;
}) {
  const primary = games(e)[0];
  const application = vendorApplyAction(e, now);
  const date = displayDateLabel(e, today);
  return (
    <article
      className={`pipeline-card holo status-${e.date_status}`}
      data-game={primaryGameKey(e)}
      data-going={going}
      data-event-id={e.id}
      {...holo}
    >
      <span className="pcard-edge" aria-hidden="true" />
      <div className="pcard-top">
        <Logo e={e} />
        <h4 className="pcard-title">
          <button className="stretched-button" onClick={() => open(e)}>
            {e.name}
            <span className="sr-only">
              {" "}
              · {date}
              {hasNote ? " · has notes" : ""}
            </span>
          </button>
        </h4>
        <GoingButton e={e} going={going} setGoing={setGoing} />
      </div>
      <div className="pcard-meta">
        <span className="pcard-line pcard-date">
          <EventDates e={e} date={date} />
          <EventScheduleCues event={e} score={score} entries={entries} />
        </span>
        <span className="pcard-line">
          <Place e={e} />
        </span>
      </div>
      <div className="pcard-tags">
        <PriorityChip result={score} />
        <OutreachChip outreach={e.outreach} />
        <FindBadges e={e} />
        <span className="game-tag" data-game={gameKey(primary)}>
          {primary}
        </span>
        {hasNote && <NoteTag />}
      </div>
      <div className="pcard-actions">
        <StagePicker move
          name={e.name}
          entry={entries[e.id] || emptyEntry}
          onChange={(s) => change(e, s)}
        />

        {application && <ApplyLink action={application} name={e.name} compact />}
        {stage === "Too expensive" && (
          <button className="text-button" onClick={() => open(e)}>
            Add booth price →
          </button>
        )}
      </div>
    </article>
  );
});
