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

// The server's date-order rules a settings form breaks, in its words (_validate_settings, seasons/shared.py), each on
// the later date of its pair and in page order. A blank date breaks none: a published season's removed date is
// DateField's own message (SeasonSettingsFields.tsx, #911). Create a Season and Manage Season (#727).
export function seasonDateErrors(
  dates: Record<"playoffEndDate" | "playoffStartDate" | "seasonEndDate" | "seasonStartDate", string>
): Partial<typeof dates> {
  const { playoffEndDate, playoffStartDate, seasonEndDate, seasonStartDate } = dates;
  const errors: Partial<typeof dates> = {};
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
