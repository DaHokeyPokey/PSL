import type {
  DeckCardSummary,
  ProfileDeckDetail,
  SaveDeckCardInput,
  SeasonDeckDetail
} from "../../api/decks";

export interface DeckDraftCard {
  card: DeckCardSummary;
  selectedCardId: string | null;
}

export interface DeckDraftSelectedCard extends DeckDraftCard {
  hasOwnershipWarning: boolean;
  isOwned: boolean;
}

export interface DeckDraftGroup {
  name: string;
  representativeCard: DeckCardSummary;
  totalQuantity: number;
  ownedQuantity: number;
  uncoveredQuantity: number;
  hasOwnershipWarning: boolean;
  selectedCards: DeckDraftSelectedCard[];
  allowedQuantity: number | null;
  excessQuantity: number;
  hasCopyLimitWarning: boolean;
}

export interface DeckDraftSummary {
  groups: DeckDraftGroup[];
  hasCopyLimitWarnings: boolean;
  hasMinimumSizeWarning: boolean;
  hasOwnershipWarnings: boolean;
  minimumLegalCardCount: number;
  minimumSizeShortfall: number;
}

interface DraftSummaryOptions {
  allowBasicLandExemption: boolean;
  copyLimit: number | null;
  minimumLegalCardCount: number;
  ownedQuantityByCardId: Map<string, number>;
}

export function profileDeckDraftFromDetail(detail: ProfileDeckDetail): DeckDraftCard[] {
  return detail.groups.flatMap((group) =>
    group.selectedCards.map((selectedCard) => ({
      card: selectedCard.card,
      selectedCardId: selectedCard.selectedCardId
    }))
  );
}

export function seasonDeckDraftFromDetail(detail: SeasonDeckDetail): DeckDraftCard[] {
  return detail.groups.flatMap((group) =>
    group.selectedCards.map((selectedCard) => ({
      card: selectedCard.card,
      selectedCardId: selectedCard.selectedCardId
    }))
  );
}

export function saveDeckCardsFromDraft(cards: DeckDraftCard[]): SaveDeckCardInput[] {
  return cards.map((card) => ({
    cardPrintingId: card.card.id,
    ...(card.selectedCardId ? { selectedCardId: card.selectedCardId } : {})
  }));
}

export function buildProfileDeckDraftSummary(
  cards: DeckDraftCard[],
  minimumLegalCardCount: number,
  ownedQuantityByCardId: Map<string, number>
): DeckDraftSummary {
  return buildDeckDraftSummary(cards, {
    allowBasicLandExemption: true,
    copyLimit: null,
    minimumLegalCardCount,
    ownedQuantityByCardId
  });
}

export function buildSeasonDeckDraftSummary(
  cards: DeckDraftCard[],
  minimumLegalCardCount: number,
  ownedQuantityByCardId: Map<string, number>,
  maxCopiesPerCard: number | null
): DeckDraftSummary {
  return buildDeckDraftSummary(cards, {
    // Every Season Pool includes the season's basic lands, and decks play any number of them (#333).
    allowBasicLandExemption: true,
    copyLimit: maxCopiesPerCard,
    minimumLegalCardCount,
    ownedQuantityByCardId
  });
}

export function appendCardsToDraft(cards: DeckDraftCard[], cardsToAdd: DeckCardSummary[]): DeckDraftCard[] {
  return [
    ...cards,
    ...cardsToAdd.map((card) => ({
      card,
      selectedCardId: null
    }))
  ];
}

function buildDeckDraftSummary(
  cards: DeckDraftCard[],
  options: DraftSummaryOptions
): DeckDraftSummary {
  const groupsByName = new Map<string, DeckDraftCard[]>();
  for (const card of cards) {
    const groupKey = normalizeCardName(card.card.name);
    groupsByName.set(groupKey, [...(groupsByName.get(groupKey) ?? []), card]);
  }

  let hasOwnershipWarnings = false;
  let hasCopyLimitWarnings = false;
  const groups = [...groupsByName.entries()]
    .map(([, groupCards]) => buildDeckDraftGroup(groupCards, options))
    .sort((firstGroup, secondGroup) =>
      firstGroup.representativeCard.name.localeCompare(secondGroup.representativeCard.name, undefined, {
        sensitivity: "base"
      })
    );

  for (const group of groups) {
    hasOwnershipWarnings ||= group.hasOwnershipWarning;
    hasCopyLimitWarnings ||= group.hasCopyLimitWarning;
  }

  const minimumSizeShortfall = Math.max(0, options.minimumLegalCardCount - cards.length);

  return {
    groups,
    hasCopyLimitWarnings,
    hasMinimumSizeWarning: minimumSizeShortfall > 0,
    hasOwnershipWarnings,
    minimumLegalCardCount: options.minimumLegalCardCount,
    minimumSizeShortfall
  };
}

function buildDeckDraftGroup(
  groupCards: DeckDraftCard[],
  options: DraftSummaryOptions
): DeckDraftGroup {
  const groupCardsById = new Map<string, number>();
  for (const groupCard of groupCards) {
    groupCardsById.set(groupCard.card.id, (groupCardsById.get(groupCard.card.id) ?? 0) + 1);
  }

  const selectedCards = groupCards.map((groupCard) => {
    const remainingOwnedQuantity = options.ownedQuantityByCardId.get(groupCard.card.id) ?? 0;
    const isBasicLand = options.allowBasicLandExemption && isBasicLandCard(groupCard.card);
    const alreadyEmittedCount = selectedCardsForCard(groupCards, groupCard.card.id, groupCard);
    const isOwned = isBasicLand || alreadyEmittedCount < remainingOwnedQuantity;

    return {
      ...groupCard,
      hasOwnershipWarning: !isOwned,
      isOwned
    };
  });

  const orderedSelectedCards = [...selectedCards].sort(compareSelectedCardsForRemoval);
  const ownedCards = orderedSelectedCards.filter((card) => card.isOwned);
  const uncoveredQuantity = orderedSelectedCards.length - ownedCards.length;
  const representativeCard =
    chooseRepresentativeCard(ownedCards.length > 0 ? ownedCards : orderedSelectedCards) ?? groupCards[0]?.card;
  // Like the backend, basic lands have no copy limit.
  const allowedQuantity =
    options.allowBasicLandExemption && representativeCard && isBasicLandCard(representativeCard)
      ? null
      : options.copyLimit;
  const excessQuantity =
    allowedQuantity === null ? 0 : Math.max(0, orderedSelectedCards.length - allowedQuantity);

  return {
    name: groupCards[0]?.card.name ?? "Deck card",
    representativeCard: representativeCard ?? groupCards[0]?.card,
    totalQuantity: orderedSelectedCards.length,
    ownedQuantity: ownedCards.length,
    uncoveredQuantity,
    hasOwnershipWarning: uncoveredQuantity > 0,
    selectedCards: orderedSelectedCards,
    allowedQuantity,
    excessQuantity,
    hasCopyLimitWarning: excessQuantity > 0
  };
}

function selectedCardsForCard(
  cards: DeckDraftCard[],
  cardId: string,
  target: DeckDraftCard
): number {
  let count = 0;
  for (const card of cards) {
    if (card.card.id !== cardId) {
      continue;
    }

    if (card === target) {
      return count;
    }

    count += 1;
  }

  return count;
}

function chooseRepresentativeCard(cards: Array<{ card: DeckCardSummary; isOwned?: boolean }>): DeckCardSummary | null {
  if (cards.length === 0) {
    return null;
  }

  const preferHighestCollectorNumber = cards.some((card) => card.isOwned === true);
  return [...cards]
    .sort((firstCard, secondCard) =>
      preferHighestCollectorNumber
        ? compareCollectorNumbers(secondCard.card.collectorNumber, firstCard.card.collectorNumber)
        : compareCollectorNumbers(firstCard.card.collectorNumber, secondCard.card.collectorNumber)
    )[0]?.card ?? null;
}

function compareSelectedCardsForRemoval(firstCard: DeckDraftSelectedCard, secondCard: DeckDraftSelectedCard): number {
  if (firstCard.isOwned !== secondCard.isOwned) {
    return firstCard.isOwned ? 1 : -1;
  }

  return compareCollectorNumbers(secondCard.card.collectorNumber, firstCard.card.collectorNumber);
}

function compareCollectorNumbers(firstValue: string, secondValue: string): number {
  return firstValue.localeCompare(secondValue, undefined, {
    numeric: true,
    sensitivity: "base"
  });
}

function normalizeCardName(value: string): string {
  return value.trim().toLowerCase();
}

function isBasicLandCard(card: DeckCardSummary): boolean {
  return card.typeLine?.toLowerCase().includes("basic land") ?? false;
}
