import { describe, expect, it } from "vitest";

import { formatLifecyclePhase, numberField, SEASON_SETTING_DEFAULTS } from "../../../src/features/seasons/seasonSettings";

describe("season phase label", () => {
  it("reads the same on every season panel", () => {
    expect(formatLifecyclePhase("regular_season")).toBe("Regular Season");
    expect(formatLifecyclePhase("playoffs")).toBe("Playoffs");
  });
});

// The create form, the upcoming season editor and the portal's Manage Season section start from and
// fall back to one set of defaults (#461, #521).
describe("season settings defaults", () => {
  it("starts a season with the league's default settings", () => {
    expect(SEASON_SETTING_DEFAULTS).toEqual({
      businessTimezone: "America/New_York",
      deckMinimumSize: 40,
      initialPackCount: 6,
      participantLimit: 8,
      playoffSlots: 4,
      seasonPackCount: 15,
      secondarySeasonPackCount: 0
    });
  });

  it("reads a number field, falling back on a blank, non-number or too-small value", () => {
    expect(numberField("12", SEASON_SETTING_DEFAULTS.seasonPackCount, 0)).toBe(12);
    expect(numberField("0", SEASON_SETTING_DEFAULTS.seasonPackCount, 0)).toBe(0);
    // A cleared pack box saves the default, not 0; a typed 0 still saves 0 (#642).
    expect(numberField("", SEASON_SETTING_DEFAULTS.seasonPackCount, 0)).toBe(15);
    expect(numberField("  ", SEASON_SETTING_DEFAULTS.seasonPackCount, 0)).toBe(15);
    expect(numberField("abc", SEASON_SETTING_DEFAULTS.seasonPackCount, 0)).toBe(15);
    expect(numberField("0", SEASON_SETTING_DEFAULTS.deckMinimumSize)).toBe(40);
  });
});
