import { useRef, useState, type ReactNode, type SetStateAction } from "react";
import { RotateCcw } from "lucide-react";
import type { Filters } from "../model";
import { stages } from "../storage";
import { gameRules, type CountryOption } from "../utils";
import { CountryFlag } from "./EventIdentity";

export const statusLabels: Record<string, string> = {
  "": "All statuses",
  confirmed: "Confirmed",
  estimated: "Estimated",
  tba: "Dates not announced",
  cancelled: "Cancelled",
  postponed: "Postponed",
};

export const firstHalfSeason = { from: "2027-01-01", to: "2027-06-30", label: "Jan–Jun 2027" };
export function hasFirstHalfSeason({ from, to }: Pick<Filters, "from" | "to">) {
  return from === firstHalfSeason.from && to === firstHalfSeason.to;
}
const sizes = { "": "All sizes", S: "S", M: "M", L: "L", XL: "XL", large: "Large shows (L + XL)" };

export function FilterContents({ countries, filters, set, setFilters, reset, activeCount,
  showPassed, setShowPassed, matchCount, compact, close }: {
  countries: CountryOption[];
  filters: Filters;
  set: <K extends keyof Filters>(key: K, value: Filters[K]) => void;
  setFilters: (update: SetStateAction<Filters>) => void;
  reset: () => void;
  activeCount: number;
  showPassed: boolean;
  setShowPassed: (value: boolean) => void;
  matchCount: number;
  compact: boolean;
  close: () => void;
}) {
  const [active, setActive] = useState(0);
  const showResults = useRef<HTMLButtonElement>(null);
  const seasonActive = hasFirstHalfSeason(filters);
  function toggle<K extends "countries" | "games" | "stages">(key: K, value: Filters[K][number]) {
    setFilters((current) => {
      const values: readonly string[] = current[key];
      return { ...current, [key]: values.includes(value) ? values.filter((item) => item !== value) : [...values, value] };
    });
  }
  const categories: { label: string; summary: string; fields: ReactNode }[] = [
    {
      label: "Dates & show size",
      summary: [seasonActive ? firstHalfSeason.label : filters.from || filters.to ? "Date range" : "", sizes[filters.size as keyof typeof sizes]].filter(Boolean).join(" · "),
      fields: <>
        <div className="season-shortcuts">
          <button className="button" aria-pressed={seasonActive} onClick={() => setFilters((f) => ({
            ...f, from: seasonActive ? "" : firstHalfSeason.from, to: seasonActive ? "" : firstHalfSeason.to,
          }))}>{firstHalfSeason.label}</button>
          <button className="button" aria-pressed={filters.size === "large"}
            onClick={() => set("size", filters.size === "large" ? "" : "large")}>Large shows (L + XL)</button>
        </div>
        <div className="filter-range">
          <label>From<input type="date" value={filters.from} onChange={(e) => set("from", e.target.value)} /></label>
          <label>To<input type="date" value={filters.to} onChange={(e) => set("to", e.target.value)} /></label>
        </div>
        <label className="check"><input type="checkbox" checked={filters.tba} onChange={(e) => set("tba", e.target.checked)} />Include unannounced dates</label>
        <label>Show size<select value={filters.size} onChange={(e) => set("size", e.target.value)}>
          {Object.entries(sizes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </>,
    },
    {
      label: "Countries & markets",
      summary: filters.countries.join(", ") || (filters.priority === "any" ? "All" : "Key markets"),
      fields: <>
        <label>Key market<select value={filters.priority} onChange={(e) => set("priority", e.target.value)}>
          <option value="any">All markets</option>
          <option value="top">Hong Kong & Singapore</option>
          <option value="high">Malaysia, Hong Kong & Singapore</option>
        </select></label>
        <div className="check-scroll">{countries.map((option) => (
          <label key={option.name} className="check">
            <input type="checkbox" checked={filters.countries.includes(option.name)} onChange={() => toggle("countries", option.name)} />
            <CountryFlag code={option.code} /> {option.name} ({option.count})
          </label>
        ))}</div>
      </>,
    },
    {
      label: "Games",
      summary: filters.games.join(", ") || "All",
      fields: <div className="check-scroll">{[...gameRules.map(([game]) => game), "Other"].map((game) => (
        <label key={game} className="check">
          <input type="checkbox" checked={filters.games.includes(game)} onChange={() => toggle("games", game)} />{game}
        </label>
      ))}</div>,
    },
    {
      label: "Schedule status",
      summary: statusLabels[filters.status],
      fields: <label>Status<select value={filters.status} onChange={(e) => set("status", e.target.value)}>
        {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>,
    },
    {
      label: "Priority & stage",
      summary: [filters.minTier === "must" ? "Must-do" : filters.minTier === "strong" ? "Strong+" : "",
        filters.score ? `Fit score ≥ ${filters.score}` : "", ...filters.stages, showPassed ? "Includes passed" : ""].filter(Boolean).join(", ") || "Any",
      fields: <>
        <label>Priority<select value={filters.minTier} onChange={(e) => set("minTier", e.target.value as Filters["minTier"])}>
          <option value="any">Any</option><option value="strong">Strong+</option><option value="must">Must-do only</option>
        </select></label>
        <label>Minimum fit score · {filters.score}<input type="range" min="0" max="100"
          value={filters.score} onChange={(e) => set("score", Number(e.target.value))} /></label>
        <label className="check"><input type="checkbox" checked={showPassed} onChange={(e) => setShowPassed(e.target.checked)} />
          Show passed / too expensive
        </label>
        <fieldset><legend>Pipeline stages</legend>{stages.map((stage) => (
          <label className="check" key={stage}>
            <input type="checkbox" checked={filters.stages.includes(stage)} onChange={() => toggle("stages", stage)} />{stage}
          </label>
        ))}</fieldset>
      </>,
    },
  ];
  return <>
    {compact ? <div className="filter-categories mobile">
      {categories.map(({ label, summary, fields }, index) => (
        <section className="filter-category" key={label}>
          <button className="button" aria-expanded={active === index} aria-controls={`filter-category-${index}`}
            onClick={() => setActive(active === index ? -1 : index)}>{label}<small>{summary}</small></button>
          <div className="filter-fields" id={`filter-category-${index}`} hidden={active !== index}>{fields}</div>
        </section>
      ))}
    </div> : <div className="filter-categories desktop">
      <nav aria-label="Filter categories">{categories.map(({ label }, index) => (
        <button className="button" key={label} aria-pressed={active === index} onClick={() => setActive(index)}>{label}</button>
      ))}</nav>
      <section className="filter-fields" aria-label={categories[active].label}>
        <h4>{categories[active].label}</h4>
        {categories[active].fields}
      </section>
    </div>}
    <div className="filter-foot">
      <button className="button" disabled={!activeCount} onClick={() => { reset(); showResults.current?.focus(); }}>
        <RotateCcw size={16} aria-hidden="true" /> Reset filters
      </button>
      <button className="button primary" ref={showResults} onClick={close}>
        Show {matchCount} {matchCount === 1 ? "event" : "events"}
      </button>
      <span className="sr-only" role="status">{matchCount} matching results</span>
    </div>
  </>;
}
