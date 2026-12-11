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

// A number field's value, or the fallback when it is blank, not a number or below min.
export function numberField(value: string, fallback: number, min = 1): number {
  // Number("") is 0, which a pack box's min of 0 would keep (#642).
  if (!value.trim()) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}
