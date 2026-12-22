import { describe, expect, it } from "vitest";

import {
  formatLifecyclePhase,
  numberField,
  SEASON_SETTING_DEFAULTS,
  seasonDateErrors
} from "../../../src/features/seasons/seasonSettings";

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

// The server's three date-order rules, in its words (_validate_settings, backend/app/modules/seasons/shared.py; #727).
describe("season date order", () => {
  const dates = {
    seasonStartDate: "2026-06-06",
    seasonEndDate: "2026-08-29",
    playoffStartDate: "2026-08-30",
    playoffEndDate: "2026-09-12"
  };

  it("allows a season and playoffs of one day each, with the playoffs the day after the season", () => {
    expect(seasonDateErrors(dates)).toEqual({});
    expect(
      seasonDateErrors({
        seasonStartDate: "2026-06-06",
        seasonEndDate: "2026-06-06",
        playoffStartDate: "2026-06-07",
        playoffEndDate: "2026-06-07"
      })
    ).toEqual({});
  });

  it("puts each broken rule on the later date of its pair", () => {
    expect(seasonDateErrors({ ...dates, seasonEndDate: "2026-06-05" })).toEqual({
      seasonEndDate: "Season end date must be on or after season start date."
    });
    expect(seasonDateErrors({ ...dates, playoffStartDate: "2026-08-29" })).toEqual({
      playoffStartDate: "Playoff start date must be after regular season end date."
    });
    expect(seasonDateErrors({ ...dates, playoffEndDate: "2026-08-29" })).toEqual({
      playoffEndDate: "Playoff end date must be on or after playoff start date."
    });
    expect(
      Object.keys(
        seasonDateErrors({
          seasonStartDate: "2026-06-06",
          seasonEndDate: "2026-06-05",
          playoffStartDate: "2026-06-04",
          playoffEndDate: "2026-06-03"
        })
      )
    ).toEqual(["seasonEndDate", "playoffStartDate", "playoffEndDate"]);
  });

  it("checks a rule only when both of its dates are filled in", () => {
    const broken = {
      seasonStartDate: "2026-06-06",
      seasonEndDate: "2026-06-05",
      playoffStartDate: "2026-06-04",
      playoffEndDate: "2026-06-03"
    };
    expect(Object.keys(seasonDateErrors({ ...broken, seasonStartDate: "" }))).toEqual([
      "playoffStartDate",
      "playoffEndDate"
    ]);
    expect(Object.keys(seasonDateErrors({ ...broken, seasonEndDate: "" }))).toEqual(["playoffEndDate"]);
    expect(Object.keys(seasonDateErrors({ ...broken, playoffStartDate: "" }))).toEqual(["seasonEndDate"]);
    expect(Object.keys(seasonDateErrors({ ...broken, playoffEndDate: "" }))).toEqual([
      "seasonEndDate",
      "playoffStartDate"
    ]);
  });
});
