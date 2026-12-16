import { ChevronLeft, ChevronRight } from "lucide-react";

import type { ScheduleMatch, SeasonSchedule } from "../../api/seasons";
import { slotPlayerName } from "../../app/playerName";

export interface ScheduleWeek {
  label: string;
  matches: ScheduleMatch[];
  roundNumber: number;
}

export function ScheduleWeekTable({
  ariaLabel = "Schedule",
  disabled,
  onPageChange,
  pageIndex,
  weeks
}: {
  ariaLabel?: string;
  disabled: boolean;
  onPageChange: (pageIndex: number) => void;
  pageIndex: number;
  weeks: ScheduleWeek[];
}) {
  if (weeks.length === 0) {
    return <p>No weeks scheduled.</p>;
  }

  const safePageIndex = Math.min(Math.max(pageIndex, 0), weeks.length - 1);
  const week = weeks[safePageIndex];

  return (
    <div className="psl-upcoming-schedule-table-wrap">
      <div className="psl-upcoming-schedule-pagination" aria-label="Schedule week pagination">
        <button
          className="button psl-vault-action-button"
          disabled={disabled || safePageIndex === 0}
          onClick={() => onPageChange(safePageIndex - 1)}
          type="button"
        >
          <ChevronLeft aria-hidden="true" size={16} />
          <span>Previous week</span>
        </button>
        <span>{`Week ${safePageIndex + 1} of ${weeks.length}`}</span>
        <button
          className="button psl-vault-action-button"
          disabled={disabled || safePageIndex === weeks.length - 1}
          onClick={() => onPageChange(safePageIndex + 1)}
          type="button"
        >
          <span>Next week</span>
          <ChevronRight aria-hidden="true" size={16} />
        </button>
      </div>
      <table aria-label={ariaLabel} className="table is-fullwidth psl-upcoming-schedule-table">
        <thead>
          <tr>
            <th>Week</th>
            <th>Match</th>
          </tr>
        </thead>
        <tbody>
          {week.matches.length > 0 ? (
            week.matches.map((match) => (
              <tr key={match.id}>
                <td>{week.label}</td>
                <td>{formatScheduleMatch(match)}</td>
              </tr>
            ))
          ) : (
            <tr>
              <td>{week.label}</td>
              <td>No matches this week.</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function buildScheduleWeeks(schedule: SeasonSchedule | null): ScheduleWeek[] {
  if (schedule === null) {
    return [];
  }

  const matchesByRound = new Map<number, ScheduleMatch[]>();
  for (const match of schedule.matches) {
    const matches = matchesByRound.get(match.roundNumber) ?? [];
    matches.push(match);
    matchesByRound.set(match.roundNumber, matches);
  }

  const weeks = schedule.rounds.map((round) => ({
    label: formatScheduleWeekLabel(round.label),
    matches: matchesByRound.get(round.roundNumber) ?? [],
    roundNumber: round.roundNumber
  }));
  const knownRoundNumbers = new Set(weeks.map((week) => week.roundNumber));
  for (const [roundNumber, matches] of matchesByRound.entries()) {
    if (!knownRoundNumbers.has(roundNumber)) {
      weeks.push({
        label: formatScheduleWeekLabel(matches[0]?.roundLabel ?? `Week ${roundNumber}`),
        matches,
        roundNumber
      });
    }
  }

  return weeks.sort((first, second) => first.roundNumber - second.roundNumber);
}

// The schedule tables' match label: the upcoming schedule and the commissioner dashboard (#461).
export function formatScheduleMatch(match: ScheduleMatch): string {
  if (match.isBye) {
    return `${slotPlayerName(match.byePlayer)} has a bye`;
  }
  return `${slotPlayerName(match.playerOne)} vs ${slotPlayerName(match.playerTwo)}`;
}

// The server labels regular-season rounds "Round 3"; players see Weeks (#686). Playoff labels
// ("Playoff Round 1", "Final") don't start with "Round", so they pass through.
export function formatScheduleWeekLabel(value: string): string {
  return value.replace(/^Round\b/i, "Week");
}
