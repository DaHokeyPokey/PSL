import { useMemo, useState } from "react";

import { vaultDeckTotalCardCount } from "./VaultCardPresentation";
import type { VaultDeck } from "./vaultDeckBuilderTypes";

export type DeckLibrarySortField = "position" | "name" | "cardCount" | "updatedAt";
export type DeckLibrarySortDirection = "asc" | "desc";

export interface DeckLibrarySortOption {
  label: string;
  value: DeckLibrarySortField;
}

// "position" keeps the persisted deck order the API already returned; the other
// fields are purely visual and never write back to deck positions.
export const DECK_LIBRARY_SORT_OPTIONS: readonly DeckLibrarySortOption[] = [
  { label: "Library order", value: "position" },
  { label: "Deck name", value: "name" },
  { label: "Card count", value: "cardCount" },
  { label: "Last updated", value: "updatedAt" }
];

export function filterDecksByName(decks: VaultDeck[], query: string): VaultDeck[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (normalizedQuery.length === 0) {
    return decks;
  }

  return decks.filter((deck) => deck.name.toLocaleLowerCase().includes(normalizedQuery));
}

function compareTimestamps(left: string, right: string): number {
  const leftTime = Date.parse(left);
  const rightTime = Date.parse(right);
  if (Number.isNaN(leftTime) || Number.isNaN(rightTime)) {
    return left.localeCompare(right);
  }

  return leftTime - rightTime;
}

function compareDecks(left: VaultDeck, right: VaultDeck, field: Exclude<DeckLibrarySortField, "position">): number {
  switch (field) {
    case "name":
      return left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
    case "cardCount":
      return vaultDeckTotalCardCount(left) - vaultDeckTotalCardCount(right);
    case "updatedAt":
      return compareTimestamps(left.updatedAt, right.updatedAt);
  }
}

export function sortDecks(
  decks: VaultDeck[],
  field: DeckLibrarySortField,
  direction: DeckLibrarySortDirection
): VaultDeck[] {
  if (field === "position") {
    return decks;
  }

  const sign = direction === "asc" ? 1 : -1;
  // Ties fall back to the persisted order so equal values stay stable.
  return decks
    .map((deck, index) => ({ deck, index }))
    .sort((left, right) => {
      const comparison = compareDecks(left.deck, right.deck, field) * sign;
      return comparison !== 0 ? comparison : left.index - right.index;
    })
    .map((entry) => entry.deck);
}

export function deckLibrarySortSummary(field: DeckLibrarySortField, direction: DeckLibrarySortDirection): string {
  const option = DECK_LIBRARY_SORT_OPTIONS.find((candidate) => candidate.value === field);
  const fieldLabel = (option?.label ?? field).toLocaleLowerCase();
  if (field === "position") {
    return `Sorted by ${fieldLabel}`;
  }

  return `Sorted by ${fieldLabel}, ${direction === "asc" ? "ascending" : "descending"}`;
}

export function useDeckLibraryView(decks: VaultDeck[]) {
  // View state is intentionally in-memory only (resolved for #86); it must never
  // become server state or alter persisted deck positions.
  const [query, setQuery] = useState("");
  const [sortField, setSortField] = useState<DeckLibrarySortField>("position");
  const [sortDirection, setSortDirection] = useState<DeckLibrarySortDirection>("asc");

  const visibleDecks = useMemo(
    () => sortDecks(filterDecksByName(decks, query), sortField, sortDirection),
    [decks, query, sortDirection, sortField]
  );

  return {
    clearQuery: () => setQuery(""),
    // hasQuery drives the clear action: any typed text, even whitespace, must be clearable.
    hasQuery: query.length > 0,
    // isFiltering drives the zero-match state: whitespace alone filters nothing.
    isFiltering: query.trim().length > 0,
    query,
    setQuery,
    setSortField,
    sortDirection,
    sortField,
    sortSummary: deckLibrarySortSummary(sortField, sortDirection),
    toggleSortDirection: () => setSortDirection((current) => (current === "asc" ? "desc" : "asc")),
    visibleDecks
  };
}
