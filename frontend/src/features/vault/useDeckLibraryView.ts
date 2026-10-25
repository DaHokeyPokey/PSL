import { useMemo, useState } from "react";

import { deckBoxIdentitySymbols, type ColorIdentitySymbol } from "./DeckBoxCard";
import type { LibraryDensity } from "./LibraryPrimitives";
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

export const DECK_COLOR_FILTER_SYMBOLS: readonly ColorIdentitySymbol[] = ["W", "U", "B", "R", "G", "C"];

// "C" (colorless) is mutually exclusive with colored pips: picking one clears the other kind.
export function toggleColorFilterSymbol(
  selection: ColorIdentitySymbol[],
  symbol: ColorIdentitySymbol
): ColorIdentitySymbol[] {
  if (selection.includes(symbol)) {
    return selection.filter((selected) => selected !== symbol);
  }
  if (symbol === "C") {
    return ["C"];
  }

  return [...selection.filter((selected) => selected !== "C"), symbol];
}

// Exact identity match using the same normalization as the deck-box pips, so a deck with no
// colored identity counts as colorless. Returns a new array and never reorders its input.
export function filterDecksByColorIdentity(decks: VaultDeck[], selection: ColorIdentitySymbol[]): VaultDeck[] {
  if (selection.length === 0) {
    return decks;
  }

  const wanted = new Set(selection);
  return decks.filter((deck) => {
    const identity = deckBoxIdentitySymbols(deck.colorIdentity);
    return identity.length === wanted.size && identity.every((symbol) => wanted.has(symbol));
  });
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

const DECK_LIBRARY_DENSITY_KEY = "psl.deckLibrary.density";

// Storage can be blocked or hold stale values; any failure falls back to Large (#96).
function readStoredDensity(): LibraryDensity {
  try {
    const stored = window.localStorage.getItem(DECK_LIBRARY_DENSITY_KEY);
    return stored === "small" || stored === "large" ? stored : "large";
  } catch {
    return "large";
  }
}

function storeDensity(density: LibraryDensity) {
  try {
    window.localStorage.setItem(DECK_LIBRARY_DENSITY_KEY, density);
  } catch {
    // Blocked storage keeps the page-level in-memory choice for this visit.
  }
}

// Owned by the page (like the grid/table view) so the choice survives opening a deck even when storage is blocked.
export function useDeckLibraryDensity() {
  const [density, setDensityState] = useState<LibraryDensity>(readStoredDensity);
  const setDensity = (next: LibraryDensity) => {
    setDensityState(next);
    storeDensity(next);
  };
  return [density, setDensity] as const;
}

export function useDeckLibraryView(decks: VaultDeck[]) {
  // View state is intentionally in-memory only (resolved for #86); it must never
  // become server state or alter persisted deck positions.
  const [query, setQuery] = useState("");
  const [sortField, setSortField] = useState<DeckLibrarySortField>("position");
  const [sortDirection, setSortDirection] = useState<DeckLibrarySortDirection>("asc");

  const [colorFilter, setColorFilter] = useState<ColorIdentitySymbol[]>([]);

  const visibleDecks = useMemo(
    () =>
      sortDecks(filterDecksByColorIdentity(filterDecksByName(decks, query), colorFilter), sortField, sortDirection),
    [colorFilter, decks, query, sortDirection, sortField]
  );

  return {
    clearColorFilter: () => setColorFilter([]),
    clearQuery: () => setQuery(""),
    colorFilter,
    hasColorFilter: colorFilter.length > 0,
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
    toggleColorFilter: (symbol: ColorIdentitySymbol) =>
      setColorFilter((current) => toggleColorFilterSymbol(current, symbol)),
    toggleSortDirection: () => setSortDirection((current) => (current === "asc" ? "desc" : "asc")),
    visibleDecks
  };
}
