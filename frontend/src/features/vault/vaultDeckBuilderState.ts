import type { CardFinish } from "../../api/vault";

// One Vault row: a printing in one finish (#577).
type VaultQuantityCard = {
  cardId: string;
  finish: CardFinish;
  personalQuantity: number;
};

type VaultSaveCard = VaultQuantityCard & {
  name: string;
};

type DeckCardState = {
  card: {
    cardId: string;
  };
  selectedCardId: string | null;
};

export function normalizeSelectedCardQuantity(quantity: number | undefined, maxQuantity?: number): number {
  const normalizedQuantity =
    typeof quantity === "number" && Number.isFinite(quantity) ? Math.max(1, Math.floor(quantity)) : 1;
  if (typeof maxQuantity !== "number") {
    return normalizedQuantity;
  }

  return Math.min(normalizedQuantity, Math.max(1, Math.floor(maxQuantity)));
}

export function syncSelectedCardQuantities(
  currentQuantities: Record<string, number>,
  selectedCardIds: string[],
  maxQuantitiesBySelectionId?: Map<string, number>
): Record<string, number> {
  const nextQuantities: Record<string, number> = {};
  for (const selectionId of selectedCardIds) {
    nextQuantities[selectionId] = normalizeSelectedCardQuantity(
      currentQuantities[selectionId],
      maxQuantitiesBySelectionId?.get(selectionId)
    );
  }

  const currentKeys = Object.keys(currentQuantities);
  const nextKeys = Object.keys(nextQuantities);
  if (currentKeys.length === nextKeys.length) {
    const isUnchanged = nextKeys.every(
      (selectionId) => currentQuantities[selectionId] === nextQuantities[selectionId]
    );
    if (isUnchanged) {
      return currentQuantities;
    }
  }

  return nextQuantities;
}

export function cloneDeckCards<T extends object>(cards: T[]): T[] {
  return cards.map((card) => ({ ...card }));
}

export function deckCardsMatch(firstCards: DeckCardState[], secondCards: DeckCardState[]): boolean {
  if (firstCards.length !== secondCards.length) {
    return false;
  }

  return firstCards.every((card, index) => {
    const comparisonCard = secondCards[index];
    return (
      comparisonCard?.card.cardId === card.card.cardId &&
      comparisonCard?.selectedCardId === card.selectedCardId
    );
  });
}

export function profileVaultSaveItems(ownedCards: VaultSaveCard[]) {
  return [...ownedCards]
    .sort((firstCard, secondCard) =>
      firstCard.name.localeCompare(secondCard.name, undefined, { sensitivity: "base" })
    )
    .map((ownedCard) => ({
      cardPrintingId: ownedCard.cardId,
      finish: ownedCard.finish,
      personalQuantity: ownedCard.personalQuantity
    }));
}

// The finish a card added without one gets: nonfoil, then foil, then etched; nonfoil for an empty list (#577).
export function preferredFinish(finishes: readonly string[]): CardFinish {
  return (["nonfoil", "foil", "etched"] as const).find((finish) => finishes.includes(finish)) ?? "nonfoil";
}

function vaultRowKey(ownedCard: VaultQuantityCard): string {
  return `${ownedCard.cardId}:${ownedCard.finish}`;
}

export function profileVaultDraftIsDirty(
  savedOwnedCards: VaultQuantityCard[],
  draftOwnedCards: VaultQuantityCard[]
): boolean {
  if (savedOwnedCards.length !== draftOwnedCards.length) {
    return true;
  }

  const savedCardMap = new Map(
    savedOwnedCards.map((ownedCard) => [vaultRowKey(ownedCard), ownedCard.personalQuantity])
  );

  return draftOwnedCards.some(
    (ownedCard) => savedCardMap.get(vaultRowKey(ownedCard)) !== ownedCard.personalQuantity
  );
}


// "3 cards added, 2 removed." for the confirm steps and messages (#361); "" when nothing changed.
export function countedCardChanges(changes: Array<[count: number, verb: string]>): string {
  const parts = changes
    .filter(([count]) => count > 0)
    .map(([count, verb], index) => (index === 0 ? `${count} ${count === 1 ? "card" : "cards"} ${verb}` : `${count} ${verb}`));
  return parts.length > 0 ? `${parts.join(", ")}.` : "";
}

export function profileVaultDraftChanges(
  savedOwnedCards: VaultQuantityCard[],
  draftOwnedCards: VaultQuantityCard[]
): string {
  // Each Vault row's change, by printing and finish (#577).
  const rowChanges = new Map<string, { cardId: string; change: number }>();
  for (const [ownedCards, sign] of [
    [savedOwnedCards, -1],
    [draftOwnedCards, 1]
  ] as const) {
    for (const ownedCard of ownedCards) {
      const key = vaultRowKey(ownedCard);
      const row = rowChanges.get(key) ?? { cardId: ownedCard.cardId, change: 0 };
      row.change += sign * ownedCard.personalQuantity;
      rowChanges.set(key, row);
    }
  }
  // Within a printing, a copy that left one finish for another changed finish.
  const printings = new Map<string, { added: number; removed: number }>();
  for (const { cardId, change } of rowChanges.values()) {
    const printing = printings.get(cardId) ?? { added: 0, removed: 0 };
    printing.added += Math.max(change, 0);
    printing.removed += Math.max(-change, 0);
    printings.set(cardId, printing);
  }
  let added = 0;
  let removed = 0;
  let changedFinish = 0;
  for (const printing of printings.values()) {
    const moved = Math.min(printing.added, printing.removed);
    changedFinish += moved;
    added += printing.added - moved;
    removed += printing.removed - moved;
  }
  return countedCardChanges([
    [added, "added"],
    [removed, "removed"],
    [changedFinish, "changed finish"]
  ]);
}


export function deckDraftChanges(savedCards: DeckCardState[], draftCards: DeckCardState[]): string {
  const changes = new Map<string, number>();
  for (const deckCard of draftCards) {
    changes.set(deckCard.card.cardId, (changes.get(deckCard.card.cardId) ?? 0) + 1);
  }
  for (const deckCard of savedCards) {
    changes.set(deckCard.card.cardId, (changes.get(deckCard.card.cardId) ?? 0) - 1);
  }
  let added = 0;
  let removed = 0;
  for (const change of changes.values()) {
    if (change > 0) {
      added += change;
    } else {
      removed -= change;
    }
  }
  return countedCardChanges([
    [added, "added"],
    [removed, "removed"]
  ]);
}

export function repeatSelectedCard<T>(card: T, quantity: number): T[] {
  return Array.from({ length: normalizeSelectedCardQuantity(quantity) }, () => card);
}

export function updateSelectionIds(
  selectionIds: string[],
  selectionId: string,
  isSelected: boolean
): string[] {
  if (isSelected) {
    return selectionIds.includes(selectionId) ? selectionIds : [...selectionIds, selectionId];
  }

  return selectionIds.filter((currentSelectionId) => currentSelectionId !== selectionId);
}

export function removeQuantityKeys(
  quantities: Record<string, number>,
  selectionIds: string[]
): Record<string, number> {
  const nextQuantities = { ...quantities };
  for (const selectionId of selectionIds) {
    delete nextQuantities[selectionId];
  }
  return nextQuantities;
}
