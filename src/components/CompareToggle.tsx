import { useId } from "react";
import { Pin } from "lucide-react";
import { MAX_COMPARE_PINS, type CompareSelection } from "../compare";
import type { Event } from "../model";

export function CompareToggle({ event, selection, onToggle }: { event: Event; selection: CompareSelection; onToggle?: (button: HTMLButtonElement) => void }) {
  const hintId = useId();
  const pinned = selection.pins.some(({ id }) => id === event.id);
  const full = !pinned && selection.pins.length >= MAX_COMPARE_PINS;
  return (
    <button
      type="button"
      className="button compare-toggle"
      aria-label={`${pinned ? "Unpin" : "Pin"} ${event.name} for comparison`}
      aria-pressed={pinned}
      aria-disabled={full || undefined}
      aria-describedby={full ? hintId : undefined}
      onClick={(ev) => {
        ev.stopPropagation();
        if (!full) {
          if (pinned && selection.pins.length === 1) ev.currentTarget.closest("[data-event-id]")?.querySelector<HTMLElement>(".event-menu summary")?.focus();
          onToggle?.(ev.currentTarget);
          selection.toggle(event);
        }
      }}
    >
      <span className="compare-toggle-label"><Pin size={15} aria-hidden="true" /> {pinned ? "Unpin" : "Pin"}</span>
      {full && <small className="sr-only" id={hintId}>Remove one to pin another</small>}
    </button>
  );
}
