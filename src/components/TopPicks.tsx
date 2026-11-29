import { isGoing } from "../attendance";
import { Gem } from "lucide-react";
import type { Event } from "../model";
import { compareByScore, TIER_THRESHOLDS, type ScoreResult } from "../scoring";
import type { RowSort } from "../rows";
import { emptyEntry, type Entries } from "../storage";
import {
  displayDateLabel,
  isUndated,
  primaryGameKey,
  upcoming,
} from "../utils";
import { holo } from "../holo";
import { EmptyState } from "./EmptyState";
import { EventScheduleCues, Logo, NoteTag, Place, ScheduleBadge } from "./EventIdentity";
import { FindBadges } from "./FindSource";
import { GoingButton, type SetGoing } from "./GoingButton";
import { StageBadge } from "./Pipeline";
import { PriorityChip } from "./PriorityChip";

export function topPickRanks(events: Event[], scores: Record<string, ScoreResult>, today: string) {
  const top = events
    .filter((event) => event.event_status !== "cancelled" && !isUndated(event) && upcoming(event, today))
    .sort((a, b) => compareByScore(scores[a.id], scores[b.id]))
    .slice(0, 12);
  return new Map(top.map((event, index) => [event.id, index + 1]));
}

export function TopPicks({
  events,
  ranks: providedRanks,
  sort,
  today,
  scores,
  entries,
  setGoing,
  open,
}: {
  events: Event[];
  ranks?: ReadonlyMap<string, number>;
  sort?: RowSort;
  today: string;
  scores: Record<string, ScoreResult>;
  entries: Entries;
  setGoing: SetGoing;
  open: (e: Event) => void;
}) {
  const ranks = providedRanks ?? topPickRanks(events, scores, today);
  const picks = events.filter((event) => ranks.has(event.id));
  if (sort?.key === "priority") {
    const direction = sort.direction === "desc" ? 1 : -1;
    picks.sort((a, b) => direction * (ranks.get(a.id)! - ranks.get(b.id)!));
  }
  return (
    <section className="overview">
      <div className="picks">
        {ranks.size === 0 && (
          <EmptyState icon={Gem} title="No scored events to show">
            Upcoming events with announced or estimated dates appear here.
          </EmptyState>
        )}
        <div className="pick-grid">
          {picks.map((e) => (
            <article
              className="pick holo"
              key={e.id}
              data-going={isGoing(e, entries[e.id])}
              data-game={primaryGameKey(e)}
              {...holo}
            >
              <div className="pick-meta">
                <Logo e={e} />
                <PriorityChip result={scores[e.id]} />
                <span className="pick-rank-label">Rank {ranks.get(e.id)}</span>
                <GoingButton
                  e={e}
                  going={isGoing(e, entries[e.id])}
                  setGoing={setGoing}
                />
              </div>
              <h3>
                <button className="stretched-button" onClick={() => open(e)}>
                  {e.name}
                  <span className="sr-only">
                    {" "}
                    · Priority rank {ranks.get(e.id)} · {displayDateLabel(e, today)} · {(entries[e.id] || emptyEntry).stage}
                  </span>
                </button>
              </h3>
              <ScheduleBadge e={e} />
              <StageBadge stage={(entries[e.id] || emptyEntry).stage} />
              {entries[e.id]?.note.trim() && <NoteTag />}
              <FindBadges e={e} />
              <p>
                <Place e={e} />
                <span>· {displayDateLabel(e, today)}</span>
              </p>
              <EventScheduleCues event={e} score={scores[e.id]} entries={entries} />
            </article>
          ))}
        </div>
        <ul className="priority-legend" aria-label="Priority score tiers">
          {[
            ["Must-do", TIER_THRESHOLDS.must + "+", "must"],
            [
              "Strong",
              `${TIER_THRESHOLDS.strong}–${TIER_THRESHOLDS.must - 1}`,
              "strong",
            ],
            [
              "Maybe",
              `${TIER_THRESHOLDS.maybe}–${TIER_THRESHOLDS.strong - 1}`,
              "maybe",
            ],
            ["Skip", `under ${TIER_THRESHOLDS.maybe}`, "skip"],
          ].map(([label, range, tier]) => (
            <li key={label}>
              <i className={`priority-${tier}`} aria-hidden="true" />
              {label}
              <span>{range}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
