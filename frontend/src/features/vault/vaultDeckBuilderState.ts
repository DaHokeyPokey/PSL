type VaultQuantityCard = {
  cardId: string;
  personalQuantity: number;
};

type VaultSaveCard = VaultQuantityCard & {
  name: string;
  seasonFloorQuantity: number;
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
      personalQuantity: ownedCard.personalQuantity,
      seasonFloorQuantity: ownedCard.seasonFloorQuantity
    }));
}

export function profileVaultDraftIsDirty(
  savedOwnedCards: VaultQuantityCard[],
  draftOwnedCards: VaultQuantityCard[]
): boolean {
  if (savedOwnedCards.length !== draftOwnedCards.length) {
    return true;
  }

  const savedCardMap = new Map(
    savedOwnedCards.map((ownedCard) => [ownedCard.cardId, ownedCard.personalQuantity])
  );

  return draftOwnedCards.some(
    (ownedCard) => savedCardMap.get(ownedCard.cardId) !== ownedCard.personalQuantity
  );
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
