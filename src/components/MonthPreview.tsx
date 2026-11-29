import type { EventDateRange } from "../model";
import { monthEnd, monthLabel } from "../utils";

export function MonthPreview({ month, dates, marked }: { month: string; dates: EventDateRange[]; marked: EventDateRange[] }) {
  const first = month + "-01";
  const offset = (new Date(first + "T00:00:00Z").getUTCDay() + 6) % 7;
  const hasDay = (day: string, ranges: EventDateRange[]) => ranges.some((r) => r.start_date <= day && day <= r.end_date);
  return <div className="month-preview" aria-hidden="true">
    <strong>{monthLabel(month)}</strong>
    <div className="month-preview-days">
      {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((day) => <span key={day}>{day}</span>)}
      {Array.from({ length: offset }, (_, index) => <span key={`empty-${index}`} />)}
      {Array.from({ length: Number(monthEnd(month).slice(-2)) }, (_, index) => {
        const day = month + "-" + String(index + 1).padStart(2, "0");
        return <span key={day} data-published={hasDay(day, dates)} data-marked={hasDay(day, marked)}>{index + 1}</span>;
      })}
    </div>
  </div>;
}
