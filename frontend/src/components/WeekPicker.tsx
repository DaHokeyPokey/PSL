import { ChevronLeft, ChevronRight } from "lucide-react";

export interface PickerWeek {
  dates?: string;
  id: string;
  label: string;
}

// ‹ the week › with every week behind the field: the Season page's one week (#693, #785) and the playoff page's results
// (#746). The Commissioner portal's says which of how many it is instead, "Week 2 of 9 · Dec 5 – Dec 11" (#722).
export function WeekPicker({
  className = "",
  isCounted = false,
  isDisabled = false,
  isTall = false,
  onChange,
  weekId,
  weeks
}: {
  className?: string;
  isCounted?: boolean;
  isDisabled?: boolean;
  // The Playoff mockup's picker has 36px controls; the Season page's are 34px.
  isTall?: boolean;
  onChange: (weekId: string) => void;
  weekId: string;
  weeks: PickerWeek[];
}) {
  const index = weeks.findIndex((week) => week.id === weekId);
  const week = weeks[index];
  const previous = weeks[index - 1] ?? null;
  const next = weeks[index + 1] ?? null;
  const stepClass = `button psl-button-icon${isTall ? "" : " psl-button-step"}`;
  return (
    <div className={`psl-season-week-picker${isTall ? " is-tall" : ""}${className}`}>
      <button
        aria-label="Previous week"
        className={stepClass}
        disabled={isDisabled || previous === null}
        onClick={() => previous && onChange(previous.id)}
        type="button"
      >
        <ChevronLeft aria-hidden="true" size={16} />
      </button>
      {isCounted ? (
        <div className="psl-season-week-picker-field is-total">
          <span>
            <span className="psl-season-week-picker-name">{week.label}</span>
            {` of ${weeks.length}`}
            {week.dates ? <span className="psl-text-long">{` · ${week.dates}`}</span> : null}
          </span>
        </div>
      ) : (
        <div className="psl-season-week-picker-field">
          <span aria-hidden="true" className="psl-season-week-picker-name">
            {week.label}
          </span>
          {week.dates ? <span className="psl-season-week-picker-dates">{week.dates}</span> : null}
          <select
            aria-label="Week"
            disabled={isDisabled}
            onChange={(event) => onChange(event.target.value)}
            value={week.id}
          >
            {weeks.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      )}
      <button
        aria-label="Next week"
        className={stepClass}
        disabled={isDisabled || next === null}
        onClick={() => next && onChange(next.id)}
        type="button"
      >
        <ChevronRight aria-hidden="true" size={16} />
      </button>
    </div>
  );
}
