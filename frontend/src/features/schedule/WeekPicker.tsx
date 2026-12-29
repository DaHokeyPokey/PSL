import { ChevronLeft, ChevronRight } from "lucide-react";

import { formatWeekDates } from "../../app/formatTime";

interface PickerWeek {
  id: string;
  roundNumber: number;
  roundStartDate: string | null;
}

// A week and its dates between the steps to the one before and after. The Season page's opens the browser's own list of
// weeks (#785); the Commissioner portal's says which of how many it is, "Week 2 of 9 · Dec 5 – Dec 11" (#722).
export function WeekPicker<Week extends PickerWeek>({
  isDisabled = false,
  onChange,
  variant = "list",
  week,
  weeks
}: {
  isDisabled?: boolean;
  onChange: (weekId: string) => void;
  variant?: "list" | "total";
  week: Week;
  weeks: Week[];
}) {
  const index = weeks.indexOf(week);
  const previous = weeks[index - 1] ?? null;
  const next = weeks[index + 1] ?? null;
  const name = `Week ${week.roundNumber}`;
  const dates = formatWeekDates(week.roundStartDate);
  return (
    <div className="psl-season-week-picker">
      <button
        aria-label="Previous week"
        className="button psl-button-icon psl-button-step"
        disabled={isDisabled || previous === null}
        onClick={() => previous && onChange(previous.id)}
        type="button"
      >
        <ChevronLeft aria-hidden="true" size={16} />
      </button>
      {variant === "total" ? (
        <div className="psl-season-week-picker-field is-total">
          <span>
            <span className="psl-season-week-picker-name">{name}</span>
            {` of ${weeks.length}`}
            <span className="psl-text-long">{` · ${dates}`}</span>
          </span>
        </div>
      ) : (
        <div className="psl-season-week-picker-field">
          <span aria-hidden="true" className="psl-season-week-picker-name">
            {name}
          </span>
          <span className="psl-season-week-picker-dates">{dates}</span>
          <select aria-label="Week" onChange={(event) => onChange(event.target.value)} value={week.id}>
            {weeks.map((option) => (
              <option key={option.id} value={option.id}>
                {`Week ${option.roundNumber}`}
              </option>
            ))}
          </select>
        </div>
      )}
      <button
        aria-label="Next week"
        className="button psl-button-icon psl-button-step"
        disabled={isDisabled || next === null}
        onClick={() => next && onChange(next.id)}
        type="button"
      >
        <ChevronRight aria-hidden="true" size={16} />
      </button>
    </div>
  );
}
