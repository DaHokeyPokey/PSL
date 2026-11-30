import { useMemo, useState } from "react";

import { deckBoxIdentitySymbols, type ColorIdentitySymbol } from "./DeckBoxCard";
import type { LibraryDensity } from "./LibraryPrimitives";
import { vaultDeckTotalCardCount, vaultPagination } from "./VaultCardPresentation";
import type { VaultDeck } from "./vaultDeckBuilderTypes";

export type DeckLibrarySortField =
  | "position"
  | "name"
  | "cardCount"
  | "updatedAt"
  | "matches"
  | "record"
  | "winRate"
  | "lastPlayed";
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

// Season decks only: profile decks have no match stats.
export const DECK_LIBRARY_STATS_SORT_OPTIONS: readonly DeckLibrarySortOption[] = [
  { label: "Matches", value: "matches" },
  { label: "W-L", value: "record" },
  { label: "Win rate", value: "winRate" },
  { label: "Last played", value: "lastPlayed" }
];

export type DeckLibraryColumnId =
  | "colors"
  | "keyCards"
  | "curve"
  | "cards"
  | "minimum"
  | "updated"
  | "matches"
  | "record"
  | "winRate"
  | "lastPlayed";

export interface DeckLibraryColumn {
  id: DeckLibraryColumnId;
  label: string;
  seasonOnly?: boolean;
  sortField?: DeckLibrarySortField;
}

// The table's optional columns in display order, all shown by default; Deck and Actions always show.
export const DECK_LIBRARY_OPTIONAL_COLUMNS: readonly DeckLibraryColumn[] = [
  { id: "colors", label: "Colors" },
  { id: "keyCards", label: "Key cards" },
  { id: "curve", label: "Curve" },
  { id: "cards", label: "Cards", sortField: "cardCount" },
  { id: "minimum", label: "Minimum" },
  { id: "updated", label: "Updated", sortField: "updatedAt" },
  { id: "matches", label: "Matches", seasonOnly: true, sortField: "matches" },
  { id: "record", label: "W-L", seasonOnly: true, sortField: "record" },
  { id: "winRate", label: "Win rate", seasonOnly: true, sortField: "winRate" },
  { id: "lastPlayed", label: "Last played", seasonOnly: true, sortField: "lastPlayed" }
];

export const DECK_LIBRARY_PAGE_SIZE = 25;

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

function matchesPlayed(deck: VaultDeck): number {
  return (deck.stats?.matchWins ?? 0) + (deck.stats?.matchLosses ?? 0);
}

// Win rate and last played need a played match; decks without one have no value to sort by.
function hasSortValue(deck: VaultDeck, field: DeckLibrarySortField): boolean {
  if (field === "winRate") {
    return matchesPlayed(deck) > 0;
  }
  if (field === "lastPlayed") {
    return Boolean(deck.stats?.lastPlayedAt);
  }
  return true;
}

function compareDecks(left: VaultDeck, right: VaultDeck, field: Exclude<DeckLibrarySortField, "position">): number {
  switch (field) {
    case "name":
      return left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
    case "cardCount":
      return vaultDeckTotalCardCount(left) - vaultDeckTotalCardCount(right);
    case "updatedAt":
      return compareTimestamps(left.updatedAt, right.updatedAt);
    case "matches":
      return matchesPlayed(left) - matchesPlayed(right);
    case "record":
      return (left.stats?.matchWins ?? 0) - (right.stats?.matchWins ?? 0);
    case "winRate":
      // Computed from wins and losses, not the rounded "67%" label.
      return (left.stats?.matchWins ?? 0) / matchesPlayed(left) - (right.stats?.matchWins ?? 0) / matchesPlayed(right);
    case "lastPlayed":
      return compareTimestamps(left.stats?.lastPlayedAt ?? "", right.stats?.lastPlayedAt ?? "");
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
      const leftMissing = !hasSortValue(left.deck, field);
      const rightMissing = !hasSortValue(right.deck, field);
      if (leftMissing || rightMissing) {
        // Decks with no value stay last in both directions.
        return leftMissing === rightMissing ? left.index - right.index : leftMissing ? 1 : -1;
      }
      const comparison = compareDecks(left.deck, right.deck, field) * sign;
      return comparison !== 0 ? comparison : left.index - right.index;
    })
    .map((entry) => entry.deck);
}

export function deckLibrarySortSummary(field: DeckLibrarySortField, direction: DeckLibrarySortDirection): string {
  const option = [...DECK_LIBRARY_SORT_OPTIONS, ...DECK_LIBRARY_STATS_SORT_OPTIONS].find(
    (candidate) => candidate.value === field
  );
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

export function useDeckLibraryView(decks: VaultDeck[], isSeasonWorkspace: boolean) {
  // View state is intentionally in-memory only (resolved for #86); it must never
  // become server state or alter persisted deck positions.
  const [query, setQueryState] = useState("");
  const [sortField, setSortFieldState] = useState<DeckLibrarySortField>("position");
  const [sortDirection, setSortDirection] = useState<DeckLibrarySortDirection>("asc");
  const [page, setPage] = useState(1);

  const [colorFilter, setColorFilter] = useState<ColorIdentitySymbol[]>([]);

  const visibleDecks = useMemo(
    () =>
      sortDecks(filterDecksByColorIdentity(filterDecksByName(decks, query), colorFilter), sortField, sortDirection),
    [colorFilter, decks, query, sortDirection, sortField]
  );
  const pagination = vaultPagination(visibleDecks.length, DECK_LIBRARY_PAGE_SIZE, page, "deck");

  // Any new search, filter, or sort starts again from the first page.
  const setQuery = (next: string) => {
    setQueryState(next);
    setPage(1);
  };
  const setSortField = (field: DeckLibrarySortField) => {
    setSortFieldState(field);
    setPage(1);
  };
  const toggleSortDirection = () => {
    setSortDirection((current) => (current === "asc" ? "desc" : "asc"));
    setPage(1);
  };

  return {
    clearColorFilter: () => {
      setColorFilter([]);
      setPage(1);
    },
    clearQuery: () => setQuery(""),
    colorFilter,
    hasColorFilter: colorFilter.length > 0,
    // hasQuery drives the clear action: any typed text, even whitespace, must be clearable.
    hasQuery: query.length > 0,
    // isFiltering drives the zero-match state: whitespace alone filters nothing.
    isFiltering: query.trim().length > 0,
    pageDecks: visibleDecks.slice(pagination.startIndex, pagination.endIndex),
    pagination,
    query,
    setPage,
    setQuery,
    setSortField,
    // A table header sorts ascending first and toggles direction on a second click.
    sortByColumn: (field: DeckLibrarySortField) => {
      if (field === sortField) {
        toggleSortDirection();
        return;
      }
      setSortField(field);
      setSortDirection("asc");
    },
    sortDirection,
    sortField,
    sortOptions: isSeasonWorkspace
      ? [...DECK_LIBRARY_SORT_OPTIONS, ...DECK_LIBRARY_STATS_SORT_OPTIONS]
      : DECK_LIBRARY_SORT_OPTIONS,
    sortSummary: deckLibrarySortSummary(sortField, sortDirection),
    toggleColorFilter: (symbol: ColorIdentitySymbol) => {
      setColorFilter((current) => toggleColorFilterSymbol(current, symbol));
      setPage(1);
    },
    toggleSortDirection,
    visibleDecks
  };
}

const DECK_LIBRARY_COLUMNS_KEY = "psl.deckLibrary.columns";

// Same fallback as density: blocked storage or a stale value shows every column.
function readStoredHiddenColumns<TColumnId extends string>(
  storageKey: string,
  columnIds: readonly TColumnId[]
): TColumnId[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(stored) ? columnIds.filter((id) => stored.includes(id)) : [];
  } catch {
    return [];
  }
}

// A table's hidden optional columns, remembered under its own storage key.
export function useStoredHiddenColumns<TColumnId extends string>(storageKey: string, columnIds: readonly TColumnId[]) {
  const [hiddenColumns, setHiddenColumns] = useState<TColumnId[]>(() => readStoredHiddenColumns(storageKey, columnIds));
  const toggleColumn = (id: TColumnId) => {
    const next = hiddenColumns.includes(id) ? hiddenColumns.filter((hidden) => hidden !== id) : [...hiddenColumns, id];
    setHiddenColumns(next);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Blocked storage keeps the in-memory choice while the library stays open.
    }
  };
  return [hiddenColumns, toggleColumn] as const;
}

export function useDeckLibraryHiddenColumns() {
  return useStoredHiddenColumns<DeckLibraryColumnId>(
    DECK_LIBRARY_COLUMNS_KEY,
    DECK_LIBRARY_OPTIONAL_COLUMNS.map((column) => column.id)
  );
}
