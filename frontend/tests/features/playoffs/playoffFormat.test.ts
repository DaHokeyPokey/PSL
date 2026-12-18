import { describe, expect, it } from "vitest";

import { playoffFormatShort, playoffRoundName } from "../../../src/features/playoffs/playoffFormat";

describe("the Season page's playoff words (#785)", () => {
  it.each([
    [1, "All players make the playoffs."],
    [2, "All players · 2-player bracket"],
    [8, "All players · 8-player bracket"],
    [9, "All players · play-in 8 vs 9"],
    [17, "All players · play-in 16 vs 17"],
    [18, "All players make the playoffs. Playoffs support at most 17 players."]
  ])("sums up the format for %i players", (players, text) => {
    expect(playoffFormatShort(players)).toBe(text);
  });

  it.each([
    ["Play-in", "Play-in"],
    ["First Round 3", "First round"],
    ["Quarterfinal 2", "Quarterfinals"],
    ["Semifinal 1", "Semifinals"],
    ["Championship", "Final"],
    // An older bracket's label has no round name of its own.
    ["Playoff Round 1", "Playoff Round 1"]
  ])("names the round of a match labeled %s", (label, name) => {
    expect(playoffRoundName(label)).toBe(name);
  });
});
