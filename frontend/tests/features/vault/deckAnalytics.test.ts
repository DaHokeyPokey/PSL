import { describe, expect, it } from "vitest";

import { deckAnalytics } from "../../../src/features/vault/deckAnalytics";
import {
  deckCardSummaryFromVaultCard,
  vaultCardFromDeckCardSummary
} from "../../../src/features/vault/VaultCardPresentation";
import type { VaultCardSummary } from "../../../src/features/vault/vaultDeckBuilderTypes";

function stack(typeLine: string, manaValue: string, colors: string[], quantity = 1) {
  return { card: { colors, manaValue, typeLine }, quantity };
}

function counts(rows: readonly { count: number; label: string }[]) {
  return Object.fromEntries(rows.map((row) => [row.label, row.count]));
}

describe("deck analytics", () => {
  it("weights by quantity, counts each color of a multicolor card, and keeps lands out of color and curve", () => {
    const analytics = deckAnalytics([
      stack("Instant", "1", ["R"], 4),
      stack("Creature - Angel", "5", ["W"], 2),
      stack("Legendary Creature - Human Wizard", "3", ["W", "U"]),
      stack("Artifact Creature - Thopter", "0", [], 3),
      stack("Basic Land - Mountain", "0", [], 17),
      stack("Artifact Land", "0", [], 2)
    ]);

    expect(analytics.colors).toEqual([
      { count: 3, label: "W" },
      { count: 1, label: "U" },
      { count: 0, label: "B" },
      { count: 4, label: "R" },
      { count: 0, label: "G" },
      { count: 3, label: "C" }
    ]);
    expect(counts(analytics.manaValues)).toEqual({ "0": 3, "1": 4, "2": 0, "3": 1, "4": 0, "5": 2, "6": 0, "7+": 0 });
    // Types use the #91 group precedence, so an Artifact Land counts as an artifact.
    expect(analytics.types).toEqual([
      { count: 6, label: "Creatures" },
      { count: 4, label: "Instants" },
      { count: 2, label: "Artifacts" },
      { count: 17, label: "Lands" }
    ]);
  });

  it("buckets mana value 0 through 7+ in order and reads decimal mana values", () => {
    const analytics = deckAnalytics([
      stack("Sorcery", "7", ["B"]),
      stack("Sorcery", "12", ["B"], 2),
      stack("Creature - Elf Druid", "1.0", ["G"])
    ]);

    expect(analytics.manaValues.map((row) => row.label)).toEqual(["0", "1", "2", "3", "4", "5", "6", "7+"]);
    expect(counts(analytics.manaValues)).toMatchObject({ "1": 1, "7+": 3 });
  });

  it("puts a card with no type under Other and leaves a card with no mana value off the curve", () => {
    const analytics = deckAnalytics([stack("", "", [], 2), stack("Instant", "", ["U"])]);

    expect(analytics.types).toEqual([
      { count: 1, label: "Instants" },
      { count: 2, label: "Other" }
    ]);
    expect(counts(analytics.colors)).toMatchObject({ C: 2, U: 1 });
    expect(analytics.manaValues.every((row) => row.count === 0)).toBe(true);
  });

  it("counts a hybrid card added to a deck draft under each of its saved colors (#835)", () => {
    const daniels: VaultCardSummary = {
      cardId: "daniels",
      collectorNumber: "1",
      colors: ["B", "G"],
      finishes: ["Nonfoil"],
      imageUris: {},
      keywords: [],
      layout: "normal",
      manaCost: "{2}{B/G}{B/G}",
      manaValue: "4",
      name: "Daniels, Temporal Agent",
      oracleText: null,
      power: "3",
      rarity: "Rare",
      setCode: "WHO",
      setGroupCode: null,
      setGroupName: null,
      setIconSvgUri: null,
      setName: "Doctor Who",
      setReleasedAt: null,
      toughness: "3",
      typeLine: "Legendary Creature - Human"
    };
    // The draft keeps the card as a deck card summary, then shows it as a Vault card again.
    const card = vaultCardFromDeckCardSummary(deckCardSummaryFromVaultCard(daniels));

    expect(counts(deckAnalytics([{ card, quantity: 1 }]).colors)).toEqual({ W: 0, U: 0, B: 1, R: 0, G: 1, C: 0 });
  });

  it("returns zero colors and curve and no types for an empty deck", () => {
    const analytics = deckAnalytics([]);

    expect(analytics.colors.every((row) => row.count === 0)).toBe(true);
    expect(analytics.manaValues.every((row) => row.count === 0)).toBe(true);
    expect(analytics.types).toEqual([]);
  });
});
