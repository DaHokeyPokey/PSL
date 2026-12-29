import type { ScheduleMatch, SeasonSchedule } from "../../api/seasons";
import { slotPlayerName } from "../../app/playerName";

export interface ScheduleWeek {
  id: string;
  label: string;
  matches: ScheduleMatch[];
  roundNumber: number;
  roundStartDate: string | null;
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

  const weeks: ScheduleWeek[] = schedule.rounds.map((round) => ({
    id: round.id,
    label: formatScheduleWeekLabel(round.label),
    matches: matchesByRound.get(round.roundNumber) ?? [],
    roundNumber: round.roundNumber,
    roundStartDate: round.roundStartDate
  }));
  const knownRoundNumbers = new Set(weeks.map((week) => week.roundNumber));
  for (const [roundNumber, matches] of matchesByRound.entries()) {
    if (!knownRoundNumbers.has(roundNumber)) {
      weeks.push({
        id: `round-${roundNumber}`,
        label: formatScheduleWeekLabel(matches[0]?.roundLabel ?? `Week ${roundNumber}`),
        matches,
        roundNumber,
        roundStartDate: matches[0]?.roundStartDate ?? null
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
