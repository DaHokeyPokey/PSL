import { describe, expect, it } from "vitest";

import {
  deckCardsMatch,
  normalizeSelectedCardQuantity,
  preferredFinish,
  profileVaultDraftChanges,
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
      { cardId: "bolt", finish: "nonfoil" as const, personalQuantity: 2 },
      { cardId: "angel", finish: "nonfoil" as const, personalQuantity: 1 }
    ];

    expect(profileVaultDraftIsDirty(saved, saved)).toBe(false);
    expect(profileVaultDraftIsDirty(saved, [{ ...saved[0], personalQuantity: 3 }, saved[1]])).toBe(true);
    expect(profileVaultDraftIsDirty(saved, [saved[0]])).toBe(true);
  });

  it("sorts profile vault save items without mutating cards", () => {
    const cards = [
      { cardId: "z", finish: "nonfoil" as const, name: "Zephyr", personalQuantity: 1 },
      { cardId: "a", finish: "foil" as const, name: "angel", personalQuantity: 2 }
    ];

    expect(profileVaultSaveItems(cards)).toEqual([
      { cardPrintingId: "a", finish: "foil", personalQuantity: 2 },
      { cardPrintingId: "z", finish: "nonfoil", personalQuantity: 1 }
    ]);
    expect(cards.map((card) => card.cardId)).toEqual(["z", "a"]);
  });

  it("keeps one save item and one unsaved change per printing and finish (#577)", () => {
    const saved = [{ cardId: "bolt", finish: "nonfoil" as const, name: "Lightning Bolt", personalQuantity: 2 }];
    // One copy moved to foil: the printing's total stays, its finishes change.
    const moved = [
      { ...saved[0], personalQuantity: 1 },
      { cardId: "bolt", finish: "foil" as const, name: "Lightning Bolt", personalQuantity: 1 }
    ];

    expect(profileVaultSaveItems(moved)).toEqual([
      { cardPrintingId: "bolt", finish: "nonfoil", personalQuantity: 1 },
      { cardPrintingId: "bolt", finish: "foil", personalQuantity: 1 }
    ]);
    expect(profileVaultDraftIsDirty(saved, moved)).toBe(true);
    expect(profileVaultDraftIsDirty(saved, [{ ...saved[0], finish: "foil" }])).toBe(true);
    expect(profileVaultDraftChanges(saved, moved)).toBe("1 card changed finish.");
    expect(
      profileVaultDraftChanges(saved, [
        ...moved,
        { cardId: "angel", finish: "nonfoil", name: "Serra Angel", personalQuantity: 2 }
      ])
    ).toBe("2 cards added, 1 changed finish.");
    expect(profileVaultDraftChanges(saved, [{ ...saved[0], personalQuantity: 1 }])).toBe("1 card removed.");
  });

  it("prefers nonfoil, then foil, then etched, and nonfoil for a printing with no finish list (#577)", () => {
    expect(preferredFinish(["etched", "foil", "nonfoil"])).toBe("nonfoil");
    expect(preferredFinish(["etched", "foil"])).toBe("foil");
    expect(preferredFinish(["etched"])).toBe("etched");
    expect(preferredFinish([])).toBe("nonfoil");
  });

  it("compares deck cards by printing and selected card", () => {
    const cards = [{ card: { cardId: "bolt" }, selectedCardId: "bolt" }];

    expect(deckCardsMatch(cards, [...cards])).toBe(true);
    expect(deckCardsMatch(cards, [{ card: { cardId: "bolt" }, selectedCardId: null }])).toBe(false);
  });
});
