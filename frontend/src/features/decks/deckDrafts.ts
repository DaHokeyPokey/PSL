import type {
  DeckCardSummary,
  DeckOwnershipCheck,
  DeckOwnershipCheckCard,
  ProfileDeckDetail,
  SaveDeckCardInput,
  SeasonDeckDetail
} from "../../api/decks";

export interface DeckDraftCard {
  card: DeckCardSummary;
  selectedCardId: string | null;
}

export interface DeckDraftGroup {
  name: string;
  representativeCard: DeckCardSummary;
  totalQuantity: number;
  uncoveredQuantity: number;
  hasOwnershipWarning: boolean;
  excessQuantity: number;
  hasCopyLimitWarning: boolean;
}

// "checking" while a newer check of the draft is out; "failed" when the latest check failed.
export type DeckOwnershipCheckStatus = "checking" | "failed" | null;

export interface DeckDraftSummary {
  groups: DeckDraftGroup[];
  hasCopyLimitWarnings: boolean;
  hasOwnershipWarnings: boolean;
  ownershipCheckStatus: DeckOwnershipCheckStatus;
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

// Each printing with its copies, in printing order, so the same draft always sends the same check.
export function ownershipCheckCardsFromDraft(cards: DeckDraftCard[]): DeckOwnershipCheckCard[] {
  const quantities = new Map<string, number>();
  for (const card of cards) {
    quantities.set(card.card.id, (quantities.get(card.card.id) ?? 0) + 1);
  }
  return [...quantities]
    .sort(([firstId], [secondId]) => (firstId < secondId ? -1 : firstId > secondId ? 1 : 0))
    .map(([cardPrintingId, quantity]) => ({ cardPrintingId, quantity }));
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

/**
 * Groups the draft by card name for the deck list. Ownership and copy-limit warnings are the
 * server's answer for the draft (#495); a group the answer does not cover yet shows none.
 */
export function buildDeckDraftSummary(
  cards: DeckDraftCard[],
  check: DeckOwnershipCheck | null,
  ownershipCheckStatus: DeckOwnershipCheckStatus
): DeckDraftSummary {
  const checkedGroups = new Map(check?.groups.map((group) => [normalizeCardName(group.name), group]));
  const groupsByName = new Map<string, DeckDraftCard[]>();
  for (const card of cards) {
    const groupKey = normalizeCardName(card.card.name);
    groupsByName.set(groupKey, [...(groupsByName.get(groupKey) ?? []), card]);
  }

  const groups = [...groupsByName.entries()]
    .map(([groupKey, groupCards]) => {
      const checked = checkedGroups.get(groupKey);
      // The server's pick while that printing is still in the draft, else the lowest collector number.
      const representativeCard =
        groupCards.find((groupCard) => groupCard.card.id === checked?.representativeCard.id)?.card ??
        lowestCollectorNumberCard(groupCards);
      return {
        name: representativeCard.name,
        representativeCard,
        totalQuantity: groupCards.length,
        uncoveredQuantity: checked?.uncoveredQuantity ?? 0,
        hasOwnershipWarning: checked?.hasOwnershipWarning ?? false,
        excessQuantity: checked?.excessQuantity ?? 0,
        hasCopyLimitWarning: checked?.hasCopyLimitWarning ?? false
      };
    })
    .sort((firstGroup, secondGroup) =>
      firstGroup.representativeCard.name.localeCompare(secondGroup.representativeCard.name, undefined, {
        sensitivity: "base"
      })
    );

  return {
    groups,
    hasCopyLimitWarnings: check?.hasCopyLimitWarnings ?? false,
    hasOwnershipWarnings: check?.hasOwnershipWarnings ?? false,
    ownershipCheckStatus
  };
}

function lowestCollectorNumberCard(groupCards: DeckDraftCard[]): DeckCardSummary {
  return groupCards
    .map((groupCard) => groupCard.card)
    .reduce((lowest, card) =>
      card.collectorNumber.localeCompare(lowest.collectorNumber, undefined, { numeric: true, sensitivity: "base" }) < 0
        ? card
        : lowest
    );
}

function normalizeCardName(value: string): string {
  return value.trim().toLowerCase();
}
