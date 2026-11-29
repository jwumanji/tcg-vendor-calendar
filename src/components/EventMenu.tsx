import { Ellipsis } from "lucide-react";
import type { CompareSelection } from "../compare";
import type { Event } from "../model";
import { CompareToggle } from "./CompareToggle";

export function EventMenu({ event, comparison }: { event: Event; comparison: CompareSelection }) {
  function close(menu: HTMLDetailsElement) {
    menu.open = false;
    menu.querySelector("summary")?.focus();
  }
  return (
    <details className="event-menu" onClick={(e) => e.stopPropagation()}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        close(e.currentTarget);
      }}>
      <summary className="button" aria-label={`Actions for ${event.name}`}><Ellipsis size={18} aria-hidden="true" /></summary>
      <div className="event-menu-panel">
        <CompareToggle event={event} selection={comparison} onToggle={(button) => close(button.closest("details")!)} />
      </div>
    </details>
  );
}
