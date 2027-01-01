import type { SeasonDetail } from "../../api/seasons";

// The settings a new season starts with, and the value a settings form sends for a bad number.
// The create form, the upcoming season editor and the portal's Manage Season section all read them here (#461, #521).
export const SEASON_SETTING_DEFAULTS = {
  businessTimezone: "America/New_York",
  deckMinimumSize: 40,
  initialPackCount: 6,
  participantLimit: 8,
  playoffSlots: 4,
  seasonPackCount: 15,
  secondarySeasonPackCount: 0
} as const;

// The season's phase as every season panel shows it: "regular_season" is "Regular Season".
export function formatLifecyclePhase(value: string): string {
  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

// The same phase inside a line, "Regular season".
export function formatPhase(phase: string): string {
  const words = phase.replaceAll("_", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

// A number field's value, or the fallback when it is blank, not a number or below min.
export function numberField(value: string, fallback: number, min = 1): number {
  // Number("") is 0, which a pack box's min of 0 would keep (#642).
  if (!value.trim()) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

type SeasonDates = Record<"playoffEndDate" | "playoffStartDate" | "seasonEndDate" | "seasonStartDate", string>;

// Each date's name on the settings forms and in the server's messages, in page order.
const SEASON_DATE_NAMES: SeasonDates = {
  seasonStartDate: "Season start date",
  seasonEndDate: "Regular season end date",
  playoffStartDate: "Playoff start date",
  playoffEndDate: "Playoff end date"
};

// The dates a published season has, which a settings save can't remove (update_season_settings, seasons/lifecycle.py,
// #911). None for a draft or a new season, so their dates, and a date a published season never had, may stay blank.
export function keptSeasonDates(season: SeasonDetail | undefined): Partial<SeasonDates> {
  if (!season || season.status === "draft") {
    return {};
  }
  return Object.fromEntries(
    (Object.keys(SEASON_DATE_NAMES) as (keyof SeasonDates)[]).flatMap((field) => {
      const saved = season[field];
      return saved ? [[field, saved]] : [];
    })
  );
}

// Each kept date a settings form leaves blank, with the server's refusal, in page order. The fields show it, and the
// Upcoming Seasons save dialog checks it too, since it can save a row that is closed or on another page.
export function removedDateErrors(dates: SeasonDates, season: SeasonDetail | undefined): Partial<SeasonDates> {
  return Object.fromEntries(
    (Object.keys(keptSeasonDates(season)) as (keyof SeasonDates)[])
      .filter((field) => !dates[field])
      .map((field) => [field, `${SEASON_DATE_NAMES[field]} can't be removed once the season is published.`])
  );
}

// The server's date-order rules a settings form breaks, in its words (_validate_settings, seasons/shared.py), each on
// the later date of its pair and in page order. A blank date breaks none; removedDateErrors has a published season's
// removed one (#911). Create a Season and Manage Season (#727).
export function seasonDateErrors(dates: SeasonDates): Partial<SeasonDates> {
  const { playoffEndDate, playoffStartDate, seasonEndDate, seasonStartDate } = dates;
  const errors: Partial<SeasonDates> = {};
  if (seasonStartDate && seasonEndDate && seasonEndDate < seasonStartDate) {
    errors.seasonEndDate = "Season end date must be on or after season start date.";
  }
  if (seasonEndDate && playoffStartDate && playoffStartDate <= seasonEndDate) {
    errors.playoffStartDate = "Playoff start date must be after regular season end date.";
  }
  if (playoffStartDate && playoffEndDate && playoffEndDate < playoffStartDate) {
    errors.playoffEndDate = "Playoff end date must be on or after playoff start date.";
  }
  return errors;
}
