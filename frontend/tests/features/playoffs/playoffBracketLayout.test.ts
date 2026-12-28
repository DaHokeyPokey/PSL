import { afterEach, describe, expect, it, vi } from "vitest";

import { loadPlayoffBracket, type PlayoffMatch } from "../../../src/api/seasons";
import {
  bracketLayout,
  bracketRounds,
  currentRoundNumber,
  roundName,
  slotSource,
  type BracketLayout,
  type BracketMatchCell,
  type BracketTier
} from "../../../src/features/playoffs/playoffBracketLayout";
import { plannedBracketEnvelope, type PlannedBracketOptions } from "../../playoffPlans";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

// A planned bracket's matches, read through the API client as the page reads them.
async function plannedMatches(size: number, options: PlannedBracketOptions = {}): Promise<PlayoffMatch[]> {
  globalThis.fetch = vi.fn(
    async () =>
      new Response(JSON.stringify(plannedBracketEnvelope(size, options)), {
        headers: { "Content-Type": "application/json" }
      })
  ) as unknown as typeof fetch;
  return (await loadPlayoffBracket("season-1")).matches;
}

// A tier's round names, one per column, "" where the column is empty.
function headNames(layout: BracketLayout, tier: BracketTier): string[] {
  return Array.from({ length: layout.columns }, (_, index) => tier.heads.find((head) => head.column === index + 1)?.name ?? "");
}

function cellOf(tier: BracketTier, label: string): BracketMatchCell | undefined {
  return tier.cells.find((cell): cell is BracketMatchCell => cell.kind === "match" && cell.match.label === label);
}

describe("bracketLayout (#746)", () => {
  it.each(Array.from({ length: 16 }, (_, index) => index + 2))(
    "places every match of a %i-player bracket once, inside the columns, with no two in one place",
    async (size) => {
      const matches = await plannedMatches(size);

      const layout = bracketLayout(matches);

      const placed = layout.tiers.flatMap((tier) =>
        tier.cells.flatMap((cell) =>
          cell.kind === "match" ? [cell.match.id, ...(cell.companion ? [cell.companion.id] : [])] : []
        )
      );
      expect([...placed].sort()).toEqual(matches.map((match) => match.id).sort());
      for (const tier of layout.tiers) {
        for (const [index, cell] of tier.cells.entries()) {
          expect(cell.column).toBeGreaterThanOrEqual(1);
          expect(cell.column).toBeLessThanOrEqual(layout.columns);
          expect(cell.row + cell.rowSpan - 1).toBeLessThanOrEqual(tier.rows);
          for (const other of tier.cells.slice(index + 1)) {
            const sharesRows = cell.row < other.row + other.rowSpan && other.row < cell.row + cell.rowSpan;
            expect(cell.column === other.column && sharesRows).toBe(false);
          }
        }
      }
    }
  );

  it.each([
    [2, 1],
    [3, 3],
    [4, 3],
    [5, 3],
    [6, 5],
    [9, 5],
    [10, 7],
    [17, 7]
  ])("gives a %i-player bracket %i columns: the Championship in the center, each round out to the sides", async (size, columns) => {
    expect(bracketLayout(await plannedMatches(size)).columns).toBe(columns);
  });

  it("builds a 9-player bracket from the center out, with the play-in, 3rd Place and the 5th place bracket under it", async () => {
    const layout = bracketLayout(await plannedMatches(9));

    expect(layout.tiers.map((tier) => headNames(layout, tier))).toEqual([
      ["Quarterfinals", "Semifinals", "Championship", "Semifinals", "Quarterfinals"],
      ["", "Play-in", "3rd Place", "9th Place", ""],
      ["", "5th Place Semifinals", "5th and 7th Place", "5th Place Semifinals", ""]
    ]);
    const [main, firstPlaces, fifthPlace] = layout.tiers;
    // Semifinal 1 opens to the left, its quarterfinals above and below its line.
    expect(cellOf(main, "Semifinal 1")).toMatchObject({ column: 2, link: "center", row: 1, rowSpan: 2, side: "left" });
    expect(cellOf(main, "Quarterfinal 1")).toMatchObject({ column: 1, link: "upper", row: 1, rowSpan: 1, side: "left" });
    expect(cellOf(main, "Quarterfinal 2")).toMatchObject({ column: 1, link: "lower", row: 2, rowSpan: 1, side: "left" });
    expect(cellOf(main, "Semifinal 2")).toMatchObject({ column: 4, hasFeeder: true, side: "right" });
    expect(cellOf(main, "Quarterfinal 4")).toMatchObject({ column: 5, link: "lower", side: "right" });
    expect(cellOf(main, "Championship")).toMatchObject({ column: 3, hasFeeder: true, side: null });
    // The play-in's loser takes 9th place, shown beside 3rd Place.
    expect(firstPlaces.cells.find((cell) => cell.kind === "place")).toMatchObject({ column: 4, place: 9 });
    // 7th Place, the 5th place semifinals' losers, stands under 5th Place.
    expect(cellOf(fifthPlace, "5th Place")?.companion?.label).toBe("7th Place");
    expect(cellOf(fifthPlace, "5th Place Semifinal 1")).toMatchObject({ column: 2, link: "pair" });
  });

  it("builds a 17-player bracket with a placement bracket for each place from 5th to 15th", async () => {
    const layout = bracketLayout(await plannedMatches(17));

    expect(layout.tiers.map((tier) => headNames(layout, tier))).toEqual([
      ["First Round", "Quarterfinals", "Semifinals", "Championship", "Semifinals", "Quarterfinals", "First Round"],
      ["", "", "Play-in", "3rd Place", "17th Place", "", ""],
      ["", "", "5th Place Semifinals", "5th and 7th Place", "5th Place Semifinals", "", ""],
      [
        "",
        "9th Place Quarterfinals",
        "9th Place Semifinals",
        "9th and 11th Place",
        "9th Place Semifinals",
        "9th Place Quarterfinals",
        ""
      ],
      ["", "", "13th Place Semifinals", "13th and 15th Place", "13th Place Semifinals", "", ""]
    ]);
    expect(layout.tiers[0].rows).toBe(4);
  });

  it("keeps a placement final with no bracket of its own on its own line", async () => {
    const layout = bracketLayout(await plannedMatches(10));

    expect(layout.tiers.map((tier) => headNames(layout, tier))).toEqual([
      ["First Round", "Quarterfinals", "Semifinals", "Championship", "Semifinals", "Quarterfinals", "First Round"],
      ["", "", "", "3rd Place", "", "", ""],
      ["", "", "5th Place Semifinals", "5th and 7th Place", "5th Place Semifinals", "", ""],
      ["", "", "", "9th Place", "", "", ""]
    ]);
  });

  it("shows a 2-player bracket as the Championship alone", async () => {
    const layout = bracketLayout(await plannedMatches(2));

    expect(layout.tiers.map((tier) => headNames(layout, tier))).toEqual([["Championship"]]);
  });
});

describe("slotSource (#746)", () => {
  it("finds the match whose winner or loser takes a slot, and none for a seeded slot", async () => {
    const matches = await plannedMatches(9);
    const labeled = (label: string) => matches.find((match) => match.label === label) as PlayoffMatch;

    expect(slotSource(matches, labeled("Quarterfinal 1"), "player_one")).toBeNull();
    expect(slotSource(matches, labeled("Quarterfinal 1"), "player_two")).toEqual({
      match: labeled("Play-in"),
      outcome: "winner"
    });
    expect(slotSource(matches, labeled("3rd Place"), "player_two")).toEqual({
      match: labeled("Semifinal 2"),
      outcome: "loser"
    });
  });
});

describe("bracketRounds (#746)", () => {
  it.each([
    [2, ["Final"]],
    [4, ["Semis", "Final", "Places"]],
    [9, ["Play-in", "Quarters", "Semis", "Final", "Places"]],
    [17, ["Play-in", "First round", "Quarters", "Semis", "Final", "Places"]]
  ])("names a %i-player bracket's rounds for the phone's round switcher", async (size, names) => {
    const matches = await plannedMatches(size);

    const rounds = bracketRounds(matches, bracketLayout(matches));

    expect(rounds.map((round) => round.name)).toEqual(names);
    expect(rounds.flatMap((round) => round.matches.map((match) => match.id)).sort()).toEqual(
      matches.map((match) => match.id).sort()
    );
  });

  it("puts both halves of a round together, in match order", async () => {
    const matches = await plannedMatches(9);

    const quarters = bracketRounds(matches, bracketLayout(matches)).find((round) => round.name === "Quarters");

    expect(quarters?.matches.map((match) => match.label)).toEqual([
      "Quarterfinal 1",
      "Quarterfinal 2",
      "Quarterfinal 3",
      "Quarterfinal 4"
    ]);
  });
});

describe("the playoffs' current round (#746)", () => {
  it("is the round this week falls in", async () => {
    const matches = await plannedMatches(9, { firstRoundStart: "2026-09-05" });

    expect(currentRoundNumber(matches, "2026-09-12")).toBe(2);
    expect(currentRoundNumber(matches, "2026-09-25")).toBe(3);
  });

  it("is the first round with a match to decide outside the rounds' weeks, and the last once all are decided", async () => {
    const dated = await plannedMatches(4, { firstRoundStart: "2026-09-05" });
    const decided = await plannedMatches(4, {
      results: [
        ["Semifinal 1", 1],
        ["Semifinal 2", 1],
        ["Championship", 1],
        ["3rd Place", 1]
      ]
    });

    expect(currentRoundNumber(dated, "2026-08-01")).toBe(1);
    expect(currentRoundNumber(decided, "2026-12-01")).toBe(2);
    expect(currentRoundNumber([], "2026-12-01")).toBeNull();
  });

  it("names a round as the bracket names it", async () => {
    const matches = await plannedMatches(17);

    expect([1, 2, 3, 4, 5].map((round) => roundName(matches, round))).toEqual([
      "Play-in",
      "First Round",
      "Quarterfinals",
      "Semifinals",
      "Championship"
    ]);
  });
});
