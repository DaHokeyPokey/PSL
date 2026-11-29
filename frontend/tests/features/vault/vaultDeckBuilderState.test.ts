import { describe, expect, it } from "vitest";

import {
  deckCardsMatch,
  normalizeSelectedCardQuantity,
  profileVaultDraftIsDirty,
  profileVaultSaveItems,
  syncSelectedCardQuantities
} from "../../../src/features/vault/vaultDeckBuilderState";

describe("Vault deck builder state helpers", () => {
  it("normalizes selected quantities and respects maximums", () => {
    expect(normalizeSelectedCardQuantity(undefined)).toBe(1);
    expect(normalizeSelectedCardQuantity(2.8)).toBe(2);
    expect(normalizeSelectedCardQuantity(8, 3)).toBe(3);
    expect(normalizeSelectedCardQuantity(0, 0)).toBe(1);
  });

  it("synchronizes selected quantities without changing stable state", () => {
    const current = { bolt: 2, angel: 1 };

    expect(syncSelectedCardQuantities(current, ["bolt", "angel"])).toBe(current);
    expect(syncSelectedCardQuantities(current, ["bolt"], new Map([["bolt", 1]]))).toEqual({
      bolt: 1
    });
  });

  it("detects profile vault quantity changes", () => {
    const saved = [
      { cardId: "bolt", personalQuantity: 2 },
      { cardId: "angel", personalQuantity: 1 }
    ];

    expect(profileVaultDraftIsDirty(saved, saved)).toBe(false);
    expect(profileVaultDraftIsDirty(saved, [{ ...saved[0], personalQuantity: 3 }, saved[1]])).toBe(true);
    expect(profileVaultDraftIsDirty(saved, [saved[0]])).toBe(true);
  });

  it("sorts profile vault save items, with the floors they loaded, without mutating cards", () => {
    const cards = [
      { cardId: "z", name: "Zephyr", personalQuantity: 1, seasonFloorQuantity: 0 },
      { cardId: "a", name: "angel", personalQuantity: 2, seasonFloorQuantity: 3 }
    ];

    expect(profileVaultSaveItems(cards)).toEqual([
      { cardPrintingId: "a", personalQuantity: 2, seasonFloorQuantity: 3 },
      { cardPrintingId: "z", personalQuantity: 1, seasonFloorQuantity: 0 }
    ]);
    expect(cards.map((card) => card.cardId)).toEqual(["z", "a"]);
  });

  it("compares deck cards by printing and selected card", () => {
    const cards = [{ card: { cardId: "bolt" }, selectedCardId: "bolt" }];

    expect(deckCardsMatch(cards, [...cards])).toBe(true);
    expect(deckCardsMatch(cards, [{ card: { cardId: "bolt" }, selectedCardId: null }])).toBe(false);
  });
});
