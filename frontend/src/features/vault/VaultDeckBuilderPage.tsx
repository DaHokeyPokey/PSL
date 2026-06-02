import { ChevronDown, ChevronRight, Copy, FilePlus2, Plus, RotateCcw, Search } from "lucide-react";
import type { ChangeEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import {
  type CardSearchItem,
  type SearchPagination,
  type SetSearchItem,
  searchCards,
  searchSets
} from "../../api/cards";

type VaultSourceTab = "Search" | "Vault";
type OwnershipStatus = "ok" | "short" | "missing";
type VaultFilterName = "set" | "mana" | "rarity" | "totalMana" | null;
type VaultFilterFacet = Exclude<VaultFilterName, null>;
type VaultCardOrder =
  | "name_asc"
  | "name_desc"
  | "collector_number_asc"
  | "collector_number_desc"
  | "mana_asc"
  | "mana_desc"
  | "rarity_asc"
  | "rarity_desc";

interface VaultCardSummary {
  cardId: string;
  collectorNumber: string;
  colors: string[];
  finishes: string[];
  imageUris: Record<string, unknown>;
  keywords: string[];
  layout: string | null;
  manaCost: string;
  manaValue: string;
  name: string;
  oracleText: string | null;
  power: string | null;
  rarity: string;
  setCode: string;
  setName: string;
  toughness: string | null;
  typeLine: string;
}

interface OwnedVaultCard extends VaultCardSummary {
  condition: string;
  finish: string;
  ownershipId: string;
  quantity: number;
}

interface DeckCard {
  card: VaultCardSummary;
  quantity: number;
}

interface VaultDeck {
  cards: DeckCard[];
  deckId: string;
  name: string;
}

interface VaultSetSearchItem {
  code: string;
  id: string;
  name: string;
}

type VaultSetFilterItem =
  | {
      groupName: string;
      kind: "group";
      sets: VaultSetSearchItem[];
    }
  | {
      kind: "set";
      set: VaultSetSearchItem;
    };

interface VaultCardFilters {
  manaColors: string[];
  manaValues: string[];
  query: string;
  rarities: string[];
  setCodes: string[];
}

interface VaultSearchResults {
  items: VaultCardSummary[];
  pagination: SearchPagination;
}

const VAULT_SOURCE_TABS: VaultSourceTab[] = ["Search", "Vault"];
const PHYSICAL_CONDITIONS = ["Perfect", "Great", "Good", "Poor", "Trash"] as const;
const VAULT_MANA_FILTERS = [
  { icon: "ms-w", symbol: "W" },
  { icon: "ms-u", symbol: "U" },
  { icon: "ms-b", symbol: "B" },
  { icon: "ms-r", symbol: "R" },
  { icon: "ms-g", symbol: "G" }
] as const;
const VAULT_RARITY_OPTIONS = [
  { label: "Common", value: "common" },
  { label: "Uncommon", value: "uncommon" },
  { label: "Rare", value: "rare" },
  { label: "Mythic", value: "mythic" }
] as const;
const VAULT_MANA_VALUE_OPTIONS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10+"] as const;
const VAULT_PAGE_SIZE_OPTIONS = [25, 50, 100, 200] as const;
const VAULT_CARD_ORDER_OPTIONS: { label: string; value: VaultCardOrder }[] = [
  { label: "Name A-Z", value: "name_asc" },
  { label: "Name Z-A", value: "name_desc" },
  { label: "Card # low", value: "collector_number_asc" },
  { label: "Card # high", value: "collector_number_desc" },
  { label: "Mana low", value: "mana_asc" },
  { label: "Mana high", value: "mana_desc" },
  { label: "Rarity low", value: "rarity_asc" },
  { label: "Rarity high", value: "rarity_desc" }
];
const VAULT_RARITY_ORDER = new Map([
  ["common", 1],
  ["uncommon", 2],
  ["rare", 3],
  ["mythic", 4]
]);
const VAULT_FILTER_DROPDOWN_CLOSE_DELAY_MS = 120;
const VAULT_SET_FILTER_PAGE_SIZE = 100;
const VAULT_SET_GROUP_SUFFIXES = [" Commander", " Mystical Archive"] as const;

const LIGHTNING_BOLT: VaultCardSummary = {
  cardId: "lightning-bolt-m10-146",
  collectorNumber: "146",
  colors: ["R"],
  finishes: ["Nonfoil", "Foil"],
  imageUris: {
    normal: "https://api.scryfall.com/cards/named?exact=Lightning%20Bolt&format=image&version=normal",
    small: "https://api.scryfall.com/cards/named?exact=Lightning%20Bolt&format=image&version=small"
  },
  keywords: [],
  layout: "normal",
  manaCost: "{R}",
  manaValue: "1",
  name: "Lightning Bolt",
  oracleText: "Lightning Bolt deals 3 damage to any target.",
  power: null,
  rarity: "Common",
  setCode: "M10",
  setName: "Magic 2010",
  toughness: null,
  typeLine: "Instant"
};

const SERRA_ANGEL: VaultCardSummary = {
  cardId: "serra-angel-dmu-32",
  collectorNumber: "32",
  colors: ["W"],
  finishes: ["Nonfoil", "Foil"],
  imageUris: {
    normal: "https://api.scryfall.com/cards/named?exact=Serra%20Angel&format=image&version=normal",
    small: "https://api.scryfall.com/cards/named?exact=Serra%20Angel&format=image&version=small"
  },
  keywords: ["Flying", "Vigilance"],
  layout: "normal",
  manaCost: "{3}{W}{W}",
  manaValue: "5",
  name: "Serra Angel",
  oracleText: "Flying, vigilance",
  power: "4",
  rarity: "Uncommon",
  setCode: "DMU",
  setName: "Dominaria United",
  toughness: "4",
  typeLine: "Creature - Angel"
};

const COUNTERSPELL: VaultCardSummary = {
  cardId: "counterspell-mh2-267",
  collectorNumber: "267",
  colors: ["U"],
  finishes: ["Nonfoil", "Foil", "Etched"],
  imageUris: {
    normal: "https://api.scryfall.com/cards/named?exact=Counterspell&format=image&version=normal",
    small: "https://api.scryfall.com/cards/named?exact=Counterspell&format=image&version=small"
  },
  keywords: [],
  layout: "normal",
  manaCost: "{U}{U}",
  manaValue: "2",
  name: "Counterspell",
  oracleText: "Counter target spell.",
  power: null,
  rarity: "Uncommon",
  setCode: "MH2",
  setName: "Modern Horizons 2",
  toughness: null,
  typeLine: "Instant"
};

const INITIAL_OWNED_CARDS: OwnedVaultCard[] = [
  {
    ...LIGHTNING_BOLT,
    condition: "Great",
    finish: "Nonfoil",
    ownershipId: "owned-lightning-bolt-nonfoil-great",
    quantity: 2
  },
  {
    ...SERRA_ANGEL,
    condition: "Good",
    finish: "Foil",
    ownershipId: "owned-serra-angel-foil-good",
    quantity: 1
  }
];

const INITIAL_DECKS: VaultDeck[] = [
  {
    deckId: "deck-1",
    name: "Deck 1",
    cards: [
      { card: LIGHTNING_BOLT, quantity: 4 },
      { card: SERRA_ANGEL, quantity: 1 }
    ]
  },
  {
    deckId: "deck-2",
    name: "Deck 2",
    cards: [{ card: COUNTERSPELL, quantity: 2 }]
  },
  {
    deckId: "deck-3",
    name: "Deck 3",
    cards: []
  }
];

export function VaultDeckBuilderPage() {
  const [sourceTab, setSourceTab] = useState<VaultSourceTab>("Search");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedSetCodes, setSelectedSetCodes] = useState<string[]>([]);
  const [selectedManaColors, setSelectedManaColors] = useState<string[]>([]);
  const [selectedRarities, setSelectedRarities] = useState<string[]>([]);
  const [selectedManaValues, setSelectedManaValues] = useState<string[]>([]);
  const [openFilter, setOpenFilter] = useState<VaultFilterName>(null);
  const [expandedSetGroups, setExpandedSetGroups] = useState<string[]>([]);
  const [setFilterQuery, setSetFilterQuery] = useState("");
  const [vaultSearchQuery, setVaultSearchQuery] = useState("");
  const [vaultSelectedSetCodes, setVaultSelectedSetCodes] = useState<string[]>([]);
  const [vaultSelectedManaColors, setVaultSelectedManaColors] = useState<string[]>([]);
  const [vaultSelectedRarities, setVaultSelectedRarities] = useState<string[]>([]);
  const [vaultSelectedManaValues, setVaultSelectedManaValues] = useState<string[]>([]);
  const [vaultExpandedSetGroups, setVaultExpandedSetGroups] = useState<string[]>([]);
  const [vaultSetFilterQuery, setVaultSetFilterQuery] = useState("");
  const [submittedSearchFilters, setSubmittedSearchFilters] = useState<VaultCardFilters | null>(null);
  const [sourcePageSize, setSourcePageSize] = useState<number>(VAULT_PAGE_SIZE_OPTIONS[0]);
  const [sourcePage, setSourcePage] = useState(1);
  const [sourceOrder, setSourceOrder] = useState<VaultCardOrder>("name_asc");
  const [availableSets, setAvailableSets] = useState<VaultSetSearchItem[]>([]);
  const [searchResults, setSearchResults] = useState<VaultSearchResults | null>(null);
  const [isSearchingSourceCards, setIsSearchingSourceCards] = useState(false);
  const [sourceSearchError, setSourceSearchError] = useState<string | null>(null);
  const [setListError, setSetListError] = useState<string | null>(null);
  const [deckSearchQuery, setDeckSearchQuery] = useState("");
  const [deckSelectedSetCodes, setDeckSelectedSetCodes] = useState<string[]>([]);
  const [deckSelectedManaColors, setDeckSelectedManaColors] = useState<string[]>([]);
  const [deckSelectedRarities, setDeckSelectedRarities] = useState<string[]>([]);
  const [deckSelectedManaValues, setDeckSelectedManaValues] = useState<string[]>([]);
  const [openDeckFilter, setOpenDeckFilter] = useState<VaultFilterName>(null);
  const [deckExpandedSetGroups, setDeckExpandedSetGroups] = useState<string[]>([]);
  const [deckSetFilterQuery, setDeckSetFilterQuery] = useState("");
  const [ownedCards, setOwnedCards] = useState<OwnedVaultCard[]>(INITIAL_OWNED_CARDS);
  const [decks, setDecks] = useState<VaultDeck[]>(INITIAL_DECKS);
  const [activeDeckId, setActiveDeckId] = useState(INITIAL_DECKS[0].deckId);
  const [isCreateDeckDialogOpen, setIsCreateDeckDialogOpen] = useState(false);
  const [copySourceDeckId, setCopySourceDeckId] = useState(INITIAL_DECKS[0].deckId);
  const [selectedCard, setSelectedCard] = useState<VaultCardSummary | null>(null);

  const activeDeck = decks.find((deck) => deck.deckId === activeDeckId) ?? INITIAL_DECKS[0];
  const sourceSearchQuery = sourceTab === "Search" ? searchQuery : vaultSearchQuery;
  const sourceSelectedSetCodes = sourceTab === "Search" ? selectedSetCodes : vaultSelectedSetCodes;
  const sourceSelectedManaColors = sourceTab === "Search" ? selectedManaColors : vaultSelectedManaColors;
  const sourceSelectedRarities = sourceTab === "Search" ? selectedRarities : vaultSelectedRarities;
  const sourceSelectedManaValues = sourceTab === "Search" ? selectedManaValues : vaultSelectedManaValues;
  const sourceExpandedSetGroups = sourceTab === "Search" ? expandedSetGroups : vaultExpandedSetGroups;
  const sourceSetFilterQuery = sourceTab === "Search" ? setFilterQuery : vaultSetFilterQuery;
  const sourceSetCandidates = sourceTab === "Search" ? availableSets : setsForCards(ownedCards);
  const sourceSetFilterItems = groupSetFilterItems(filterSetsForQuery(sourceSetCandidates, sourceSetFilterQuery));
  const currentSearchFilters = {
    manaColors: selectedManaColors,
    manaValues: selectedManaValues,
    query: searchQuery,
    rarities: selectedRarities,
    setCodes: selectedSetCodes
  };
  const filteredOwnedCards = ownedCards.filter((ownedCard) =>
    cardMatchesVaultFilters(ownedCard, {
      manaColors: vaultSelectedManaColors,
      manaValues: vaultSelectedManaValues,
      query: vaultSearchQuery,
      rarities: vaultSelectedRarities,
      setCodes: vaultSelectedSetCodes
    })
  );
  const filteredDeckCards = activeDeck.cards.filter((deckCard) =>
    cardMatchesVaultFilters(deckCard.card, {
      manaColors: deckSelectedManaColors,
      manaValues: deckSelectedManaValues,
      query: deckSearchQuery,
      rarities: deckSelectedRarities,
      setCodes: deckSelectedSetCodes
    })
  );
  const deckSetFilterCards = facetDeckCards(activeDeck.cards, "set", {
    manaColors: deckSelectedManaColors,
    manaValues: deckSelectedManaValues,
    query: deckSearchQuery,
    rarities: deckSelectedRarities,
    setCodes: deckSelectedSetCodes
  });
  const deckManaFilterCards = facetDeckCards(activeDeck.cards, "mana", {
    manaColors: deckSelectedManaColors,
    manaValues: deckSelectedManaValues,
    query: deckSearchQuery,
    rarities: deckSelectedRarities,
    setCodes: deckSelectedSetCodes
  });
  const deckRarityFilterCards = facetDeckCards(activeDeck.cards, "rarity", {
    manaColors: deckSelectedManaColors,
    manaValues: deckSelectedManaValues,
    query: deckSearchQuery,
    rarities: deckSelectedRarities,
    setCodes: deckSelectedSetCodes
  });
  const deckManaValueFilterCards = facetDeckCards(activeDeck.cards, "totalMana", {
    manaColors: deckSelectedManaColors,
    manaValues: deckSelectedManaValues,
    query: deckSearchQuery,
    rarities: deckSelectedRarities,
    setCodes: deckSelectedSetCodes
  });
  const deckSetFilterItems = groupSetFilterItems(filterSetsForQuery(setsForCards(deckSetFilterCards), deckSetFilterQuery));
  const deckManaFilterOptions = VAULT_MANA_FILTERS.filter((manaColor) =>
    deckManaFilterCards.some((card) => card.colors.includes(manaColor.symbol))
  );
  const deckRarityOptions = VAULT_RARITY_OPTIONS.filter((rarityOption) =>
    deckRarityFilterCards.some((card) => card.rarity.toLowerCase() === rarityOption.value)
  );
  const deckManaValueOptions = VAULT_MANA_VALUE_OPTIONS.filter((manaValue) =>
    deckManaValueFilterCards.some((card) => cardMatchesManaValue(card, manaValue))
  );
  const sortedOwnedCards = orderVaultCards(filteredOwnedCards, sourceOrder);
  const activeSourceCardCount =
    sourceTab === "Search" ? searchResultTotalCount(searchResults) : sortedOwnedCards.length;
  const sourcePagination =
    sourceTab === "Search"
      ? vaultSearchPagination(searchResults, sourcePageSize, sourcePage)
      : vaultPagination(activeSourceCardCount, sourcePageSize, sourcePage);
  const paginatedSearchCards = searchResults?.items ?? [];
  const paginatedOwnedCards = paginateVaultCards(sortedOwnedCards, sourcePagination);
  const activeDeckCount = activeDeck.cards.reduce((total, deckCard) => total + deckCard.quantity, 0);
  const sourceFiltersAreActive =
    sourceSearchQuery.trim().length > 0 ||
    sourceSelectedSetCodes.length > 0 ||
    sourceSelectedManaColors.length > 0 ||
    sourceSelectedRarities.length > 0 ||
    sourceSelectedManaValues.length > 0 ||
    sourceSetFilterQuery.trim().length > 0 ||
    sourceExpandedSetGroups.length > 0 ||
    (sourceTab === "Search" && submittedSearchFilters !== null);

  useEffect(() => {
    setSourcePage(1);
  }, [
    sourceExpandedSetGroups,
    sourceOrder,
    sourcePageSize,
    sourceSearchQuery,
    sourceSelectedManaColors,
    sourceSelectedManaValues,
    sourceSelectedRarities,
    sourceSelectedSetCodes,
    sourceSetFilterQuery,
    sourceTab
  ]);

  useEffect(() => {
    let isCurrent = true;

    async function loadSets() {
      try {
        const sets = await loadAllVaultSets();
        if (isCurrent) {
          setAvailableSets(sets);
          setSetListError(null);
        }
      } catch {
        if (isCurrent) {
          setSetListError("Set list unavailable.");
        }
      }
    }

    void loadSets();
    return () => {
      isCurrent = false;
    };
  }, []);

  useEffect(() => {
    setDeckSearchQuery("");
    setDeckSelectedSetCodes([]);
    setDeckSelectedManaColors([]);
    setDeckSelectedRarities([]);
    setDeckSelectedManaValues([]);
    setOpenDeckFilter(null);
    setDeckExpandedSetGroups([]);
    setDeckSetFilterQuery("");
  }, [activeDeckId]);

  function updateOwnedCard(
    ownershipId: string,
    field: "condition" | "finish" | "quantity",
    value: string
  ) {
    setOwnedCards((currentCards) =>
      currentCards.map((ownedCard) => {
        if (ownedCard.ownershipId !== ownershipId) {
          return ownedCard;
        }

        if (field === "quantity") {
          return { ...ownedCard, quantity: positiveQuantity(value) };
        }

        return { ...ownedCard, [field]: value };
      })
    );
  }

  function addCardToActiveDeck(card: VaultCardSummary, quantity = 1) {
    setDecks((currentDecks) =>
      currentDecks.map((deck) => {
        if (deck.deckId !== activeDeck.deckId) {
          return deck;
        }

        const existingDeckCard = deck.cards.find((deckCard) => deckCard.card.cardId === card.cardId);
        if (existingDeckCard) {
          return {
            ...deck,
            cards: deck.cards.map((deckCard) =>
              deckCard.card.cardId === card.cardId
                ? { ...deckCard, quantity: deckCard.quantity + quantity }
                : deckCard
            )
          };
        }

        return {
          ...deck,
          cards: [...deck.cards, { card, quantity }]
        };
      })
    );
  }

  function createDeck(mode: "empty" | "copy") {
    const sourceDeck = decks.find((deck) => deck.deckId === copySourceDeckId);
    const nextDeckNumber = decks.length + 1;
    const nextDeck: VaultDeck = {
      deckId: `deck-${nextDeckNumber}`,
      name: `Deck ${nextDeckNumber}`,
      cards: mode === "copy" && sourceDeck ? sourceDeck.cards.map((deckCard) => ({ ...deckCard })) : []
    };

    setDecks((currentDecks) => [...currentDecks, nextDeck]);
    setActiveDeckId(nextDeck.deckId);
    setCopySourceDeckId(nextDeck.deckId);
    setIsCreateDeckDialogOpen(false);
  }

  function updateSourceSearchQuery(value: string) {
    if (sourceTab === "Search") {
      setSearchQuery(value);
      return;
    }

    setVaultSearchQuery(value);
  }

  function toggleSetCode(setCode: string) {
    if (sourceTab === "Search") {
      setSelectedSetCodes((current) => toggleSelected(current, setCode));
      return;
    }

    setVaultSelectedSetCodes((current) => toggleSelected(current, setCode));
  }

  function toggleSetGroup(sets: VaultSetSearchItem[]) {
    const setCodes = sets.map((set) => set.code);
    const toggleGroup = (current: string[]) => {
      const hasEverySet = setCodes.every((setCode) => current.includes(setCode));
      if (hasEverySet) {
        return current.filter((setCode) => !setCodes.includes(setCode));
      }

      return [...current, ...setCodes.filter((setCode) => !current.includes(setCode))];
    };

    if (sourceTab === "Search") {
      setSelectedSetCodes(toggleGroup);
      return;
    }

    setVaultSelectedSetCodes(toggleGroup);
  }

  function toggleDeckSetGroup(sets: VaultSetSearchItem[]) {
    const setCodes = sets.map((set) => set.code);
    setDeckSelectedSetCodes((current) => {
      const hasEverySet = setCodes.every((setCode) => current.includes(setCode));
      if (hasEverySet) {
        return current.filter((setCode) => !setCodes.includes(setCode));
      }

      return [...current, ...setCodes.filter((setCode) => !current.includes(setCode))];
    });
  }

  function toggleExpandedSetGroup(groupName: string) {
    if (sourceTab === "Search") {
      setExpandedSetGroups((current) => toggleSelected(current, groupName));
      return;
    }

    setVaultExpandedSetGroups((current) => toggleSelected(current, groupName));
  }

  function toggleDeckSetCode(setCode: string) {
    setDeckSelectedSetCodes((current) => toggleSelected(current, setCode));
  }

  function toggleDeckExpandedSetGroup(groupName: string) {
    setDeckExpandedSetGroups((current) => toggleSelected(current, groupName));
  }

  function toggleManaColor(symbol: string) {
    if (sourceTab === "Search") {
      setSelectedManaColors((current) => toggleSelected(current, symbol));
      return;
    }

    setVaultSelectedManaColors((current) => toggleSelected(current, symbol));
  }

  function toggleDeckManaColor(symbol: string) {
    setDeckSelectedManaColors((current) => toggleSelected(current, symbol));
  }

  function toggleRarity(rarity: string) {
    if (sourceTab === "Search") {
      setSelectedRarities((current) => toggleSelected(current, rarity));
      return;
    }

    setVaultSelectedRarities((current) => toggleSelected(current, rarity));
  }

  function toggleDeckRarity(rarity: string) {
    setDeckSelectedRarities((current) => toggleSelected(current, rarity));
  }

  function toggleManaValue(manaValue: string) {
    if (sourceTab === "Search") {
      setSelectedManaValues((current) => toggleSelected(current, manaValue));
      return;
    }

    setVaultSelectedManaValues((current) => toggleSelected(current, manaValue));
  }

  function toggleDeckManaValue(manaValue: string) {
    setDeckSelectedManaValues((current) => toggleSelected(current, manaValue));
  }

  function toggleFilter(filter: Exclude<VaultFilterName, null>) {
    setOpenFilter((current) => (current === filter ? null : filter));
  }

  function toggleDeckFilter(filter: Exclude<VaultFilterName, null>) {
    setOpenDeckFilter((current) => (current === filter ? null : filter));
  }

  function closeFilter(filter: Exclude<VaultFilterName, null>) {
    setOpenFilter((current) => (current === filter ? null : current));
  }

  function closeDeckFilter(filter: Exclude<VaultFilterName, null>) {
    setOpenDeckFilter((current) => (current === filter ? null : current));
  }

  function clearSourceSetCodes() {
    if (sourceTab === "Search") {
      setSelectedSetCodes([]);
      return;
    }

    setVaultSelectedSetCodes([]);
  }

  function clearSourceManaColors() {
    if (sourceTab === "Search") {
      setSelectedManaColors([]);
      return;
    }

    setVaultSelectedManaColors([]);
  }

  function clearSourceRarities() {
    if (sourceTab === "Search") {
      setSelectedRarities([]);
      return;
    }

    setVaultSelectedRarities([]);
  }

  function clearSourceManaValues() {
    if (sourceTab === "Search") {
      setSelectedManaValues([]);
      return;
    }

    setVaultSelectedManaValues([]);
  }

  function updateSourceSetFilterQuery(value: string) {
    if (sourceTab === "Search") {
      setSetFilterQuery(value);
      return;
    }

    setVaultSetFilterQuery(value);
  }

  function searchSourceCards() {
    if (sourceTab === "Search") {
      const searchFilters = currentSearchFilters;
      setSubmittedSearchFilters(searchFilters);
      setSourcePage(1);
      setOpenFilter(null);
      void loadSearchCards(searchFilters, 1, sourcePageSize, sourceOrder);
      return;
    }

    setSourcePage(1);
    setOpenFilter(null);
  }

  function resetSourceFilters() {
    if (sourceTab === "Search") {
      setSearchQuery("");
      setSelectedSetCodes([]);
      setSelectedManaColors([]);
      setSelectedRarities([]);
      setSelectedManaValues([]);
      setSetFilterQuery("");
      setExpandedSetGroups([]);
      setSubmittedSearchFilters(null);
      setSearchResults(null);
      setIsSearchingSourceCards(false);
      setSourceSearchError(null);
    } else {
      setVaultSearchQuery("");
      setVaultSelectedSetCodes([]);
      setVaultSelectedManaColors([]);
      setVaultSelectedRarities([]);
      setVaultSelectedManaValues([]);
      setVaultSetFilterQuery("");
      setVaultExpandedSetGroups([]);
    }

    setSourcePage(1);
    setOpenFilter(null);
  }

  function updateSourcePageSize(event: ChangeEvent<HTMLSelectElement>) {
    const nextPageSize = Number(event.target.value);
    setSourcePageSize(nextPageSize);
    setSourcePage(1);
    if (sourceTab === "Search" && submittedSearchFilters) {
      void loadSearchCards(submittedSearchFilters, 1, nextPageSize, sourceOrder);
    }
  }

  function updateSourceOrder(event: ChangeEvent<HTMLSelectElement>) {
    const nextOrder = event.target.value as VaultCardOrder;
    setSourceOrder(nextOrder);
    setSourcePage(1);
    if (sourceTab === "Search" && submittedSearchFilters) {
      void loadSearchCards(submittedSearchFilters, 1, sourcePageSize, nextOrder);
    }
  }

  function updateSourcePage(nextPage: number) {
    setSourcePage(nextPage);
    if (sourceTab === "Search" && submittedSearchFilters) {
      void loadSearchCards(submittedSearchFilters, nextPage, sourcePageSize, sourceOrder);
    }
  }

  async function loadSearchCards(
    filters: VaultCardFilters,
    page: number,
    pageSize: number,
    order: VaultCardOrder
  ) {
    setIsSearchingSourceCards(true);
    setSourceSearchError(null);
    try {
      const response = await searchCards({
        colors: filters.manaColors,
        limit: pageSize,
        manaValues: filters.manaValues,
        offset: (page - 1) * pageSize,
        order: order === "name_asc" ? undefined : order,
        query: filters.query,
        rarities: filters.rarities,
        setCodes: filters.setCodes
      });
      setSearchResults({
        items: response.items.map(vaultCardFromSearchItem),
        pagination: response.pagination
      });
    } catch {
      setSearchResults(null);
      setSourceSearchError("We could not search cards right now.");
    } finally {
      setIsSearchingSourceCards(false);
    }
  }

  return (
    <section className="section psl-page-section psl-vault-page">
      <div className="psl-vault-deck-workspace">
        <section className="psl-vault-source-pane" aria-labelledby="vault-source-heading">
          <div className="psl-vault-source-workspace">
            <div className="psl-source-side-tab-list" role="tablist" aria-label="Vault source tabs">
              {VAULT_SOURCE_TABS.map((tab) => (
                <button
                  aria-controls="vault-source-panel"
                  aria-selected={sourceTab === tab}
                  className="psl-source-side-tab"
                  key={tab}
                  onClick={() => setSourceTab(tab)}
                  role="tab"
                  type="button"
                >
                  {tab}
                </button>
              ))}
            </div>

            <div className="psl-vault-source-content">
              <div className="psl-vault-search-panel psl-source-search-panel">
                <div className="field psl-vault-search-field">
                  <label className="label" htmlFor="vault-card-search">
                    Card search
                  </label>
                  <div className="control has-icons-left">
                    <input
                      className="input"
                      id="vault-card-search"
                      onChange={(event) => updateSourceSearchQuery(event.target.value)}
                      placeholder={sourceTab === "Search" ? "Search all cards" : "Search Vault"}
                      type="search"
                      value={sourceSearchQuery}
                    />
                    <span className="icon is-left">
                      <Search aria-hidden="true" size={16} />
                    </span>
                  </div>
                </div>

                <VaultFilterDropdown
                  className="psl-vault-set-filter"
                  isOpen={openFilter === "set"}
                  label="Set"
                  onClose={() => closeFilter("set")}
                  onToggle={() => toggleFilter("set")}
                  summary={filterSummary("All", sourceSelectedSetCodes.length)}
                >
                  <ClearSelectedOption
                    disabled={sourceSelectedSetCodes.length === 0}
                    onClear={clearSourceSetCodes}
                  />
                  <div className="control psl-set-filter-search">
                    <input
                      aria-label="Search sets"
                      className="input"
                      onChange={(event) => updateSourceSetFilterQuery(event.target.value)}
                      placeholder="Search sets"
                      type="search"
                      value={sourceSetFilterQuery}
                    />
                  </div>
                  <div className="psl-filter-option-list">
                    {sourceSetFilterItems.length > 0 ? (
                      sourceSetFilterItems.map((item) =>
                        item.kind === "group" ? (
                          <SetFilterGroup
                            expanded={sourceExpandedSetGroups.includes(item.groupName)}
                            groupName={item.groupName}
                            key={item.groupName}
                            onToggleExpanded={() => toggleExpandedSetGroup(item.groupName)}
                            onToggleGroup={() => toggleSetGroup(item.sets)}
                            onToggleSet={toggleSetCode}
                            selectedSetCodes={sourceSelectedSetCodes}
                            sets={item.sets}
                          />
                        ) : (
                          <SetFilterOption
                            key={item.set.id}
                            onToggle={() => toggleSetCode(item.set.code)}
                            selected={sourceSelectedSetCodes.includes(item.set.code)}
                            set={item.set}
                          />
                        )
                      )
                    ) : (
                      <p className="psl-filter-empty">No sets match.</p>
                    )}
                  </div>
                  {sourceTab === "Search" && setListError ? (
                    <p className="help is-warning">{setListError}</p>
                  ) : null}
                </VaultFilterDropdown>

                <VaultFilterDropdown
                  className="psl-vault-mana-filter"
                  isOpen={openFilter === "mana"}
                  label="Mana"
                  onClose={() => closeFilter("mana")}
                  onToggle={() => toggleFilter("mana")}
                  summary={filterSummary("Any", sourceSelectedManaColors.length)}
                >
                  <ClearSelectedOption
                    disabled={sourceSelectedManaColors.length === 0}
                    onClear={clearSourceManaColors}
                  />
                  <div className="psl-filter-option-list psl-vault-mana-filter-list">
                    {VAULT_MANA_FILTERS.map((manaColor) => (
                      <label className="psl-filter-option psl-vault-mana-filter-option" key={manaColor.symbol}>
                        <input
                          checked={sourceSelectedManaColors.includes(manaColor.symbol)}
                          onChange={() => toggleManaColor(manaColor.symbol)}
                          type="checkbox"
                        />
                        <span className="psl-vault-mana-choice">
                          <i
                            aria-hidden="true"
                            className={`ms ${manaColor.icon} ms-cost ms-shadow psl-vault-filter-mana-symbol`}
                          />
                          <span>{manaColor.symbol}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </VaultFilterDropdown>

                <VaultFilterDropdown
                  className="psl-vault-rarity-filter"
                  isOpen={openFilter === "rarity"}
                  label="Rarity"
                  onClose={() => closeFilter("rarity")}
                  onToggle={() => toggleFilter("rarity")}
                  summary={filterSummary("Any", sourceSelectedRarities.length)}
                >
                  <ClearSelectedOption
                    disabled={sourceSelectedRarities.length === 0}
                    onClear={clearSourceRarities}
                  />
                  <div className="psl-filter-option-list">
                    {VAULT_RARITY_OPTIONS.map((rarityOption) => (
                      <label className="psl-filter-option" key={rarityOption.value}>
                        <input
                          checked={sourceSelectedRarities.includes(rarityOption.value)}
                          onChange={() => toggleRarity(rarityOption.value)}
                          type="checkbox"
                        />
                        <span
                          aria-hidden="true"
                          className={`psl-rarity-swatch psl-rarity-${rarityOption.value}`}
                        />
                        <span>{rarityOption.label}</span>
                      </label>
                    ))}
                  </div>
                </VaultFilterDropdown>

                <VaultFilterDropdown
                  className="psl-vault-total-mana-filter"
                  isOpen={openFilter === "totalMana"}
                  label="Total mana"
                  onClose={() => closeFilter("totalMana")}
                  onToggle={() => toggleFilter("totalMana")}
                  summary={filterSummary("Any", sourceSelectedManaValues.length, VAULT_MANA_VALUE_OPTIONS.length, "All")}
                >
                  <ClearSelectedOption
                    disabled={sourceSelectedManaValues.length === 0}
                    onClear={clearSourceManaValues}
                  />
                  <div className="psl-filter-option-list psl-mana-filter-list">
                    {VAULT_MANA_VALUE_OPTIONS.map((manaValue) => (
                      <label className="psl-filter-option" key={manaValue}>
                        <input
                          checked={sourceSelectedManaValues.includes(manaValue)}
                          onChange={() => toggleManaValue(manaValue)}
                          type="checkbox"
                        />
                        <span>{manaValue}</span>
                      </label>
                    ))}
                  </div>
                </VaultFilterDropdown>

                <div className="field psl-vault-search-action-field">
                  <button
                    className="button psl-vault-toolbar-button"
                    disabled={sourceTab === "Search" && isSearchingSourceCards}
                    onClick={searchSourceCards}
                    type="button"
                  >
                    <Search aria-hidden="true" size={14} />
                    <span>{sourceTab === "Search" && isSearchingSourceCards ? "Searching" : "Search"}</span>
                  </button>
                </div>

                <div className="field psl-vault-search-action-field">
                  <button
                    className="button psl-vault-toolbar-button"
                    disabled={!sourceFiltersAreActive}
                    onClick={resetSourceFilters}
                    type="button"
                  >
                    <RotateCcw aria-hidden="true" size={14} />
                    <span>Reset</span>
                  </button>
                </div>
              </div>

              <div
                aria-label={sourceTab}
                className="psl-vault-card-list"
                id="vault-source-panel"
                role="tabpanel"
              >
                <SourceResultControls
                  currentPage={sourcePagination.currentPage}
                  onOrderChange={updateSourceOrder}
                  onPageChange={updateSourcePage}
                  onPageSizeChange={updateSourcePageSize}
                  order={sourceOrder}
                  pageSize={sourcePageSize}
                  rangeText={sourcePagination.rangeText}
                  totalPages={sourcePagination.totalPages}
                />
                <div className={`psl-vault-card-scroll-area psl-vault-card-scroll-area-${sourceTab.toLowerCase()}`}>
                  {sourceTab === "Search" ? (
                    isSearchingSourceCards ? (
                      <p className="psl-vault-empty-state">Searching cards.</p>
                    ) : sourceSearchError ? (
                      <p className="psl-vault-empty-state">{sourceSearchError}</p>
                    ) : paginatedSearchCards.length > 0 ? (
                      <div className="psl-vault-search-card-grid">
                        {paginatedSearchCards.map((card) => (
                          <VaultSearchCardTile card={card} key={card.cardId} onSelect={setSelectedCard} />
                        ))}
                      </div>
                    ) : (
                      <p className="psl-vault-empty-state">
                        {submittedSearchFilters === null ? "Search to show cards." : "No cards match this search."}
                      </p>
                    )
                  ) : ownedCards.length > 0 && paginatedOwnedCards.length > 0 ? (
                    paginatedOwnedCards.map((ownedCard) => (
                      <VaultMiniCard
                        card={ownedCard}
                        condition={ownedCard.condition}
                        finish={ownedCard.finish}
                        key={ownedCard.ownershipId}
                        onAddToDeck={() => addCardToActiveDeck(ownedCard)}
                        onConditionChange={(condition) =>
                          updateOwnedCard(ownedCard.ownershipId, "condition", condition)
                        }
                        onFinishChange={(finish) => updateOwnedCard(ownedCard.ownershipId, "finish", finish)}
                        onQuantityChange={(quantity) =>
                          updateOwnedCard(ownedCard.ownershipId, "quantity", quantity)
                        }
                        quantity={String(ownedCard.quantity)}
                        variant="vault"
                      />
                    ))
                  ) : ownedCards.length > 0 ? (
                    <p className="psl-vault-empty-state">No Vault cards match this search.</p>
                  ) : (
                    <p className="psl-vault-empty-state">Your Vault is empty.</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="psl-deck-builder-pane" aria-labelledby="deck-builder-heading">
          <div className="psl-deck-builder-workspace">
            <div className="psl-deck-side-tab-list" role="tablist" aria-label="Deck tabs">
              {decks.map((deck) => (
                <button
                  aria-controls="deck-builder-panel"
                  aria-selected={activeDeck.deckId === deck.deckId}
                  className="psl-deck-side-tab"
                  key={deck.deckId}
                  onClick={() => setActiveDeckId(deck.deckId)}
                  role="tab"
                  type="button"
                >
                  {deck.name}
                </button>
              ))}
              <button
                aria-label="Create deck"
                className="psl-deck-side-tab psl-deck-side-tab-add"
                onClick={() => setIsCreateDeckDialogOpen(true)}
                role="tab"
                type="button"
              >
                <Plus aria-hidden="true" size={17} />
              </button>
            </div>

            <div className="psl-deck-builder-content">
              <div className="psl-vault-search-panel psl-deck-search-panel">
                <div className="field psl-vault-search-field">
                  <label className="label" htmlFor="deck-card-search">
                    Deck search
                  </label>
                  <div className="control has-icons-left">
                    <input
                      className="input"
                      id="deck-card-search"
                      onChange={(event) => setDeckSearchQuery(event.target.value)}
                      placeholder="Search deck"
                      type="search"
                      value={deckSearchQuery}
                    />
                    <span className="icon is-left">
                      <Search aria-hidden="true" size={16} />
                    </span>
                  </div>
                </div>

                <VaultFilterDropdown
                  ariaLabel="Deck set"
                  className="psl-vault-set-filter"
                  isOpen={openDeckFilter === "set"}
                  label="Set"
                  onClose={() => closeDeckFilter("set")}
                  onToggle={() => toggleDeckFilter("set")}
                  summary={filterSummary("All", deckSelectedSetCodes.length)}
                >
                  <ClearSelectedOption
                    disabled={deckSelectedSetCodes.length === 0}
                    onClear={() => setDeckSelectedSetCodes([])}
                  />
                  <div className="control psl-set-filter-search">
                    <input
                      aria-label="Search deck sets"
                      className="input"
                      onChange={(event) => setDeckSetFilterQuery(event.target.value)}
                      placeholder="Search sets"
                      type="search"
                      value={deckSetFilterQuery}
                    />
                  </div>
                  <div className="psl-filter-option-list">
                    {deckSetFilterItems.length > 0 ? (
                      deckSetFilterItems.map((item) =>
                        item.kind === "group" ? (
                          <SetFilterGroup
                            expanded={deckExpandedSetGroups.includes(item.groupName)}
                            groupName={item.groupName}
                            key={item.groupName}
                            onToggleExpanded={() => toggleDeckExpandedSetGroup(item.groupName)}
                            onToggleGroup={() => toggleDeckSetGroup(item.sets)}
                            onToggleSet={toggleDeckSetCode}
                            selectedSetCodes={deckSelectedSetCodes}
                            sets={item.sets}
                          />
                        ) : (
                          <SetFilterOption
                            key={item.set.id}
                            onToggle={() => toggleDeckSetCode(item.set.code)}
                            selected={deckSelectedSetCodes.includes(item.set.code)}
                            set={item.set}
                          />
                        )
                      )
                    ) : (
                      <p className="psl-filter-empty">No sets match.</p>
                    )}
                  </div>
                </VaultFilterDropdown>

                <VaultFilterDropdown
                  ariaLabel="Deck mana"
                  className="psl-vault-mana-filter"
                  isOpen={openDeckFilter === "mana"}
                  label="Mana"
                  onClose={() => closeDeckFilter("mana")}
                  onToggle={() => toggleDeckFilter("mana")}
                  summary={filterSummary("Any", deckSelectedManaColors.length)}
                >
                  <ClearSelectedOption
                    disabled={deckSelectedManaColors.length === 0}
                    onClear={() => setDeckSelectedManaColors([])}
                  />
                  <div className="psl-filter-option-list psl-vault-mana-filter-list">
                    {deckManaFilterOptions.length > 0 ? (
                      deckManaFilterOptions.map((manaColor) => (
                        <label className="psl-filter-option psl-vault-mana-filter-option" key={manaColor.symbol}>
                          <input
                            checked={deckSelectedManaColors.includes(manaColor.symbol)}
                            onChange={() => toggleDeckManaColor(manaColor.symbol)}
                            type="checkbox"
                          />
                          <span className="psl-vault-mana-choice">
                            <i
                              aria-hidden="true"
                              className={`ms ${manaColor.icon} ms-cost ms-shadow psl-vault-filter-mana-symbol`}
                            />
                            <span>{manaColor.symbol}</span>
                          </span>
                        </label>
                      ))
                    ) : (
                      <p className="psl-filter-empty">No mana colors in this deck.</p>
                    )}
                  </div>
                </VaultFilterDropdown>

                <VaultFilterDropdown
                  ariaLabel="Deck rarity"
                  className="psl-vault-rarity-filter"
                  isOpen={openDeckFilter === "rarity"}
                  label="Rarity"
                  onClose={() => closeDeckFilter("rarity")}
                  onToggle={() => toggleDeckFilter("rarity")}
                  summary={filterSummary("Any", deckSelectedRarities.length)}
                >
                  <ClearSelectedOption
                    disabled={deckSelectedRarities.length === 0}
                    onClear={() => setDeckSelectedRarities([])}
                  />
                  <div className="psl-filter-option-list">
                    {deckRarityOptions.length > 0 ? (
                      deckRarityOptions.map((rarityOption) => (
                        <label className="psl-filter-option" key={rarityOption.value}>
                          <input
                            checked={deckSelectedRarities.includes(rarityOption.value)}
                            onChange={() => toggleDeckRarity(rarityOption.value)}
                            type="checkbox"
                          />
                          <span
                            aria-hidden="true"
                            className={`psl-rarity-swatch psl-rarity-${rarityOption.value}`}
                          />
                          <span>{rarityOption.label}</span>
                        </label>
                      ))
                    ) : (
                      <p className="psl-filter-empty">No rarities in this deck.</p>
                    )}
                  </div>
                </VaultFilterDropdown>

                <VaultFilterDropdown
                  ariaLabel="Deck total mana"
                  className="psl-vault-total-mana-filter"
                  isOpen={openDeckFilter === "totalMana"}
                  label="Total mana"
                  onClose={() => closeDeckFilter("totalMana")}
                  onToggle={() => toggleDeckFilter("totalMana")}
                  summary={filterSummary("Any", deckSelectedManaValues.length, VAULT_MANA_VALUE_OPTIONS.length, "All")}
                >
                  <ClearSelectedOption
                    disabled={deckSelectedManaValues.length === 0}
                    onClear={() => setDeckSelectedManaValues([])}
                  />
                  <div className="psl-filter-option-list psl-mana-filter-list">
                    {deckManaValueOptions.length > 0 ? (
                      deckManaValueOptions.map((manaValue) => (
                        <label className="psl-filter-option" key={manaValue}>
                          <input
                            checked={deckSelectedManaValues.includes(manaValue)}
                            onChange={() => toggleDeckManaValue(manaValue)}
                            type="checkbox"
                          />
                          <span>{manaValue}</span>
                        </label>
                      ))
                    ) : (
                      <p className="psl-filter-empty">No mana values in this deck.</p>
                    )}
                  </div>
                </VaultFilterDropdown>
              </div>

              <div
                aria-labelledby="deck-builder-heading"
                className="psl-deck-builder-surface"
                id="deck-builder-panel"
                role="tabpanel"
              >
                <div className="psl-deck-builder-header">
                  <div>
                    <p className="psl-eyebrow">Active deck</p>
                    <h2 id="deck-builder-heading">{activeDeck.name}</h2>
                  </div>
                  <span className="tag is-light">{activeDeckCount} cards</span>
                </div>
                {activeDeck.cards.length > 0 && filteredDeckCards.length > 0 ? (
                  <ul className="psl-deck-card-list">
                    {filteredDeckCards.map((deckCard) => (
                      <DeckCardRow
                        deckCard={deckCard}
                        key={deckCard.card.cardId}
                        ownershipStatus={deckOwnershipStatus(deckCard, ownedCards)}
                      />
                    ))}
                  </ul>
                ) : activeDeck.cards.length > 0 ? (
                  <div className="psl-vault-empty-state psl-deck-empty-state">
                    No deck cards match this filter.
                  </div>
                ) : (
                  <div className="psl-vault-empty-state psl-deck-empty-state">
                    Empty deck
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>

      {isCreateDeckDialogOpen ? (
        <div className="psl-vault-modal-backdrop">
          <section
            aria-labelledby="create-deck-dialog-heading"
            aria-modal="true"
            className="psl-vault-modal"
            role="dialog"
          >
            <div className="psl-vault-modal-header">
              <h2 id="create-deck-dialog-heading">Create Deck</h2>
              <button
                aria-label="Close deck creator"
                className="psl-vault-modal-close"
                onClick={() => setIsCreateDeckDialogOpen(false)}
                type="button"
              >
                X
              </button>
            </div>
            <div className="psl-create-deck-actions">
              <button
                className="button psl-vault-action-button"
                onClick={() => createDeck("empty")}
                type="button"
              >
                <FilePlus2 aria-hidden="true" size={18} />
                <span>New Empty Deck</span>
              </button>
              <div className="psl-copy-deck-option">
                <label className="label" htmlFor="copy-source-deck">
                  Copy existing deck
                </label>
                <div className="select">
                  <select
                    id="copy-source-deck"
                    onChange={(event) => setCopySourceDeckId(event.target.value)}
                    value={copySourceDeckId}
                  >
                    {decks.map((deck) => (
                      <option key={deck.deckId} value={deck.deckId}>
                        {deck.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  className="button psl-vault-action-button"
                  onClick={() => createDeck("copy")}
                  type="button"
                >
                  <Copy aria-hidden="true" size={18} />
                  <span>Copy Existing Deck</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      ) : null}
      {selectedCard ? (
        <VaultCardDetailModal card={selectedCard} onClose={() => setSelectedCard(null)} />
      ) : null}
    </section>
  );
}

function VaultSearchCardTile({
  card,
  onSelect
}: {
  card: VaultCardSummary;
  onSelect: (card: VaultCardSummary) => void;
}) {
  const [shownFaceIndex, setShownFaceIndex] = useState(0);
  const canFlip = vaultCardFaceImageUri(card, 1) !== null;
  const isShowingBackFace = shownFaceIndex > 0;

  function toggleFace() {
    setShownFaceIndex((current) => (current > 0 ? 0 : 1));
  }

  return (
    <article
      aria-label={card.name}
      className={`psl-vault-search-card-tile${canFlip ? " psl-vault-search-card-tile-flippable" : ""}`}
    >
      <div className="psl-vault-search-card-frame">
        <button
          aria-label={`View details for ${card.name}`}
          className="psl-vault-search-card-button"
          onClick={() => onSelect(card)}
          type="button"
        >
          <VaultCardImage card={card} className="psl-vault-search-card-image" faceIndex={shownFaceIndex} />
        </button>
        {canFlip ? (
          <button
            aria-label={`${isShowingBackFace ? "Show front" : "Show back"} of ${card.name}`}
            aria-pressed={isShowingBackFace}
            className="psl-profile-edit-button psl-vault-transform-button"
            onClick={toggleFace}
            type="button"
          >
            <VaultTransformIcon isShowingBackFace={isShowingBackFace} />
          </button>
        ) : null}
      </div>
    </article>
  );
}

function VaultCardImage({
  card,
  className,
  faceIndex = 0
}: {
  card: VaultCardSummary;
  className: string;
  faceIndex?: number;
}) {
  const imageUrl = vaultCardFaceImageUri(card, faceIndex);

  if (!imageUrl) {
    return (
      <span className={`${className} psl-vault-search-card-image-empty`} role="img" aria-label={card.name}>
        No image
      </span>
    );
  }

  return <img alt={card.name} className={className} loading="lazy" src={imageUrl} />;
}

function VaultCardDetailModal({
  card,
  onClose
}: {
  card: VaultCardSummary;
  onClose: () => void;
}) {
  const displayName = cardDisplayName(card.name);
  const [shownFaceIndex, setShownFaceIndex] = useState(0);
  const faceDetails = vaultCardFaceDetails(card, shownFaceIndex);
  const canFlip = vaultCardFaceImageUri(card, 1) !== null;
  const isShowingBackFace = shownFaceIndex > 0;
  const typeTags = cardTypeTags(faceDetails.typeLine);
  const keywordTags = faceDetails.keywords;

  function toggleFace() {
    setShownFaceIndex((current) => (current > 0 ? 0 : 1));
  }

  return (
    <div className="modal is-active psl-vault-card-detail-modal">
      <button
        aria-label="Close card details"
        className="modal-background psl-modal-background-button psl-vault-card-modal-background"
        onClick={onClose}
        type="button"
      />
      <section
        aria-label={`${displayName} details`}
        aria-modal="true"
        className="modal-card psl-card-modal psl-vault-card-modal"
        role="dialog"
      >
        <button
          aria-label="Close card details"
          className="delete psl-card-modal-close psl-vault-card-modal-close"
          onClick={onClose}
          type="button"
        />
        <header className="modal-card-head psl-card-modal-head psl-vault-card-modal-head">
          <div className="psl-card-modal-title-row">
            <h2 className="modal-card-title">{displayName}</h2>
            <p className="subtitle is-6 psl-card-modal-set-line">
              {card.setName} ({card.setCode}) #{card.collectorNumber}
            </p>
          </div>
        </header>
        <div className="modal-card-body psl-card-modal-body psl-vault-card-modal-body">
          <div
            className={`psl-card-modal-image-frame${canFlip ? " psl-card-modal-image-frame-flippable" : ""}`}
          >
            <VaultCardImage card={card} className="psl-card-modal-image" faceIndex={shownFaceIndex} />
            {canFlip ? (
              <button
                aria-label={`${isShowingBackFace ? "Show front" : "Show back"} of ${card.name}`}
                aria-pressed={isShowingBackFace}
                className="psl-profile-edit-button psl-vault-transform-button psl-card-modal-flip-button"
                onClick={toggleFace}
                type="button"
              >
                <VaultTransformIcon isShowingBackFace={isShowingBackFace} />
              </button>
            ) : null}
          </div>
          <div className="content psl-card-modal-details">
            {faceDetails.oracleText ? (
              <div className="psl-card-modal-oracle">
                {oracleParagraphs(faceDetails.oracleText).map((paragraph, index) => (
                  <p className="psl-card-modal-oracle-paragraph" key={`${index}-${paragraph}`}>
                    {formatOracleParagraph(paragraph)}
                  </p>
                ))}
              </div>
            ) : null}
            {faceDetails.power || faceDetails.toughness ? (
              <p className="psl-card-modal-power">
                {faceDetails.power ?? "-"} / {faceDetails.toughness ?? "-"}
              </p>
            ) : null}
            <div className="psl-card-modal-tag-stack">
              <div className="tags psl-card-modal-metadata">
                {faceDetails.manaCost ? <ManaCost manaCost={faceDetails.manaCost} /> : null}
                {card.rarity ? <RarityTag rarity={card.rarity} /> : null}
                {card.finishes.map((finish) => (
                  <span className="tag is-success is-light" key={finish}>
                    {finish}
                  </span>
                ))}
              </div>
              {typeTags.length > 0 ? (
                <div className="tags psl-card-modal-type-tags">
                  {typeTags.map((typeTag) => (
                    <span className="tag psl-card-type-tag" key={typeTag}>
                      {typeTag}
                    </span>
                  ))}
                </div>
              ) : null}
              {keywordTags.length > 0 ? (
                <div className="tags psl-card-modal-keyword-tags">
                  {keywordTags.map((keywordTag) => (
                    <span className="tag psl-card-keyword-tag" key={keywordTag}>
                      {keywordTag}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

function VaultTransformIcon({ isShowingBackFace }: { isShowingBackFace: boolean }) {
  return (
    <i
      aria-hidden="true"
      className={`ms ${isShowingBackFace ? "ms-untap" : "ms-tap"} ms-shadow psl-vault-transform-symbol`}
    />
  );
}

function ManaCost({ manaCost }: { manaCost: string }) {
  const symbols = manaSymbols(manaCost);

  if (symbols.length === 0) {
    return null;
  }

  return (
    <span aria-label={`Mana cost ${symbols.join(" ")}`} className="psl-card-modal-mana-cost">
      {symbols.map((symbol, index) => (
        <ManaSymbol key={`${symbol}-${index}`} symbol={symbol} />
      ))}
    </span>
  );
}

function ManaSymbol({ symbol }: { symbol: string }) {
  return (
    <span
      aria-label={manaSymbolLabel(symbol)}
      className={`psl-mana-symbol psl-mana-symbol-${manaSymbolClassName(symbol)}`}
      title={manaSymbolLabel(symbol)}
    >
      {symbol}
    </span>
  );
}

function RarityTag({ rarity }: { rarity: string }) {
  return <span className={`tag psl-rarity-tag psl-rarity-tag-${rarityClassName(rarity)}`}>{rarity}</span>;
}

function ClearSelectedOption({ disabled, onClear }: { disabled: boolean; onClear: () => void }) {
  return (
    <button
      className="button psl-filter-clear-option"
      disabled={disabled}
      onClick={onClear}
      type="button"
    >
      Clear selected
    </button>
  );
}

function VaultFilterDropdown({
  ariaLabel,
  children,
  className = "",
  isOpen,
  label,
  onClose,
  onToggle,
  summary
}: {
  ariaLabel?: string;
  children: ReactNode;
  className?: string;
  isOpen: boolean;
  label: string;
  onClose: () => void;
  onToggle: () => void;
  summary: string;
}) {
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      clearCloseTimer();
    };
  }, []);

  function clearCloseTimer() {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }

  function scheduleClose() {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      onClose();
      closeTimerRef.current = null;
    }, VAULT_FILTER_DROPDOWN_CLOSE_DELAY_MS);
  }

  return (
    <div
      className={`field psl-filter-dropdown ${className}`.trim()}
      onMouseEnter={clearCloseTimer}
      onMouseLeave={scheduleClose}
      onPointerEnter={clearCloseTimer}
      onPointerLeave={scheduleClose}
    >
      <span className="label">{label}</span>
      <button
        aria-expanded={isOpen}
        aria-label={ariaLabel ?? label}
        className="button psl-filter-dropdown-trigger"
        onClick={() => {
          clearCloseTimer();
          onToggle();
        }}
        type="button"
      >
        <span>{summary}</span>
        <ChevronDown aria-hidden="true" size={14} />
      </button>
      {isOpen ? <div className="psl-filter-dropdown-menu">{children}</div> : null}
    </div>
  );
}

function SetFilterGroup({
  expanded,
  groupName,
  onToggleExpanded,
  onToggleGroup,
  onToggleSet,
  selectedSetCodes,
  sets
}: {
  expanded: boolean;
  groupName: string;
  onToggleExpanded: () => void;
  onToggleGroup: () => void;
  onToggleSet: (setCode: string) => void;
  selectedSetCodes: string[];
  sets: VaultSetSearchItem[];
}) {
  const groupIsSelected = sets.every((set) => selectedSetCodes.includes(set.code));
  const ExpandIcon = expanded ? ChevronDown : ChevronRight;

  return (
    <div className="psl-set-filter-group">
      <div className="psl-set-filter-group-header">
        <label className="psl-filter-option psl-set-filter-group-option">
          <input checked={groupIsSelected} onChange={onToggleGroup} type="checkbox" />
          <span>{groupName}</span>
        </label>
        <button
          aria-expanded={expanded}
          aria-label={`${expanded ? "Collapse" : "Expand"} ${groupName} sets`}
          className="button psl-set-filter-expand"
          onClick={onToggleExpanded}
          type="button"
        >
          <ExpandIcon aria-hidden="true" size={15} />
        </button>
      </div>
      {expanded ? (
        <div className="psl-set-filter-children">
          {sets.map((set) => (
            <SetFilterOption
              key={set.id}
              onToggle={() => onToggleSet(set.code)}
              selected={selectedSetCodes.includes(set.code)}
              set={set}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SetFilterOption({
  onToggle,
  selected,
  set
}: {
  onToggle: () => void;
  selected: boolean;
  set: VaultSetSearchItem;
}) {
  return (
    <label className="psl-filter-option">
      <input checked={selected} onChange={onToggle} type="checkbox" />
      <span>
        {set.name} ({set.code.toUpperCase()})
      </span>
    </label>
  );
}

function SourceResultControls({
  currentPage,
  onOrderChange,
  onPageChange,
  onPageSizeChange,
  order,
  pageSize,
  rangeText,
  totalPages
}: {
  currentPage: number;
  onOrderChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  order: VaultCardOrder;
  pageSize: number;
  rangeText: string;
  totalPages: number;
}) {
  return (
    <div className="psl-vault-source-result-controls">
      <div className="psl-vault-source-control-side psl-vault-source-control-left">
        <label className="psl-vault-inline-select-label">
          <span>Display</span>
          <select
            aria-label="Cards per page"
            className="select psl-vault-inline-select psl-vault-page-size-select"
            onChange={onPageSizeChange}
            style={{ width: vaultNumericSelectWidth(VAULT_PAGE_SIZE_OPTIONS[VAULT_PAGE_SIZE_OPTIONS.length - 1]) }}
            value={pageSize}
          >
            {VAULT_PAGE_SIZE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
          <span>cards</span>
        </label>
        <span className="psl-vault-source-range">{rangeText}</span>
      </div>

      <nav aria-label="Vault source pages" className="psl-vault-source-pagination">
        <button
          aria-label="First source page"
          className="button psl-vault-page-button"
          disabled={currentPage <= 1}
          onClick={() => onPageChange(1)}
          type="button"
        >
          &lt;&lt;
        </button>
        <button
          aria-label="Previous source page"
          className="button psl-vault-page-button"
          disabled={currentPage <= 1}
          onClick={() => onPageChange(currentPage - 1)}
          type="button"
        >
          &lt;
        </button>
        <label className="psl-vault-inline-select-label psl-vault-page-select-label">
          <select
            aria-label="Vault source page"
            className="select psl-vault-inline-select psl-vault-page-select"
            onChange={(event) => onPageChange(Number(event.target.value))}
            style={{ width: vaultNumericSelectWidth(totalPages) }}
            value={currentPage}
          >
            {Array.from({ length: totalPages }, (_, index) => index + 1).map((page) => (
              <option key={page} value={page}>
                {page}
              </option>
            ))}
          </select>
          <span>of {totalPages}</span>
        </label>
        <button
          aria-label="Next source page"
          className="button psl-vault-page-button"
          disabled={currentPage >= totalPages}
          onClick={() => onPageChange(currentPage + 1)}
          type="button"
        >
          &gt;
        </button>
        <button
          aria-label="Last source page"
          className="button psl-vault-page-button"
          disabled={currentPage >= totalPages}
          onClick={() => onPageChange(totalPages)}
          type="button"
        >
          &gt;&gt;
        </button>
      </nav>

      <div className="psl-vault-source-control-side psl-vault-source-control-right">
        <label className="psl-vault-inline-select-label psl-vault-order-control">
          <span>Order by</span>
          <select
            aria-label="Order source cards"
            className="select psl-vault-inline-select psl-vault-order-select"
            onChange={onOrderChange}
            value={order}
          >
            {VAULT_CARD_ORDER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

function VaultMiniCard({
  card,
  condition,
  finish,
  onAddToDeck,
  onConditionChange,
  onFinishChange,
  onQuantityChange,
  quantity,
  variant
}: {
  card: VaultCardSummary;
  condition: string;
  finish: string;
  onAddToDeck: () => void;
  onConditionChange: (condition: string) => void;
  onFinishChange: (finish: string) => void;
  onQuantityChange: (quantity: string) => void;
  quantity: string;
  variant: "search" | "vault";
}) {
  const quantityLabel = variant === "vault" ? "Owned quantity" : "Quantity to add";

  return (
    <article className="psl-mini-card">
      <VaultMiniCardArt card={card} />
      <div className="psl-mini-card-body">
        <div className="psl-mini-card-heading">
          <div>
            <h3>{card.name}</h3>
            <p>
              {card.setCode} #{card.collectorNumber} - {card.rarity}
            </p>
          </div>
          <span className="psl-mini-card-mana">{card.manaCost}</span>
        </div>
        <p className="psl-mini-card-type">{card.typeLine}</p>
        <div className="psl-mini-card-controls">
          <label>
            <span>Finish</span>
            <select
              aria-label={`${card.name} finish`}
              onChange={(event) => onFinishChange(event.target.value)}
              value={finish}
            >
              {card.finishes.map((cardFinish) => (
                <option key={cardFinish} value={cardFinish}>
                  {cardFinish}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Condition</span>
            <select
              aria-label={`${card.name} condition`}
              onChange={(event) => onConditionChange(event.target.value)}
              value={condition}
            >
              {PHYSICAL_CONDITIONS.map((cardCondition) => (
                <option key={cardCondition} value={cardCondition}>
                  {cardCondition}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{quantityLabel}</span>
            <input
              aria-label={`${card.name} ${quantityLabel.toLowerCase()}`}
              min="1"
              onChange={(event) => onQuantityChange(event.target.value)}
              type="number"
              value={quantity}
            />
          </label>
        </div>
        <div className="psl-mini-card-actions">
          <button className="button psl-vault-action-button" onClick={onAddToDeck} type="button">
            <Plus aria-hidden="true" size={16} />
            <span>Add to Deck</span>
          </button>
        </div>
      </div>
    </article>
  );
}

function VaultMiniCardArt({ card }: { card: VaultCardSummary }) {
  const imageUrl = vaultCardImageUri(card.imageUris);

  if (imageUrl) {
    return (
      <div className="psl-mini-card-art psl-mini-card-art-image">
        <VaultCardImage card={card} className="psl-mini-card-image" />
      </div>
    );
  }

  return (
    <div
      aria-label={`${card.name} card thumbnail`}
      className={`psl-mini-card-art psl-mini-card-art-${primaryColor(card.colors)}`}
      role="img"
    >
      <i
        aria-hidden="true"
        className={`ms ${manaIconForCard(card)} ms-cost ms-shadow psl-mini-card-symbol`}
      />
      <span>{card.setCode}</span>
    </div>
  );
}

function DeckCardRow({
  deckCard,
  ownershipStatus
}: {
  deckCard: DeckCard;
  ownershipStatus: { label: string; status: OwnershipStatus };
}) {
  return (
    <li className={`psl-deck-card-row psl-deck-card-row-${ownershipStatus.status}`}>
      <span className="psl-deck-card-count">{deckCard.quantity}</span>
      <span className="psl-deck-card-name">{deckCard.card.name}</span>
      <span className="psl-deck-card-meta">
        {deckCard.card.setCode} #{deckCard.card.collectorNumber}
      </span>
      <span className="psl-deck-card-owned">{ownershipStatus.label}</span>
    </li>
  );
}

interface VaultCardFaceDetails {
  colors: string[];
  keywords: string[];
  manaCost: string | null;
  oracleText: string | null;
  power: string | null;
  toughness: string | null;
  typeLine: string | null;
}

interface OracleTextSegment {
  italic: boolean;
  text: string;
}

const ORACLE_ABILITY_WORD_DELIMITER = " \u2014 ";

function cardDisplayName(name: string): string {
  return name.replace(/\s+\/\/\s+/g, "/");
}

function vaultCardFaceImageUri(card: VaultCardSummary, faceIndex: number): string | null {
  const faceImages = vaultCardFaceImageUris(card);
  const imageUris = faceImages[faceIndex] ?? (faceIndex === 0 ? card.imageUris : null);
  if (!imageUris) {
    return null;
  }

  return vaultCardImageUri(imageUris);
}

function vaultCardFaceImageUris(card: VaultCardSummary): Record<string, unknown>[] {
  const faces = card.imageUris.faces;
  if (!Array.isArray(faces)) {
    return [];
  }

  return faces.filter(isRecord);
}

function vaultCardFaceDetails(card: VaultCardSummary, faceIndex: number): VaultCardFaceDetails {
  const face = vaultCardFaceImageUris(card)[faceIndex];
  const fallbackToCard = faceIndex === 0;

  return {
    colors: faceStringArray(face, "colors") ?? (fallbackToCard ? card.colors : []),
    keywords: faceStringArray(face, "keywords") ?? (fallbackToCard ? card.keywords : []),
    manaCost: faceString(face, "mana_cost") ?? (fallbackToCard ? card.manaCost : null),
    oracleText: faceString(face, "oracle_text") ?? (fallbackToCard ? card.oracleText : null),
    power: faceString(face, "power") ?? (fallbackToCard ? card.power : null),
    toughness: faceString(face, "toughness") ?? (fallbackToCard ? card.toughness : null),
    typeLine: faceString(face, "type_line") ?? (fallbackToCard ? card.typeLine : null)
  };
}

function oracleParagraphs(text: string): string[] {
  return text
    .split(/\n+/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

function cardTypeTags(typeLine: string | null): string[] {
  if (!typeLine) {
    return [];
  }

  return typeLine
    .replace(/\s+[-\u2013\u2014]\s+/g, " ")
    .split(/\s+/)
    .map((typeTag) => typeTag.trim())
    .filter(Boolean);
}

function manaSymbols(manaCost: string): string[] {
  const matches = [...manaCost.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]?.trim()).filter(Boolean);

  if (matches.length > 0) {
    return matches;
  }

  return manaCost.trim() ? [manaCost.trim()] : [];
}

function manaSymbolClassName(symbol: string): string {
  return symbol.replace(/[^a-zA-Z0-9]/g, "-").toUpperCase();
}

function manaSymbolLabel(symbol: string): string {
  const symbolLabels: Record<string, string> = {
    B: "black mana",
    C: "colorless mana",
    G: "green mana",
    R: "red mana",
    U: "blue mana",
    W: "white mana",
    X: "X mana"
  };

  return symbolLabels[symbol.toUpperCase()] ?? `${symbol} mana`;
}

function rarityClassName(rarity: string): string {
  return rarity.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function formatOracleParagraph(paragraph: string): ReactNode[] {
  return oracleTextSegments(paragraph).map((segment, index) => {
    const content = formatTextWithManaSymbols(segment.text, index);

    if (!segment.italic) {
      return content;
    }

    return (
      <em className="psl-card-modal-oracle-emphasis" key={`${index}-${segment.text}`}>
        {content}
      </em>
    );
  });
}

function formatTextWithManaSymbols(text: string, segmentIndex: number): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;

  for (const match of text.matchAll(/\{([^}]+)\}/g)) {
    const matchStart = match.index ?? 0;
    const symbol = match[1]?.trim();

    if (matchStart > cursor) {
      nodes.push(text.slice(cursor, matchStart));
    }

    if (symbol) {
      nodes.push(<ManaSymbol key={`${segmentIndex}-${matchStart}-${symbol}`} symbol={symbol} />);
    }

    cursor = matchStart + match[0].length;
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }

  return nodes.length > 0 ? nodes : [text];
}

function oracleTextSegments(paragraph: string): OracleTextSegment[] {
  const segments: OracleTextSegment[] = [];
  const abilityWordEnd = paragraph.indexOf(ORACLE_ABILITY_WORD_DELIMITER);
  let remainingText = paragraph;

  if (abilityWordEnd > 0) {
    const abilityWord = paragraph.slice(0, abilityWordEnd);
    if (isLikelyAbilityWord(abilityWord)) {
      segments.push({ italic: true, text: abilityWord });
      segments.push({ italic: false, text: ORACLE_ABILITY_WORD_DELIMITER });
      remainingText = paragraph.slice(abilityWordEnd + ORACLE_ABILITY_WORD_DELIMITER.length);
    }
  }

  appendReminderTextSegments(segments, remainingText);
  return segments.filter((segment) => segment.text.length > 0);
}

function appendReminderTextSegments(segments: OracleTextSegment[], text: string) {
  const reminderTextPattern = /\([^()]+\)/g;
  let cursor = 0;

  for (const match of text.matchAll(reminderTextPattern)) {
    const matchStart = match.index ?? 0;
    if (matchStart > cursor) {
      segments.push({ italic: false, text: text.slice(cursor, matchStart) });
    }
    segments.push({ italic: true, text: match[0] });
    cursor = matchStart + match[0].length;
  }

  if (cursor < text.length) {
    segments.push({ italic: false, text: text.slice(cursor) });
  }
}

function isLikelyAbilityWord(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= 40 && !/^choose\b/i.test(trimmed) && !/[.:;!?()[\]{}]/.test(trimmed);
}

function faceString(face: Record<string, unknown> | undefined, key: string): string | null {
  const value = face?.[key];
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function faceStringArray(face: Record<string, unknown> | undefined, key: string): string[] | null {
  const value = face?.[key];
  if (!Array.isArray(value)) {
    return null;
  }

  return value.filter((item): item is string => typeof item === "string");
}

function positiveQuantity(value: string | undefined): number {
  const quantity = Number.parseInt(value ?? "1", 10);
  return Number.isFinite(quantity) && quantity > 0 ? quantity : 1;
}

async function loadAllVaultSets(): Promise<VaultSetSearchItem[]> {
  const allSets: VaultSetSearchItem[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const page = await searchSets({ limit: VAULT_SET_FILTER_PAGE_SIZE, offset });
    allSets.push(...page.items.map(vaultSetFromSearchItem));
    hasMore = page.pagination.hasMore;
    offset += page.pagination.limit;
  }

  return allSets;
}

function vaultSetFromSearchItem(set: SetSearchItem): VaultSetSearchItem {
  return {
    code: set.code.toUpperCase(),
    id: set.id,
    name: set.name
  };
}

function vaultCardFromSearchItem(card: CardSearchItem): VaultCardSummary {
  return {
    cardId: card.id,
    collectorNumber: card.collectorNumber,
    colors: card.colors,
    finishes: card.finishes.length > 0 ? card.finishes.map(formatDisplayLabel) : ["Nonfoil"],
    imageUris: card.imageUris,
    keywords: card.keywords,
    layout: card.layout,
    manaCost: card.manaCost ?? "",
    manaValue: card.cmc ?? "",
    name: card.name,
    oracleText: card.oracleText,
    power: card.power,
    rarity: card.rarity ? formatDisplayLabel(card.rarity) : "Unknown",
    setCode: card.set.code.toUpperCase(),
    setName: card.set.name,
    toughness: card.toughness,
    typeLine: card.typeLine ?? ""
  };
}

function formatDisplayLabel(value: string): string {
  return value
    .split(/[\s_-]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

function facetDeckCards(
  deckCards: DeckCard[],
  facet: VaultFilterFacet,
  filters: VaultCardFilters
): VaultCardSummary[] {
  return deckCards
    .map((deckCard) => deckCard.card)
    .filter((card) =>
      cardMatchesVaultFilters(card, {
        manaColors: facet === "mana" ? [] : filters.manaColors,
        manaValues: facet === "totalMana" ? [] : filters.manaValues,
        query: filters.query,
        rarities: facet === "rarity" ? [] : filters.rarities,
        setCodes: facet === "set" ? [] : filters.setCodes
      })
    );
}

function setsForCards(cards: VaultCardSummary[]): VaultSetSearchItem[] {
  const sets = new Map<string, VaultSetSearchItem>();
  for (const card of cards) {
    if (!sets.has(card.setCode)) {
      sets.set(card.setCode, {
        code: card.setCode,
        id: `deck-set-${card.setCode.toLowerCase()}`,
        name: card.setName
      });
    }
  }

  return [...sets.values()].sort((firstSet, secondSet) =>
    firstSet.name.localeCompare(secondSet.name, undefined, { sensitivity: "base" })
  );
}

function cardMatchesVaultFilters(card: VaultCardSummary, filters: VaultCardFilters): boolean {
  const normalizedQuery = filters.query.trim().toLowerCase();
  const normalizedSetCodes = filters.setCodes.map((setCode) => setCode.toLowerCase());
  const normalizedRarities = filters.rarities.map((rarity) => rarity.toLowerCase());

  const queryMatches =
    !normalizedQuery ||
    [card.name, card.setCode, card.setName, card.typeLine, card.rarity].some((value) =>
      value.toLowerCase().includes(normalizedQuery)
    );
  const setMatches =
    normalizedSetCodes.length === 0 || normalizedSetCodes.includes(card.setCode.toLowerCase());
  const manaMatches =
    filters.manaColors.length === 0 || filters.manaColors.some((manaColor) => card.colors.includes(manaColor));
  const rarityMatches =
    normalizedRarities.length === 0 || normalizedRarities.includes(card.rarity.toLowerCase());
  const totalManaMatches =
    filters.manaValues.length === 0 ||
    filters.manaValues.some((manaValue) => cardMatchesManaValue(card, manaValue));

  return queryMatches && setMatches && manaMatches && rarityMatches && totalManaMatches;
}

function cardMatchesManaValue(card: VaultCardSummary, manaValue: string): boolean {
  const numericManaValue = Number.parseInt(card.manaValue, 10);
  if (manaValue === "10+") {
    return Number.isFinite(numericManaValue) && numericManaValue >= 10;
  }
  return card.manaValue === manaValue;
}

function orderVaultCards<TCard extends VaultCardSummary>(cards: TCard[], order: VaultCardOrder): TCard[] {
  return [...cards].sort((firstCard, secondCard) => {
    switch (order) {
      case "name_desc":
        return compareCardNames(secondCard, firstCard);
      case "collector_number_asc":
        return compareCollectorNumbers(firstCard, secondCard);
      case "collector_number_desc":
        return compareCollectorNumbers(secondCard, firstCard);
      case "mana_asc":
        return compareManaValues(firstCard, secondCard);
      case "mana_desc":
        return compareManaValues(secondCard, firstCard);
      case "rarity_asc":
        return compareRarities(firstCard, secondCard);
      case "rarity_desc":
        return compareRarities(secondCard, firstCard);
      case "name_asc":
      default:
        return compareCardNames(firstCard, secondCard);
    }
  });
}

function compareCardNames(firstCard: VaultCardSummary, secondCard: VaultCardSummary): number {
  return firstCard.name.localeCompare(secondCard.name, undefined, { sensitivity: "base" });
}

function compareCollectorNumbers(firstCard: VaultCardSummary, secondCard: VaultCardSummary): number {
  return firstCard.collectorNumber.localeCompare(secondCard.collectorNumber, undefined, {
    numeric: true,
    sensitivity: "base"
  });
}

function compareManaValues(firstCard: VaultCardSummary, secondCard: VaultCardSummary): number {
  return numericManaValue(firstCard) - numericManaValue(secondCard) || compareCardNames(firstCard, secondCard);
}

function compareRarities(firstCard: VaultCardSummary, secondCard: VaultCardSummary): number {
  return rarityRank(firstCard) - rarityRank(secondCard) || compareCardNames(firstCard, secondCard);
}

function numericManaValue(card: VaultCardSummary): number {
  const value = Number.parseInt(card.manaValue, 10);
  return Number.isFinite(value) ? value : 0;
}

function rarityRank(card: VaultCardSummary): number {
  return VAULT_RARITY_ORDER.get(card.rarity.toLowerCase()) ?? 0;
}

function vaultPagination(
  totalCount: number,
  pageSize: number,
  requestedPage: number
): {
  currentPage: number;
  endIndex: number;
  rangeText: string;
  startIndex: number;
  totalPages: number;
} {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const currentPage = Math.min(totalPages, Math.max(1, requestedPage));
  const startIndex = totalCount === 0 ? 0 : (currentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalCount);
  const range = totalCount === 0 ? "0" : startIndex + 1 === endIndex ? String(endIndex) : `${startIndex + 1}-${endIndex}`;

  return {
    currentPage,
    endIndex,
    rangeText: `${range} out of ${totalCount} card${totalCount === 1 ? "" : "s"}`,
    startIndex,
    totalPages
  };
}

function searchResultTotalCount(results: VaultSearchResults | null): number {
  if (!results) {
    return 0;
  }

  return results.pagination.totalCount ?? results.pagination.offset + results.items.length;
}

function vaultSearchPagination(
  results: VaultSearchResults | null,
  pageSize: number,
  requestedPage: number
): {
  currentPage: number;
  endIndex: number;
  rangeText: string;
  startIndex: number;
  totalPages: number;
} {
  if (!results) {
    return vaultPagination(0, pageSize, requestedPage);
  }

  const totalCount = searchResultTotalCount(results);
  const limit = results.pagination.limit || pageSize;
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  const currentPage = Math.min(
    totalPages,
    Math.max(1, Math.floor(results.pagination.offset / limit) + 1)
  );
  const startIndex = totalCount === 0 ? 0 : results.pagination.offset;
  const endIndex = Math.min(results.pagination.offset + results.items.length, totalCount);
  const range =
    totalCount === 0
      ? "0"
      : startIndex + 1 === endIndex
        ? String(endIndex)
        : `${startIndex + 1}-${endIndex}`;

  return {
    currentPage,
    endIndex,
    rangeText: `${range} out of ${totalCount} card${totalCount === 1 ? "" : "s"}`,
    startIndex,
    totalPages
  };
}

function paginateVaultCards<TCard extends VaultCardSummary>(
  cards: TCard[],
  pagination: { endIndex: number; startIndex: number }
): TCard[] {
  return cards.slice(pagination.startIndex, pagination.endIndex);
}

function vaultNumericSelectWidth(maxValue: number) {
  const digitCount = String(maxValue).length;
  return `${Math.max(4.2, digitCount * 0.65 + 2.25).toFixed(2)}rem`;
}

function toggleSelected(values: string[], value: string): string[] {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}

function filterSetsForQuery(sets: VaultSetSearchItem[], query: string): VaultSetSearchItem[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return sets;
  }

  const setNames = new Set(sets.map((set) => set.name));
  return sets.filter((set) =>
    [set.name, set.code, setGroupName(set.name, setNames)].some((value) =>
      value.toLowerCase().includes(normalizedQuery)
    )
  );
}

function groupSetFilterItems(sets: VaultSetSearchItem[]): VaultSetFilterItem[] {
  const setNames = new Set(sets.map((set) => set.name));
  const setsByGroup = new Map<string, VaultSetSearchItem[]>();
  for (const set of sets) {
    const groupName = setGroupName(set.name, setNames);
    setsByGroup.set(groupName, [...(setsByGroup.get(groupName) ?? []), set]);
  }

  const emittedGroups = new Set<string>();
  const items: VaultSetFilterItem[] = [];
  for (const set of sets) {
    const groupName = setGroupName(set.name, setNames);
    const groupedSets = setsByGroup.get(groupName) ?? [set];
    if (groupedSets.length > 1) {
      if (!emittedGroups.has(groupName)) {
        items.push({ groupName, kind: "group", sets: groupedSets });
        emittedGroups.add(groupName);
      }
      continue;
    }

    items.push({ kind: "set", set });
  }

  return items;
}

function setGroupName(name: string, setNames: Set<string>): string {
  const separatorIndex = name.indexOf(":");
  if (separatorIndex <= 0) {
    for (const suffix of VAULT_SET_GROUP_SUFFIXES) {
      if (name.endsWith(suffix)) {
        const baseName = name.slice(0, -suffix.length).trim();
        if (setNames.has(baseName)) {
          return baseName;
        }
      }
    }

    return name;
  }

  return name.slice(0, separatorIndex).trim();
}

function filterSummary(
  emptyLabel: string,
  count: number,
  total?: number,
  allLabel = "All selected"
): string {
  if (count === 0) {
    return emptyLabel;
  }
  if (total !== undefined && count === total) {
    return allLabel;
  }
  return `${count}`;
}

function deckOwnershipStatus(
  deckCard: DeckCard,
  ownedCards: OwnedVaultCard[]
): { label: string; status: OwnershipStatus } {
  const ownedQuantity = ownedCards
    .filter((ownedCard) => ownedCard.cardId === deckCard.card.cardId)
    .reduce((total, ownedCard) => total + ownedCard.quantity, 0);

  if (ownedQuantity === 0) {
    return { label: "Not owned", status: "missing" };
  }

  if (ownedQuantity < deckCard.quantity) {
    return { label: `${ownedQuantity} owned / ${deckCard.quantity} needed`, status: "short" };
  }

  return { label: `${ownedQuantity} owned`, status: "ok" };
}

function primaryColor(colors: string[]): string {
  return colors[0]?.toLowerCase() ?? "colorless";
}

function manaIconForCard(card: VaultCardSummary): string {
  const firstColor = card.colors[0]?.toLowerCase();
  if (firstColor === "w") {
    return "ms-w";
  }
  if (firstColor === "u") {
    return "ms-u";
  }
  if (firstColor === "b") {
    return "ms-b";
  }
  if (firstColor === "r") {
    return "ms-r";
  }
  if (firstColor === "g") {
    return "ms-g";
  }
  return "ms-c";
}

function vaultCardImageUri(imageUris: Record<string, unknown>): string | null {
  return (
    imageUri(imageUris, "normal") ??
    imageUri(imageUris, "large") ??
    imageUri(imageUris, "small") ??
    imageUri(imageUris, "png")
  );
}

function imageUri(imageUris: Record<string, unknown>, key: string): string | null {
  const value = imageUris[key];
  return typeof value === "string" ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
