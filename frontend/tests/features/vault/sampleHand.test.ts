import { describe, expect, it } from "vitest";

import {
  OPENING_HAND_SIZE,
  canDraw,
  canMulligan,
  cryptoRandomInt,
  drawCard,
  isLandCard,
  landCount,
  newSampleHand,
  putOnBottom,
  sampleHandCopies,
  shuffleCards,
  takeMulligan,
  type SampleHandCard
} from "../../../src/features/vault/sampleHand";
import type { VaultCardSummary } from "../../../src/features/vault/vaultDeckBuilderTypes";

function card(name: string, typeLine = "Instant"): VaultCardSummary {
  return {
    cardId: name,
    collectorNumber: "1",
    colors: [],
    finishes: ["nonfoil"],
    imageUris: {},
    keywords: [],
    layout: "normal",
    manaCost: "",
    manaValue: "0",
    name,
    oracleText: null,
    power: null,
    rarity: "common",
    setCode: "tst",
    setGroupCode: null,
    setGroupName: null,
    setIconSvgUri: null,
    setName: "Test",
    setReleasedAt: null,
    toughness: null,
    typeLine
  };
}

// Swaps every card with itself: the deck keeps its order, so tests know which cards come next.
const keepOrder = (maxExclusive: number) => maxExclusive - 1;

function deck(size: number): SampleHandCard[] {
  return sampleHandCopies(Array.from({ length: size }, (_, index) => card(`Card ${index + 1}`)));
}

function names(cards: readonly SampleHandCard[]): string[] {
  return cards.map(({ card: entry }) => entry.name);
}

function totalCards(state: { hand: readonly SampleHandCard[]; library: readonly SampleHandCard[] }): number {
  return state.hand.length + state.library.length;
}

describe("sample hand (#662)", () => {
  it("shuffles into a permutation of every copy, and every order is reachable", () => {
    const copies = deck(4);
    const shuffled = shuffleCards(copies, cryptoRandomInt);
    expect([...shuffled].sort((a, b) => a.copyId.localeCompare(b.copyId))).toEqual(copies);

    // Fisher-Yates with a fair source: 3 cards, 6 orders, each about 1/6 of the time.
    const counts = new Map<string, number>();
    const trials = 6000;
    for (let trial = 0; trial < trials; trial += 1) {
      const order = names(shuffleCards(deck(3), cryptoRandomInt)).join(",");
      counts.set(order, (counts.get(order) ?? 0) + 1);
    }
    expect(counts.size).toBe(6);
    for (const count of counts.values()) {
      expect(count).toBeGreaterThan(trials / 6 - 250);
      expect(count).toBeLessThan(trials / 6 + 250);
    }
  });

  it("refuses a random range it can't draw evenly from", () => {
    expect(() => cryptoRandomInt(0)).toThrow(RangeError);
    expect(() => cryptoRandomInt(1.5)).toThrow(RangeError);
    expect(cryptoRandomInt(1)).toBe(0);
  });

  it("tells apart copies of the same card", () => {
    const copies = sampleHandCopies([card("Mountain", "Basic Land - Mountain"), card("Mountain", "Basic Land - Mountain")]);
    expect(new Set(copies.map(({ copyId }) => copyId)).size).toBe(2);
  });

  it("draws an opening hand of 7 from the top and keeps the rest as the library", () => {
    const state = newSampleHand(deck(40), keepOrder);
    expect(state.hand).toHaveLength(OPENING_HAND_SIZE);
    expect(names(state.hand)).toEqual(["Card 1", "Card 2", "Card 3", "Card 4", "Card 5", "Card 6", "Card 7"]);
    expect(state.library).toHaveLength(33);
    expect(state.mulligans).toBe(0);
    expect(state.bottomCount).toBe(0);
  });

  it("draws the whole deck when it is smaller than a hand", () => {
    const state = newSampleHand(deck(3), keepOrder);
    expect(state.hand).toHaveLength(3);
    expect(state.library).toHaveLength(0);
    expect(canDraw(state)).toBe(false);
  });

  it("draws from the top of the library and stops when it is empty", () => {
    let state = newSampleHand(deck(9), keepOrder);
    state = drawCard(state);
    expect(names(state.hand).at(-1)).toBe("Card 8");
    expect(state.drawnCount).toBe(1);
    state = drawCard(state);
    expect(names(state.hand).at(-1)).toBe("Card 9");
    expect(canDraw(state)).toBe(false);
    expect(drawCard(state)).toBe(state);
    expect(totalCards(state)).toBe(9);
  });

  it("takes a London mulligan: a new 7, then one card to the bottom per mulligan, with Draw off until then", () => {
    let state = drawCard(newSampleHand(deck(40), keepOrder));
    state = takeMulligan(state, keepOrder);
    expect(state.mulligans).toBe(1);
    expect(state.hand).toHaveLength(OPENING_HAND_SIZE);
    expect(state.bottomCount).toBe(1);
    expect(state.drawnCount).toBe(0);
    expect(totalCards(state)).toBe(40);
    expect(canDraw(state)).toBe(false);

    state = takeMulligan(state, keepOrder);
    expect(state.mulligans).toBe(2);
    expect(state.bottomCount).toBe(2);

    const [first, second] = state.hand;
    const kept = putOnBottom(state, [second!.copyId, first!.copyId]);
    expect(kept.hand).toHaveLength(5);
    expect(kept.bottomCount).toBe(0);
    // In the order chosen, under the rest of the library.
    expect(kept.library.slice(-2).map(({ copyId }) => copyId)).toEqual([second!.copyId, first!.copyId]);
    expect(totalCards(kept)).toBe(40);
    expect(canDraw(kept)).toBe(true);
  });

  it("refuses a bottom choice of the wrong size, a repeat, or a card not in hand", () => {
    const state = takeMulligan(takeMulligan(newSampleHand(deck(40), keepOrder), keepOrder), keepOrder);
    const [first, second] = state.hand;
    expect(putOnBottom(state, [first!.copyId])).toBe(state);
    expect(putOnBottom(state, [first!.copyId, first!.copyId])).toBe(state);
    expect(putOnBottom(state, [first!.copyId, state.library[0]!.copyId])).toBe(state);
    const noMulligan = newSampleHand(deck(40), keepOrder);
    expect(putOnBottom(noMulligan, [noMulligan.hand[0]!.copyId])).toBe(noMulligan);
    expect(putOnBottom(state, [first!.copyId, second!.copyId]).bottomCount).toBe(0);
  });

  it("stops at a hand of one: six mulligans is the last", () => {
    let state = newSampleHand(deck(40), keepOrder);
    for (let mulligan = 1; mulligan <= 6; mulligan += 1) {
      expect(canMulligan(state)).toBe(true);
      state = takeMulligan(state, keepOrder);
    }
    expect(state.mulligans).toBe(6);
    expect(state.bottomCount).toBe(6);
    expect(canMulligan(state)).toBe(false);
    expect(takeMulligan(state, keepOrder)).toBe(state);
  });

  it("counts a card as a land by its front face, as the composition chart does", () => {
    expect(isLandCard(card("Mountain", "Basic Land - Mountain"))).toBe(true);
    expect(isLandCard(card("Darksteel Citadel", "Artifact Land"))).toBe(true);
    expect(isLandCard(card("Shatterskull Smashing", "Sorcery // Land"))).toBe(false);
    expect(isLandCard(card("Lightning Bolt", "Instant"))).toBe(false);
    expect(
      landCount(sampleHandCopies([card("Mountain", "Basic Land - Mountain"), card("Lightning Bolt")]))
    ).toBe(1);
  });
});
