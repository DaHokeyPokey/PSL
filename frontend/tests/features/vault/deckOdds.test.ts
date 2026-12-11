import { describe, expect, it } from "vitest";

import {
  atLeast,
  averageOpeningHandLands,
  cardByTurnOdds,
  cardsSeenByTurn,
  choose,
  formatChance,
  hypergeometric,
  landDropOdds,
  openingHandLandOdds
} from "../../../src/features/vault/deckOdds";

// Reference values computed separately with Python's math.comb.
describe("deck odds (#662)", () => {
  it("counts combinations exactly, including at the size of a 100-card deck", () => {
    expect(choose(40, 7)).toBe(18643560);
    expect(choose(7, 0)).toBe(1);
    expect(choose(7, 7)).toBe(1);
    expect(choose(5, 6)).toBe(0);
    expect(choose(5, -1)).toBe(0);
    expect(choose(100, 50) / Number(100891344545564193334812497256n)).toBeCloseTo(1, 12);
  });

  it("matches known hypergeometric values", () => {
    expect(hypergeometric(40, 17, 7, 3)).toBeCloseTo(0.3229747966590072, 12);
    expect(hypergeometric(40, 17, 7, 0)).toBeCloseTo(0.01314968814968815, 12);
    expect(atLeast(60, 24, 7, 1)).toBeCloseTo(0.978385472740882, 12);
  });

  it("gives opening hand land chances that add up to 1, with the right average", () => {
    const rows = openingHandLandOdds(40, 17);
    expect(rows.map((row) => row.lands)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(rows.reduce((total, row) => total + row.chance, 0)).toBeCloseTo(1, 12);
    expect(averageOpeningHandLands(40, 17)).toBeCloseTo(2.975, 12);
  });

  it("draws one more card on the draw than on the play", () => {
    expect(cardsSeenByTurn(1, true)).toBe(7);
    expect(cardsSeenByTurn(1, false)).toBe(8);
    expect(cardsSeenByTurn(6, true)).toBe(12);

    const turnThree = landDropOdds(40, 17)[2]!;
    expect(turnThree.turn).toBe(3);
    expect(turnThree.onThePlay).toBeCloseTo(0.8445945945945946, 12);
    expect(turnThree.onTheDraw).toBeCloseTo(0.9035946616591778, 12);
  });

  it("gives the chance of at least one copy of a card by each turn", () => {
    const fourOf = cardByTurnOdds(60, 4);
    expect(fourOf.map((row) => row.turn)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(fourOf[0]!.onThePlay).toBeCloseTo(0.3994996257446656, 12);
    expect(fourOf[0]!.onTheDraw).toBeCloseTo(0.4448204087073323, 12);
    expect(cardByTurnOdds(100, 1)[5]!.onThePlay).toBeCloseTo(0.12, 12);
    // Odds only rise as more cards are seen.
    for (let index = 1; index < fourOf.length; index += 1) {
      expect(fourOf[index]!.onThePlay).toBeGreaterThan(fourOf[index - 1]!.onThePlay);
    }
  });

  it("handles decks smaller than a hand and decks with no lands", () => {
    expect(openingHandLandOdds(3, 1).map((row) => row.lands)).toEqual([0, 1, 2, 3]);
    expect(openingHandLandOdds(3, 1)[1]!.chance).toBe(1);
    expect(atLeast(3, 1, 10, 1)).toBe(1);
    expect(landDropOdds(40, 0).every((row) => row.onThePlay === 0 && row.onTheDraw === 0)).toBe(true);
    expect(averageOpeningHandLands(0, 0)).toBe(0);
  });

  it("formats chances without rounding a near-certainty to 100% or a long shot to 0%", () => {
    expect(formatChance(0)).toBe("0%");
    expect(formatChance(1)).toBe("100%");
    expect(formatChance(0.3229)).toBe("32%");
    expect(formatChance(0.0131)).toBe("1%");
    expect(formatChance(0.005)).toBe("0.5%");
    expect(formatChance(0.0004)).toBe("<0.1%");
    expect(formatChance(0.9954)).toBe("99.5%");
    expect(formatChance(0.99996)).toBe(">99.9%");
  });
});
