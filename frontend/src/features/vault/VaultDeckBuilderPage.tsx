import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Home,
  Minus,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
  WalletCards,
  X
} from "lucide-react";
import type { CSSProperties, ChangeEvent, DragEvent, FormEvent, MouseEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import {
  type CardSearchItem,
  type SearchPagination,
  type SetSearchItem,
  searchCards,
  searchSets
} from "../../api/cards";
import { ApiClientError } from "../../api/client";
import { ToastNotification } from "../../components/ToastNotification";
import {
  copyProfileDeck,
  copySeasonDeck,
  createProfileDeck,
  createSeasonDeck,
  deleteProfileDeck,
  deleteSeasonDeck,
  exportSeasonDeckToProfile,
  loadProfileDeck,
  loadProfileDecks,
  loadSeasonDeck,
  loadSeasonDecks,
  saveProfileDeckCards,
  saveSeasonDeckCards,
  type DeckCardSummary,
  type ProfileDeckDetail,
  type ProfileDeckSummary,
  type SeasonDeckDetail,
  type SeasonDeckSummary
} from "../../api/decks";
import {
  loadProfileVault,
  saveProfileVault,
  type ProfileVaultEntry
} from "../../api/profile";
import { useAuthSession } from "../../app/AuthSessionContext";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { MagicSymbol } from "../../components/MagicSymbol";
import { loadCardPool, type CardPoolEntry } from "../../api/vault";
import {
  appendCardsToDraft,
  buildProfileDeckDraftSummary,
  buildSeasonDeckDraftSummary,
  profileDeckDraftFromDetail,
  removeGroupFromDraftCards,
  saveDeckCardsFromDraft,
  seasonDeckDraftFromDetail,
  type DeckDraftCard
} from "../decks/deckDrafts";
import {
  useVaultCardFilters,
  type VaultCardFilterName,
  type VaultCardFilterSnapshot,
  type VaultCardFilterState
} from "./useVaultCardFilters";
import { VaultCardResultSurface } from "./VaultCardResultSurface";

type VaultModule = "Search" | "Vault" | "Deck";
type VaultPane = "left" | "right";
type DeckPaneView = "home" | "workspace";
type DeckWorkspaceMode = "profile" | "season";
type VaultFilterName = VaultCardFilterName;
type VaultFilterFacet = Exclude<VaultFilterName, null>;
type VaultDeckSize = 40 | 60 | 100;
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
  ownershipId: string;
  personalQuantity: number;
  seasonFloorQuantity: number;
  quantity: number;
}

interface DeckCard {
  card: VaultCardSummary;
  selectedCardId: string | null;
}

interface DeckCardStack {
  card: VaultCardSummary;
  excessQuantity: number;
  hasCopyLimitWarning: boolean;
  hasOwnershipWarning: boolean;
  quantity: number;
  stackKey: string;
  uncoveredQuantity: number;
}

interface VaultDeck {
  cards: DeckCard[];
  deckId: string;
  deckSize: number;
  isLoaded: boolean;
  maxCopiesPerCard: number | null;
  name: string;
  ownerUserId: string | null;
  savedCards: DeckCard[];
  updatedAt: string;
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

type VaultCardFilters = VaultCardFilterSnapshot;

interface VaultSearchResults {
  items: VaultCardSummary[];
  pagination: SearchPagination;
}

interface VaultDeckBuilderPageProps {
  seasonId?: string;
  workspaceMode?: DeckWorkspaceMode;
}

const VAULT_MANA_FILTERS = [
  { icon: "ms-w", symbol: "W" },
  { icon: "ms-u", symbol: "U" },
  { icon: "ms-b", symbol: "B" },
  { icon: "ms-r", symbol: "R" },
  { icon: "ms-g", symbol: "G" },
  { icon: "ms-c", symbol: "C" }
] as const;
const VAULT_RARITY_OPTIONS = [
  { label: "Common", value: "common" },
  { label: "Uncommon", value: "uncommon" },
  { label: "Rare", value: "rare" },
  { label: "Mythic", value: "mythic" }
] as const;
const VAULT_MANA_VALUE_OPTIONS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10+"] as const;
const VAULT_PAGE_SIZE_OPTIONS = [25, 50, 100, 200] as const;
const VAULT_DECK_SIZE_OPTIONS: VaultDeckSize[] = [40, 60, 100];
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
const PROFILE_WORKSPACE_MODULES: VaultModule[] = ["Search", "Vault", "Deck"];
const SEASON_WORKSPACE_MODULES: VaultModule[] = ["Vault", "Deck"];

function otherVaultPane(pane: VaultPane): VaultPane {
  return pane === "left" ? "right" : "left";
}

function vaultModuleLabel(module: VaultModule): string {
  switch (module) {
    case "Search":
      return "Card Search";
    case "Vault":
      return "Vault";
    case "Deck":
      return "Decks";
  }
}

function vaultPaneHomeLabel(pane: VaultPane): string {
  return pane === "left" ? "Left home" : "Right home";
}

export function VaultDeckBuilderPage({
  seasonId,
  workspaceMode = "profile"
}: VaultDeckBuilderPageProps) {
  const session = useAuthSession();
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const isSeasonWorkspace = workspaceMode === "season";
  const workspaceModules = isSeasonWorkspace ? SEASON_WORKSPACE_MODULES : PROFILE_WORKSPACE_MODULES;
  const [leftPaneModule, setLeftPaneModule] = useState<VaultModule | null>(null);
  const [rightPaneModule, setRightPaneModule] = useState<VaultModule | null>(null);
  const [mobilePane, setMobilePane] = useState<VaultPane>("left");
  const searchFilters = useVaultCardFilters({
    initialOrder: "collector_number_asc" as VaultCardOrder,
    initialPageSize: VAULT_PAGE_SIZE_OPTIONS[0]
  });
  const vaultFilters = useVaultCardFilters({
    initialOrder: "collector_number_asc" as VaultCardOrder,
    initialPageSize: VAULT_PAGE_SIZE_OPTIONS[0]
  });
  const deckFilters = useVaultCardFilters({
    initialOrder: "collector_number_asc" as VaultCardOrder,
    initialPageSize: VAULT_PAGE_SIZE_OPTIONS[0]
  });
  const {
    expandedSetGroups: searchExpandedSetGroups,
    manaColors: searchSelectedManaColors,
    manaValues: searchSelectedManaValues,
    openFilter: searchOpenFilter,
    order: searchOrder,
    page: searchPage,
    pageSize: searchPageSize,
    query: searchQuery,
    rarities: searchSelectedRarities,
    selectedSetCodes: searchSelectedSetCodes,
    setOrder: setSearchOrder,
    setPage: setSearchPage,
    setPageSize: setSearchPageSize,
    setFilterQuery: searchSetFilterQuery
  } = searchFilters;
  const {
    expandedSetGroups: vaultExpandedSetGroups,
    manaColors: vaultSelectedManaColors,
    manaValues: vaultSelectedManaValues,
    openFilter: vaultOpenFilter,
    order: vaultOrder,
    page: vaultPage,
    pageSize: vaultPageSize,
    query: vaultSearchQuery,
    rarities: vaultSelectedRarities,
    selectedSetCodes: vaultSelectedSetCodes,
    setOrder: setVaultOrder,
    setPage: setVaultPage,
    setPageSize: setVaultPageSize,
    setFilterQuery: vaultSetFilterQuery
  } = vaultFilters;
  const {
    expandedSetGroups: deckExpandedSetGroups,
    manaColors: deckSelectedManaColors,
    manaValues: deckSelectedManaValues,
    openFilter: openDeckFilter,
    order: deckOrder,
    page: deckPage,
    pageSize: deckPageSize,
    query: deckSearchQuery,
    rarities: deckSelectedRarities,
    selectedSetCodes: deckSelectedSetCodes,
    setExpandedSetGroups: setDeckExpandedSetGroups,
    setManaColors: setDeckSelectedManaColors,
    setManaValues: setDeckSelectedManaValues,
    setOpenFilter: setOpenDeckFilter,
    setOrder: setDeckOrder,
    setPage: setDeckPage,
    setPageSize: setDeckPageSize,
    setQuery: setDeckSearchQuery,
    setRarities: setDeckSelectedRarities,
    setSelectedSetCodes: setDeckSelectedSetCodes,
    setSetFilterQuery: setDeckSetFilterQuery,
    setFilterQuery: deckSetFilterQuery
  } = deckFilters;
  const [submittedSearchFilters, setSubmittedSearchFilters] = useState<VaultCardFilters | null>(null);
  const [submittedVaultFilters, setSubmittedVaultFilters] = useState<VaultCardFilters | null>(null);
  const [availableSets, setAvailableSets] = useState<VaultSetSearchItem[]>([]);
  const [searchResults, setSearchResults] = useState<VaultSearchResults | null>(null);
  const [isSearchingSourceCards, setIsSearchingSourceCards] = useState(false);
  const [sourceSearchError, setSourceSearchError] = useState<string | null>(null);
  const [setListError, setSetListError] = useState<string | null>(null);
  const [savedOwnedCards, setSavedOwnedCards] = useState<OwnedVaultCard[]>([]);
  const [ownedCards, setOwnedCards] = useState<OwnedVaultCard[]>([]);
  const [isLoadingProfileVault, setIsLoadingProfileVault] = useState(false);
  const [isWorkspaceVaultLoaded, setIsWorkspaceVaultLoaded] = useState(false);
  const [isSavingProfileVault, setIsSavingProfileVault] = useState(false);
  const [profileVaultError, setProfileVaultError] = useState<string | null>(null);
  const [decks, setDecks] = useState<VaultDeck[]>([]);
  const [areDecksLoaded, setAreDecksLoaded] = useState(false);
  const [isLoadingDecks, setIsLoadingDecks] = useState(false);
  const [isLoadingActiveDeck, setIsLoadingActiveDeck] = useState(false);
  const [isSavingDeck, setIsSavingDeck] = useState(false);
  const [isCopyingDeck, setIsCopyingDeck] = useState(false);
  const [isDeletingDeck, setIsDeletingDeck] = useState(false);
  const [isExportingDeck, setIsExportingDeck] = useState(false);
  const [deckError, setDeckError] = useState<string | null>(null);
  const [deckSuccess, setDeckSuccess] = useState<string | null>(null);
  const [activeDeckId, setActiveDeckId] = useState<string | null>(null);
  const [deckPaneView, setDeckPaneView] = useState<DeckPaneView>("home");
  const [isCreateDeckDialogOpen, setIsCreateDeckDialogOpen] = useState(false);
  const [deckPendingDelete, setDeckPendingDelete] = useState<VaultDeck | null>(null);
  const [isDeleteDeckDialogOpen, setIsDeleteDeckDialogOpen] = useState(false);
  const [isDeleteSelectedDeckCardsDialogOpen, setIsDeleteSelectedDeckCardsDialogOpen] = useState(false);
  const [deckNameDraft, setDeckNameDraft] = useState("");
  const [deckSizeDraft, setDeckSizeDraft] = useState<VaultDeckSize>(40);
  const [selectedCard, setSelectedCard] = useState<VaultCardSummary | null>(null);
  const [searchSelectedCardIds, setSearchSelectedCardIds] = useState<string[]>([]);
  const [searchSelectedCardQuantities, setSearchSelectedCardQuantities] = useState<Record<string, number>>({});
  const [vaultSelectedCardIds, setVaultSelectedCardIds] = useState<string[]>([]);
  const [vaultSelectedCardQuantities, setVaultSelectedCardQuantities] = useState<Record<string, number>>({});
  const [deckSelectedCardIds, setDeckSelectedCardIds] = useState<string[]>([]);
  const [sourceDragSelectionIds, setSourceDragSelectionIds] = useState<string[]>([]);
  const [deckDragSelectionIds, setDeckDragSelectionIds] = useState<string[]>([]);
  const [sourceDragModule, setSourceDragModule] = useState<Extract<VaultModule, "Search" | "Vault"> | null>(null);
  const [activeDeckDropTargetId, setActiveDeckDropTargetId] = useState<string | null>(null);
  const [activeVaultDropTargetPane, setActiveVaultDropTargetPane] = useState<VaultPane | null>(null);
  const sourceDragSelectionIdsRef = useRef<string[]>([]);
  const sourceDragModuleRef = useRef<Extract<VaultModule, "Search" | "Vault"> | null>(null);
  const sourceDropHandledRef = useRef(false);
  const sourceDragFinishedRef = useRef(false);
  const sourcePointerDragStartRef = useRef<{
    ids: string[];
    module: Extract<VaultModule, "Search" | "Vault">;
    x: number;
    y: number;
  } | null>(null);
  const deckDragSelectionIdsRef = useRef<string[]>([]);
  const deckDragFinishedRef = useRef(false);
  const deckPointerDragStartRef = useRef<{
    ids: string[];
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (sourceDragSelectionIds.length === 0 && deckDragSelectionIds.length === 0) {
      return;
    }

    const finishPointerDrag = (event: globalThis.MouseEvent) => {
      finishUnhandledPointerDragAt(event.clientX, event.clientY);
    };
    document.addEventListener("mouseup", finishPointerDrag);
    return () => document.removeEventListener("mouseup", finishPointerDrag);
  }, [deckDragSelectionIds, sourceDragSelectionIds]);

  const activeDeck = activeDeckId ? decks.find((deck) => deck.deckId === activeDeckId) ?? null : null;
  const activeDeckCards = activeDeck?.cards ?? [];
  const activeDeckIdOrFallback = activeDeck?.deckId ?? "";
  const savedOwnedQuantityByCardId = buildOwnedQuantityByCardIdMap(
    isSeasonWorkspace ? ownedCards : savedOwnedCards
  );
  const activeDeckSummary = activeDeck
    ? isSeasonWorkspace
      ? buildSeasonDeckDraftSummary(
          activeDeckCards.map(deckDraftCardFromDeckCard),
          activeDeck.deckSize,
          savedOwnedQuantityByCardId,
          activeDeck.maxCopiesPerCard
        )
      : buildProfileDeckDraftSummary(
          activeDeckCards.map(deckDraftCardFromDeckCard),
          activeDeck.deckSize,
          savedOwnedQuantityByCardId
        )
    : null;
  const activeDeckStacks = activeDeckSummary ? activeDeckSummary.groups.map(deckCardStackFromGroup) : [];
  const searchSetFilterItems = groupSetFilterItems(filterSetsForQuery(availableSets, searchSetFilterQuery));
  const vaultSetFilterItems = groupSetFilterItems(filterSetsForQuery(setsForCards(ownedCards), vaultSetFilterQuery));
  const currentSearchFilters = searchFilters.snapshot;
  const currentVaultFilters = vaultFilters.snapshot;
  const currentDeckFilters = deckFilters.snapshot;
  const filteredOwnedCards = submittedVaultFilters
    ? ownedCards.filter((ownedCard) => cardMatchesVaultFilters(ownedCard, submittedVaultFilters))
    : [];
  const filteredDeckCardStacks = activeDeckStacks.filter((deckCardStack) =>
    cardMatchesVaultFilters(deckCardStack.card, currentDeckFilters)
  );
  const filteredOwnedCardTotal = filteredOwnedCards.reduce(
    (totalQuantity, ownedCard) => totalQuantity + ownedCard.quantity,
    0
  );
  const filteredDeckCardTotal = filteredDeckCardStacks.reduce(
    (totalQuantity, deckCardStack) => totalQuantity + deckCardStack.quantity,
    0
  );
  const deckCardsForFilters = activeDeckStacks.map((deckCardStack) => deckCardStack.card);
  const deckSetFilterCards = facetDeckCards(deckCardsForFilters, "set", currentDeckFilters);
  const deckManaFilterCards = facetDeckCards(deckCardsForFilters, "mana", currentDeckFilters);
  const deckRarityFilterCards = facetDeckCards(deckCardsForFilters, "rarity", currentDeckFilters);
  const deckManaValueFilterCards = facetDeckCards(deckCardsForFilters, "totalMana", currentDeckFilters);
  const deckSetFilterItems = groupSetFilterItems(filterSetsForQuery(setsForCards(deckSetFilterCards), deckSetFilterQuery));
  const deckManaFilterOptions = VAULT_MANA_FILTERS.filter((manaColor) =>
    deckManaFilterCards.some((card) => cardMatchesManaColor(card, manaColor.symbol))
  );
  const deckRarityOptions = VAULT_RARITY_OPTIONS.filter((rarityOption) =>
    deckRarityFilterCards.some((card) => card.rarity.toLowerCase() === rarityOption.value)
  );
  const deckManaValueOptions = VAULT_MANA_VALUE_OPTIONS.filter((manaValue) =>
    deckManaValueFilterCards.some((card) => cardMatchesManaValue(card, manaValue))
  );
  const paginatedSearchCards = searchResults?.items ?? [];
  const searchPagination = vaultSearchPagination(searchResults, searchPageSize, searchPage);
  const sortedOwnedCards = orderVaultCards(filteredOwnedCards, vaultOrder);
  const vaultPaginationState = vaultPagination(sortedOwnedCards.length, vaultPageSize, vaultPage);
  const paginatedOwnedCards = paginateVaultCards(sortedOwnedCards, vaultPaginationState);
  const sortedDeckCardStacks = orderDeckCardStacks(filteredDeckCardStacks, deckOrder);
  const deckPagination = vaultPagination(sortedDeckCardStacks.length, deckPageSize, deckPage);
  const paginatedDeckCardStacks = paginateDeckCardStacks(sortedDeckCardStacks, deckPagination);
  const activeDeckTotalCardCount = activeDeck ? vaultDeckTotalCardCount(activeDeck) : 0;
  const visibleSearchSelectionIds = paginatedSearchCards.map(sourceCardSelectionKey);
  const visibleVaultSelectionIds = paginatedOwnedCards.map(vaultCardSelectionKey);
  const visibleDeckSelectionIds = activeDeck
    ? paginatedDeckCardStacks.map((deckCardStack) => deckCardSelectionKey(activeDeck.deckId, deckCardStack.stackKey))
    : [];
  const searchSelectionMode = searchSelectedCardIds.length > 0;
  const vaultSelectionMode = vaultSelectedCardIds.length > 0;
  const deckSelectionMode = deckSelectedCardIds.length > 0;
  const sourceDropModule =
    sourceDragModule ??
    sourcePointerDragStartRef.current?.module ??
    (searchSelectionMode && !vaultSelectionMode
      ? "Search"
      : vaultSelectionMode && !searchSelectionMode
        ? "Vault"
        : null);
  const sourceDropTargetIsAvailable = sourceDropModule !== null;
  const vaultDropTargetIsAvailable = !isSeasonWorkspace && sourceDropModule === "Search";
  const allVisibleSearchCardsSelected =
    visibleSearchSelectionIds.length > 0 &&
    visibleSearchSelectionIds.every((selectionId) => searchSelectedCardIds.includes(selectionId));
  const allVisibleVaultCardsSelected =
    visibleVaultSelectionIds.length > 0 &&
    visibleVaultSelectionIds.every((selectionId) => vaultSelectedCardIds.includes(selectionId));
  const allVisibleDeckCardsSelected =
    visibleDeckSelectionIds.length > 0 &&
    visibleDeckSelectionIds.every((selectionId) => deckSelectedCardIds.includes(selectionId));
  const searchFiltersAreActive = searchFilters.filtersAreActive(submittedSearchFilters);
  const vaultFiltersAreActive = vaultFilters.filtersAreActive(submittedVaultFilters);
  const deckFiltersAreActive = deckFilters.filtersAreActive();
  const vaultIsDirty = !isSeasonWorkspace && profileVaultDraftIsDirty(savedOwnedCards, ownedCards);
  const deckIsDirty = activeDeck ? !deckCardsMatch(activeDeck.cards, activeDeck.savedCards) : false;

  useEffect(() => {
    setSearchPage(1);
  }, [searchOrder, searchPageSize]);

  useEffect(() => {
    setVaultPage(1);
  }, [vaultOrder, vaultPageSize]);

  useEffect(() => {
    setSearchSelectedCardQuantities((currentQuantities) =>
      syncSelectedCardQuantities(currentQuantities, searchSelectedCardIds)
    );
  }, [searchSelectedCardIds]);

  useEffect(() => {
    setVaultSelectedCardQuantities((currentQuantities) =>
      syncSelectedCardQuantities(
        currentQuantities,
        vaultSelectedCardIds,
        new Map(ownedCards.map((ownedCard) => [vaultCardSelectionKey(ownedCard), ownedCard.quantity]))
      )
    );
  }, [ownedCards, vaultSelectedCardIds]);

  useEffect(() => {
    setDeckPage(1);
  }, [
    activeDeckId,
    deckOrder,
    deckPageSize,
    deckSearchQuery,
    deckSelectedManaColors,
    deckSelectedManaValues,
    deckSelectedRarities,
    deckSelectedSetCodes
  ]);

  useEffect(() => {
    if (isSeasonWorkspace) {
      return;
    }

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
  }, [isSeasonWorkspace]);

  useEffect(() => {
    if (isSeasonWorkspace) {
      setSavedOwnedCards([]);
      setOwnedCards([]);
      setIsWorkspaceVaultLoaded(false);
      setProfileVaultError(null);
      return;
    }

    let isCurrent = true;

    async function loadSavedVault() {
      setIsLoadingProfileVault(true);
      try {
        const vault = await loadProfileVault();
        if (!isCurrent) {
          return;
        }

        const nextOwnedCards = vault.items.map(ownedVaultCardFromProfileVaultEntry);
        setSavedOwnedCards(nextOwnedCards);
        setOwnedCards(nextOwnedCards);
        setIsWorkspaceVaultLoaded(true);
        setProfileVaultError(null);
      } catch (caught) {
        if (!isCurrent) {
          return;
        }

        setSavedOwnedCards([]);
        setOwnedCards([]);
        setIsWorkspaceVaultLoaded(false);
        setProfileVaultError(safeVaultPersistenceError(caught, "We could not load your Vault."));
      } finally {
        if (isCurrent) {
          setIsLoadingProfileVault(false);
        }
      }
    }

    void loadSavedVault();
    return () => {
      isCurrent = false;
    };
  }, [isSeasonWorkspace]);

  useEffect(() => {
    setDeckSearchQuery("");
    setDeckSelectedSetCodes([]);
    setDeckSelectedManaColors([]);
    setDeckSelectedRarities([]);
    setDeckSelectedManaValues([]);
    setOpenDeckFilter(null);
    setDeckExpandedSetGroups([]);
    setDeckSetFilterQuery("");
    setDeckSelectedCardIds([]);
  }, [activeDeckId]);

  function openDeck(deckId: string) {
    setActiveDeckId(deckId);
    setDeckPaneView("workspace");
    setDeckSelectedCardIds([]);
    void ensureDeckDetailLoaded(deckId);
  }

  function paneModule(pane: VaultPane): VaultModule | null {
    return pane === "left" ? leftPaneModule : rightPaneModule;
  }

  function setPaneModule(pane: VaultPane, nextModule: VaultModule | null) {
    if (pane === "left") {
      setLeftPaneModule(nextModule);
      return;
    }

    setRightPaneModule(nextModule);
  }

  function sourceFilterStateForModule(
    module: Extract<VaultModule, "Search" | "Vault">
  ): VaultCardFilterState<VaultCardOrder> {
    return module === "Search" ? searchFilters : vaultFilters;
  }

  function otherPaneModule(pane: VaultPane): VaultModule | null {
    return paneModule(otherVaultPane(pane));
  }

  function availableModulesForPaneHome(pane: VaultPane): VaultModule[] {
    const blockedModule = otherPaneModule(pane);
    return workspaceModules.filter((module) => module !== blockedModule);
  }

  function switchableModules(pane: VaultPane, currentModule: VaultModule): VaultModule[] {
    const blockedModule = otherPaneModule(pane);
    return workspaceModules.filter((module) => module !== currentModule && module !== blockedModule);
  }

  function clearModuleSelection(module: VaultModule) {
    switch (module) {
      case "Search":
        setSearchSelectedCardIds([]);
        searchFilters.setOpenFilter(null);
        return;
      case "Vault":
        setVaultSelectedCardIds([]);
        vaultFilters.setOpenFilter(null);
        return;
      case "Deck":
        setDeckSelectedCardIds([]);
        setOpenDeckFilter(null);
    }
  }

  function openPaneModule(pane: VaultPane, module: VaultModule) {
    if (otherPaneModule(pane) === module) {
      return;
    }

    const currentModule = paneModule(pane);
    if (currentModule) {
      clearModuleSelection(currentModule);
    }
    clearModuleSelection(module);
    setPaneModule(pane, module);

    if (module === "Deck") {
      setDeckPaneView("home");
      void ensureDecksLoaded();
      if (isSeasonWorkspace) {
        void ensureWorkspaceVaultLoaded();
      }
    }

    if (module === "Vault" && isSeasonWorkspace) {
      void ensureWorkspaceVaultLoaded();
    }
  }

  function setPaneHome(pane: VaultPane) {
    const currentModule = paneModule(pane);
    if (currentModule) {
      clearModuleSelection(currentModule);
    }
    setPaneModule(pane, null);
  }

  async function ensureWorkspaceVaultLoaded() {
    if (!isSeasonWorkspace) {
      return;
    }

    if (isWorkspaceVaultLoaded || isLoadingProfileVault) {
      return;
    }

    if (!seasonId || !currentUserId) {
      setProfileVaultError("We could not determine which season Vault to load.");
      return;
    }

    setIsLoadingProfileVault(true);
    setProfileVaultError(null);
    try {
      const entries = await loadAllSeasonVaultEntries(seasonId, currentUserId);
      const nextOwnedCards = entries.map(ownedVaultCardFromSeasonCardPoolEntry);
      setSavedOwnedCards(nextOwnedCards);
      setOwnedCards(nextOwnedCards);
      setIsWorkspaceVaultLoaded(true);
    } catch (caught) {
      setSavedOwnedCards([]);
      setOwnedCards([]);
      setIsWorkspaceVaultLoaded(false);
      setProfileVaultError(
        safeVaultPersistenceError(caught, "We could not load this season Vault.")
      );
    } finally {
      setIsLoadingProfileVault(false);
    }
  }

  async function ensureDecksLoaded() {
    if (areDecksLoaded || isLoadingDecks) {
      return;
    }

    if (isSeasonWorkspace && (!seasonId || !currentUserId)) {
      setDeckError("We could not determine which season decks to load.");
      return;
    }

    setIsLoadingDecks(true);
    setDeckError(null);
    try {
      if (isSeasonWorkspace) {
        const seasonDecks = await loadSeasonDecks(seasonId!, currentUserId!);
        setDecks((currentDecks) => mergeSeasonDeckSummaries(currentDecks, seasonDecks));
      } else {
        const profileDecks = await loadProfileDecks();
        setDecks((currentDecks) => mergeProfileDeckSummaries(currentDecks, profileDecks));
      }
      setAreDecksLoaded(true);
    } catch (caught) {
      setDeckError(safeDeckPersistenceError(caught, "We could not load your decks."));
    } finally {
      setIsLoadingDecks(false);
    }
  }

  async function ensureDeckDetailLoaded(deckId: string) {
    const deck = decks.find((candidate) => candidate.deckId === deckId);
    if (!deck || deck.isLoaded || deck.cards.length > 0 || deck.savedCards.length > 0) {
      return;
    }

    if (isSeasonWorkspace) {
      await ensureWorkspaceVaultLoaded();
      if (!seasonId || !deck.ownerUserId) {
        setDeckError("We could not load this season deck.");
        return;
      }
    }

    setIsLoadingActiveDeck(true);
    setDeckError(null);
    try {
      if (isSeasonWorkspace) {
        const detail = await loadSeasonDeck(seasonId!, deck.ownerUserId!, deckId);
        setDecks((currentDecks) =>
          currentDecks.map((currentDeck) =>
            currentDeck.deckId === deckId
              ? seasonVaultDeckFromDetail(currentDeck, detail)
              : currentDeck
          )
        );
      } else {
        const detail = await loadProfileDeck(deckId);
        setDecks((currentDecks) =>
          currentDecks.map((currentDeck) =>
            currentDeck.deckId === deckId
              ? profileVaultDeckFromDetail(currentDeck, detail)
              : currentDeck
          )
        );
      }
    } catch (caught) {
      setDeckError(safeDeckPersistenceError(caught, "We could not load this deck."));
    } finally {
      setIsLoadingActiveDeck(false);
    }
  }

  function openCreateDeckDialog() {
    setDeckNameDraft("");
    setDeckSizeDraft(40);
    setIsCreateDeckDialogOpen(true);
  }

  function closeCreateDeckDialog() {
    setIsCreateDeckDialogOpen(false);
    setDeckNameDraft("");
    setDeckSizeDraft(40);
  }

  function openDeleteSelectedDeckCardsDialog() {
    if (!activeDeck || deckSelectedCardIds.length === 0) {
      return;
    }

    setIsDeleteSelectedDeckCardsDialogOpen(true);
  }

  function closeDeleteSelectedDeckCardsDialog() {
    setIsDeleteSelectedDeckCardsDialogOpen(false);
  }

  async function createDeck(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextDeckName = deckNameDraft.trim();
    if (!nextDeckName) {
      return;
    }

    if (isSeasonWorkspace && !seasonId) {
      setDeckError("We could not create a season deck right now.");
      return;
    }

    setDeckError(null);
    setDeckSuccess(null);
    try {
      const nextDeck = isSeasonWorkspace
        ? seasonVaultDeckFromSummary(
            await createSeasonDeck(seasonId!, { name: nextDeckName })
          )
        : profileVaultDeckFromSummary(
            await createProfileDeck({
              minimumLegalCardCount: deckSizeDraft,
              name: nextDeckName
            })
          );
      setDecks((currentDecks) => [...currentDecks, nextDeck]);
      setAreDecksLoaded(true);
      setActiveDeckId(nextDeck.deckId);
      setDeckPaneView("workspace");
      closeCreateDeckDialog();
    } catch (caught) {
      setDeckError(safeDeckPersistenceError(caught, "We could not create this deck."));
    }
  }

  async function handleSaveDeck() {
    if (!activeDeck) {
      return;
    }

    if (isSeasonWorkspace && !seasonId) {
      setDeckError("We could not save this season deck.");
      return;
    }

    setIsSavingDeck(true);
    setDeckError(null);
    setDeckSuccess(null);
    try {
      const cards = saveDeckCardsFromDraft(activeDeck.cards.map(deckDraftCardFromDeckCard));
      if (isSeasonWorkspace) {
        const detail = await saveSeasonDeckCards(seasonId!, activeDeck.deckId, cards);
        setDecks((currentDecks) =>
          currentDecks.map((currentDeck) =>
            currentDeck.deckId === activeDeck.deckId
              ? seasonVaultDeckFromDetail(currentDeck, detail)
              : currentDeck
          )
        );
      } else {
        const detail = await saveProfileDeckCards(activeDeck.deckId, cards);
        setDecks((currentDecks) =>
          currentDecks.map((currentDeck) =>
            currentDeck.deckId === activeDeck.deckId
              ? profileVaultDeckFromDetail(currentDeck, detail)
              : currentDeck
          )
        );
      }
      setDeckSuccess("Deck saved.");
    } catch (caught) {
      setDeckError(safeDeckPersistenceError(caught, "We could not save this deck."));
    } finally {
      setIsSavingDeck(false);
    }
  }

  function discardDeckDraft() {
    if (!activeDeck) {
      return;
    }

    setDecks((currentDecks) =>
      currentDecks.map((currentDeck) =>
        currentDeck.deckId === activeDeck.deckId
          ? { ...currentDeck, cards: cloneDeckCards(currentDeck.savedCards) }
          : currentDeck
      )
    );
    setDeckSelectedCardIds([]);
  }

  async function handleCopyDeck(deckToCopy: VaultDeck) {
    if (isSeasonWorkspace && !seasonId) {
      setDeckError("We could not copy this season deck.");
      return;
    }

    setIsCopyingDeck(true);
    setDeckError(null);
    setDeckSuccess(null);
    try {
      const copiedDeck = isSeasonWorkspace
        ? seasonVaultDeckFromSummary(await copySeasonDeck(seasonId!, deckToCopy.deckId))
        : profileVaultDeckFromSummary(await copyProfileDeck(deckToCopy.deckId));
      copiedDeck.cards = cloneDeckCards(deckToCopy.savedCards);
      copiedDeck.savedCards = cloneDeckCards(deckToCopy.savedCards);
      copiedDeck.isLoaded = deckToCopy.isLoaded;
      setDecks((currentDecks) => [...currentDecks, copiedDeck]);
      setDeckSuccess("Deck copied.");
    } catch (caught) {
      setDeckError(safeDeckPersistenceError(caught, "We could not copy this deck."));
    } finally {
      setIsCopyingDeck(false);
    }
  }

  async function handleDeleteDeck(deckToDelete: VaultDeck) {
    if (isSeasonWorkspace && !seasonId) {
      setDeckError("We could not delete this season deck.");
      return;
    }

    setIsDeletingDeck(true);
    setDeckError(null);
    setDeckSuccess(null);
    try {
      if (isSeasonWorkspace) {
        await deleteSeasonDeck(seasonId!, deckToDelete.deckId);
      } else {
        await deleteProfileDeck(deckToDelete.deckId);
      }
      setDecks((currentDecks) =>
        currentDecks.filter((currentDeck) => currentDeck.deckId !== deckToDelete.deckId)
      );
      if (activeDeckId === deckToDelete.deckId) {
        setActiveDeckId(null);
        setDeckPaneView("home");
      }
      setDeckSuccess("Deck deleted.");
    } catch (caught) {
      setDeckError(safeDeckPersistenceError(caught, "We could not delete this deck."));
    } finally {
      setIsDeletingDeck(false);
    }
  }

  function openDeleteDeckDialog(deckToDelete: VaultDeck) {
    setDeckPendingDelete(deckToDelete);
    setIsDeleteDeckDialogOpen(true);
  }

  function closeDeleteDeckDialog() {
    setDeckPendingDelete(null);
    setIsDeleteDeckDialogOpen(false);
  }

  function confirmDeleteDeck() {
    if (!deckPendingDelete) {
      return;
    }

    const deckToDelete = deckPendingDelete;
    closeDeleteDeckDialog();
    void handleDeleteDeck(deckToDelete);
  }

  async function handleExportDeck() {
    if (!isSeasonWorkspace || !activeDeck || !seasonId) {
      return;
    }

    setIsExportingDeck(true);
    setDeckError(null);
    setDeckSuccess(null);
    try {
      const exportedDeck = await exportSeasonDeckToProfile(seasonId, activeDeck.deckId);
      setDeckSuccess(`Exported to profile deck ${exportedDeck.name}.`);
    } catch (caught) {
      setDeckError(
        safeDeckPersistenceError(caught, "We could not export this season deck.")
      );
    } finally {
      setIsExportingDeck(false);
    }
  }

  function toggleSearchCardSelection(selectionId: string, isSelected: boolean) {
    setSearchSelectedCardIds((currentSelectionIds) =>
      updateSelectionIds(currentSelectionIds, selectionId, isSelected)
    );
  }

  function toggleVaultCardSelection(selectionId: string, isSelected: boolean) {
    setVaultSelectedCardIds((currentSelectionIds) =>
      updateSelectionIds(currentSelectionIds, selectionId, isSelected)
    );
  }

  function toggleDeckCardSelection(selectionId: string, isSelected: boolean) {
    setDeckSelectedCardIds((currentSelectionIds) =>
      updateSelectionIds(currentSelectionIds, selectionId, isSelected)
    );
  }

  function selectedSourceCardQuantity(
    module: Extract<VaultModule, "Search" | "Vault">,
    selectionId: string,
    maxQuantity?: number
  ): number {
    const selectedCardQuantities =
      module === "Search" ? searchSelectedCardQuantities : vaultSelectedCardQuantities;
    return normalizeSelectedCardQuantity(selectedCardQuantities[selectionId], maxQuantity);
  }

  function adjustSourceCardQuantity(
    module: Extract<VaultModule, "Search" | "Vault">,
    selectionId: string,
    delta: number,
    maxQuantity?: number
  ) {
    const currentQuantity = selectedSourceCardQuantity(module, selectionId, maxQuantity);
    if (delta < 0 && currentQuantity <= 1) {
      if (module === "Search") {
        setSearchSelectedCardIds((currentSelectionIds) =>
          currentSelectionIds.filter((currentSelectionId) => currentSelectionId !== selectionId)
        );
      } else {
        setVaultSelectedCardIds((currentSelectionIds) =>
          currentSelectionIds.filter((currentSelectionId) => currentSelectionId !== selectionId)
        );
      }
      return;
    }

    const nextQuantity = normalizeSelectedCardQuantity(currentQuantity + delta, maxQuantity);
    if (module === "Search") {
      setSearchSelectedCardQuantities((currentQuantities) => ({
        ...currentQuantities,
        [selectionId]: nextQuantity
      }));
      return;
    }

    setVaultSelectedCardQuantities((currentQuantities) => ({
      ...currentQuantities,
      [selectionId]: nextQuantity
    }));
  }

  function deleteVaultCards(ownershipIds: string[]) {
    const ownershipIdSet = new Set(ownershipIds);
    setOwnedCards((currentOwnedCards) =>
      currentOwnedCards.flatMap((ownedCard) => {
        if (!ownershipIdSet.has(ownedCard.ownershipId)) {
          return [ownedCard];
        }

        const nextTotalQuantity = ownedCard.seasonFloorQuantity;
        if (nextTotalQuantity <= 0) {
          return [];
        }

        return [
          {
            ...ownedCard,
            personalQuantity: 0,
            quantity: nextTotalQuantity
          }
        ];
      })
    );
    setVaultSelectedCardIds((currentSelectionIds) =>
      currentSelectionIds.filter((selectionId) => !ownershipIdSet.has(selectionId.replace(/^vault:/, "")))
    );
  }

  function deleteVaultCard(ownershipId: string) {
    deleteVaultCards([ownershipId]);
  }

  function subtractVaultSourceCards(selectionIds: string[]) {
    const removalByOwnershipId = new Map(
      selectionIds.map((selectionId) => [
        selectionId.replace(/^vault:/, ""),
        selectedSourceCardQuantity("Vault", selectionId)
      ])
    );
    if (removalByOwnershipId.size === 0) {
      return;
    }

    setOwnedCards((currentOwnedCards) =>
      currentOwnedCards.flatMap((ownedCard) => {
        const removalQuantity = removalByOwnershipId.get(ownedCard.ownershipId) ?? 0;
        if (removalQuantity <= 0) {
          return [ownedCard];
        }

        const nextPersonalQuantity = Math.max(0, ownedCard.personalQuantity - removalQuantity);
        const nextTotalQuantity = ownedCard.seasonFloorQuantity + nextPersonalQuantity;
        if (nextTotalQuantity <= 0) {
          return [];
        }

        return [
          {
            ...ownedCard,
            personalQuantity: nextPersonalQuantity,
            quantity: nextTotalQuantity
          }
        ];
      })
    );
    setVaultSelectedCardIds((currentSelectionIds) =>
      currentSelectionIds.filter((selectionId) => !selectionIds.includes(selectionId))
    );
    setVaultSelectedCardQuantities((currentQuantities) => removeQuantityKeys(currentQuantities, selectionIds));
    setSubmittedVaultFilters({ ...currentVaultFilters });
    setVaultPage(1);
  }

  function deleteSelectedVaultCards() {
    deleteVaultCards(
      vaultSelectedCardIds.map((selectionId) => selectionId.replace(/^vault:/, ""))
    );
  }

  async function handleSaveVault() {
    setIsSavingProfileVault(true);
    setProfileVaultError(null);
    try {
      const savedVault = await saveProfileVault(profileVaultSaveItems(ownedCards));
      const nextOwnedCards = savedVault.items.map(ownedVaultCardFromProfileVaultEntry);
      setSavedOwnedCards(nextOwnedCards);
      setOwnedCards(nextOwnedCards);
      setVaultSelectedCardIds([]);
      if (submittedVaultFilters) {
        setSubmittedVaultFilters({ ...submittedVaultFilters });
      }
    } catch (caught) {
      setProfileVaultError(safeVaultPersistenceError(caught, "We could not save your Vault."));
    } finally {
      setIsSavingProfileVault(false);
    }
  }

  function deleteDeckCardStack(deckId: string, stackKey: string, selectionId: string) {
    setDecks((currentDecks) =>
      currentDecks.map((deck) =>
        deck.deckId === deckId
          ? {
              ...deck,
              cards: deck.cards.filter((deckCard) => deckCardStackKey(deckCard.card) !== stackKey)
            }
          : deck
      )
    );
    setDeckSelectedCardIds((currentSelectionIds) =>
      currentSelectionIds.filter((currentSelectionId) => currentSelectionId !== selectionId)
    );
  }

  function subtractDeckCardStacks(selectionIds: string[]) {
    if (!activeDeck) {
      return;
    }

    const stackKeys = selectionIds
      .map((selectionId) => selectionId.match(/^deck:[^:]+:(.+)$/)?.[1] ?? null)
      .filter((stackKey): stackKey is string => stackKey !== null);
    if (stackKeys.length === 0) {
      return;
    }

    setDecks((currentDecks) =>
      currentDecks.map((deck) =>
        deck.deckId === activeDeck.deckId
          ? {
              ...deck,
              cards: removeOneDeckCardPerStack(deck.cards, stackKeys)
            }
          : deck
      )
    );
    setDeckSelectedCardIds((currentSelectionIds) =>
      currentSelectionIds.filter((selectionId) => !selectionIds.includes(selectionId))
    );
  }

  function deleteSelectedDeckCardStacks() {
    if (!activeDeck) {
      return;
    }

    const selectedStackKeys = new Set(
      deckSelectedCardIds
        .map((selectionId) => selectionId.match(/^deck:[^:]+:(.+)$/)?.[1] ?? null)
        .filter((stackKey): stackKey is string => stackKey !== null)
    );

    if (selectedStackKeys.size === 0) {
      return;
    }

    setDecks((currentDecks) =>
      currentDecks.map((deck) =>
        deck.deckId === activeDeck.deckId
          ? {
              ...deck,
              cards: deck.cards.filter(
                (deckCard) => !selectedStackKeys.has(deckCardStackKey(deckCard.card))
              )
            }
          : deck
      )
    );
    setDeckSelectedCardIds([]);
    setIsDeleteSelectedDeckCardsDialogOpen(false);
  }

  function selectAllVisibleSearchCards() {
    setSearchSelectedCardIds(visibleSearchSelectionIds);
  }

  function selectAllVisibleVaultCards() {
    setVaultSelectedCardIds(visibleVaultSelectionIds);
  }

  function selectAllVisibleDeckCards() {
    setDeckSelectedCardIds(visibleDeckSelectionIds);
  }

  function selectedSourceCards(
    module: Extract<VaultModule, "Search" | "Vault">,
    selectionIds: string[]
  ): VaultCardSummary[] {
    const selectedIds = new Set(selectionIds);
    if (module === "Search") {
      return paginatedSearchCards.flatMap((card) => {
        const selectionId = sourceCardSelectionKey(card);
        if (!selectedIds.has(selectionId)) {
          return [];
        }

        return repeatSelectedCard(card, selectedSourceCardQuantity("Search", selectionId));
      });
    }

    return paginatedOwnedCards.flatMap((card) => {
      const selectionId = vaultCardSelectionKey(card);
      if (!selectedIds.has(selectionId)) {
        return [];
      }

      return repeatSelectedCard(card, selectedSourceCardQuantity("Vault", selectionId, card.quantity));
    });
  }

  function selectedCardIdsForModule(module: Extract<VaultModule, "Search" | "Vault">): string[] {
    return module === "Search" ? searchSelectedCardIds : vaultSelectedCardIds;
  }

  function sourceDragSelectionIdsFor(module: Extract<VaultModule, "Search" | "Vault">, selectionId: string): string[] {
    const selectedCardIds = selectedCardIdsForModule(module);
    if (!selectedCardIds.includes(selectionId)) {
      return [selectionId];
    }

    if (module !== "Search") {
      return selectedCardIds;
    }

    const draggedCard = paginatedSearchCards.find((card) => sourceCardSelectionKey(card) === selectionId);
    if (!draggedCard) {
      return [selectionId];
    }

    const hasRelatedSelectedFace = paginatedSearchCards.some(
      (card) =>
        card.cardId === draggedCard.cardId &&
        sourceCardSelectionKey(card) !== selectionId &&
        selectedCardIds.includes(sourceCardSelectionKey(card))
    );
    return hasRelatedSelectedFace ? [selectionId] : selectedCardIds;
  }

  function startSourceCardDrag(
    event: DragEvent<HTMLElement>,
    selectionId: string,
    card: VaultCardSummary,
    module: Extract<VaultModule, "Search" | "Vault">
  ) {
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData("text/plain", "psl-source-card-selection");
    setSourceCardDragImage(event, card);
    const dragSelectionIds = sourceDragSelectionIdsFor(module, selectionId);
    sourceDropHandledRef.current = false;
    sourceDragFinishedRef.current = false;
    sourceDragSelectionIdsRef.current = dragSelectionIds;
    sourceDragModuleRef.current = module;
    setSourceDragModule(module);
    setSourceDragSelectionIds(dragSelectionIds);
  }

  function startSourceCardPointerDrag(
    event: MouseEvent<HTMLElement>,
    selectionId: string,
    module: Extract<VaultModule, "Search" | "Vault">
  ) {
    const dragSelectionIds = sourceDragSelectionIdsFor(module, selectionId);
    sourceDropHandledRef.current = false;
    sourceDragFinishedRef.current = false;
    sourcePointerDragStartRef.current = {
      ids: dragSelectionIds,
      module,
      x: event.clientX,
      y: event.clientY
    };
    sourceDragSelectionIdsRef.current = dragSelectionIds;
    sourceDragModuleRef.current = module;
    setSourceDragModule(module);
    setSourceDragSelectionIds(dragSelectionIds);
  }

  function clearSourceDragState() {
    sourcePointerDragStartRef.current = null;
    sourceDragSelectionIdsRef.current = [];
    sourceDragModuleRef.current = null;
    setSourceDragModule(null);
    setSourceDragSelectionIds([]);
    setActiveDeckDropTargetId(null);
    setActiveVaultDropTargetPane(null);
  }


  function finishSourceCardDrag(
    fallbackModule: Extract<VaultModule, "Search" | "Vault"> | null = null,
    fallbackSelectionIds: string[] = []
  ) {
    if (sourceDropHandledRef.current || sourceDragFinishedRef.current) {
      clearSourceDragState();
      return;
    }

    sourceDragFinishedRef.current = true;
    const dragModule = sourceDragModuleRef.current ?? fallbackModule;
    const selectionIds = currentSourceSelectionIds(dragModule);
    const effectiveSelectionIds = selectionIds.length > 0 ? selectionIds : fallbackSelectionIds;
    if (dragModule === "Vault") {
      subtractVaultSourceCards(effectiveSelectionIds);
    }
    clearSourceDragState();
  }

  function currentSourceSelectionIds(module: Extract<VaultModule, "Search" | "Vault"> | null): string[] {
    if (sourceDragSelectionIdsRef.current.length > 0) {
      return sourceDragSelectionIdsRef.current;
    }

    if (sourceDragSelectionIds.length > 0) {
      return sourceDragSelectionIds;
    }

    if (module === "Search") {
      return searchSelectedCardIds;
    }

    if (module === "Vault") {
      return vaultSelectedCardIds;
    }

    return [];
  }

  function deckDragSelectionIdsFor(selectionId: string): string[] {
    return deckSelectedCardIds.includes(selectionId) ? deckSelectedCardIds : [selectionId];
  }

  function startDeckCardDrag(event: DragEvent<HTMLElement>, selectionId: string, card: VaultCardSummary) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", "psl-deck-card-selection");
    setSourceCardDragImage(event, card);
    const dragSelectionIds = deckDragSelectionIdsFor(selectionId);
    deckDragFinishedRef.current = false;
    deckDragSelectionIdsRef.current = dragSelectionIds;
    setDeckDragSelectionIds(dragSelectionIds);
  }

  function startDeckCardPointerDrag(event: MouseEvent<HTMLElement>, selectionId: string) {
    const dragSelectionIds = deckDragSelectionIdsFor(selectionId);
    deckDragFinishedRef.current = false;
    deckDragSelectionIdsRef.current = dragSelectionIds;
    setDeckDragSelectionIds(dragSelectionIds);
    deckPointerDragStartRef.current = {
      ids: dragSelectionIds,
      x: event.clientX,
      y: event.clientY
    };
  }

  function clearDeckDragState() {
    deckDragSelectionIdsRef.current = [];
    deckPointerDragStartRef.current = null;
    setDeckDragSelectionIds([]);
  }


  function finishDeckCardDrag(fallbackSelectionIds: string[] = []) {
    if (deckDragFinishedRef.current) {
      clearDeckDragState();
      return;
    }

    deckDragFinishedRef.current = true;
    const selectionIds = deckDragSelectionIdsRef.current.length > 0 ? deckDragSelectionIdsRef.current : fallbackSelectionIds;
    subtractDeckCardStacks(selectionIds);
    clearDeckDragState();
  }

  function finishUnhandledPointerDrag(event: MouseEvent<HTMLElement>) {
    finishUnhandledPointerDragAt(event.clientX, event.clientY);
  }

  function finishUnhandledPointerDragAt(clientX: number, clientY: number) {
    const sourceDragStart = sourcePointerDragStartRef.current;
    if (sourceDragStart) {
      const movement = Math.hypot(clientX - sourceDragStart.x, clientY - sourceDragStart.y);
      if (movement >= 16 && sourceDragStart.module === "Vault" && !sourceDragFinishedRef.current) {
        sourceDragFinishedRef.current = true;
        subtractVaultSourceCards(sourceDragStart.ids);
      }
      clearSourceDragState();
    }

    const deckDragStart = deckPointerDragStartRef.current;
    if (deckDragStart) {
      const movement = Math.hypot(clientX - deckDragStart.x, clientY - deckDragStart.y);
      if (movement >= 16 && !deckDragFinishedRef.current) {
        deckDragFinishedRef.current = true;
        subtractDeckCardStacks(deckDragStart.ids);
      }
      clearDeckDragState();
    }
  }

  function enterDeckDropTarget(event: DragEvent<HTMLElement>, deckId: string) {
    if (!sourceDropTargetIsAvailable) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setActiveDeckDropTargetId(deckId);
    setActiveVaultDropTargetPane(null);
  }

  function leaveDeckDropTarget(event: DragEvent<HTMLElement>, deckId: string) {
    const relatedTarget = event.relatedTarget;
    if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) {
      return;
    }

    setActiveDeckDropTargetId((currentDeckId) => (currentDeckId === deckId ? null : currentDeckId));
  }

  function enterVaultDropTarget(event: DragEvent<HTMLElement>, pane: VaultPane) {
    if (!vaultDropTargetIsAvailable) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setActiveDeckDropTargetId(null);
    setActiveVaultDropTargetPane(pane);
  }

  function leaveVaultDropTarget(event: DragEvent<HTMLElement>, pane: VaultPane) {
    const relatedTarget = event.relatedTarget;
    if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) {
      return;
    }

    setActiveVaultDropTargetPane((currentPane) => (currentPane === pane ? null : currentPane));
  }

  function addSourceCardsToDeck(
    deckId: string,
    selectionIds: string[],
    module: Extract<VaultModule, "Search" | "Vault"> | null
  ): boolean {
    if (!module) {
      return false;
    }

    const cardsToAdd = selectedSourceCards(module, selectionIds);
    if (cardsToAdd.length === 0) {
      return false;
    }

    setDecks((currentDecks) =>
      currentDecks.map((deck) =>
        deck.deckId === deckId
          ? {
              ...deck,
              cards: appendCardsToDraft(
                deck.cards.map(deckDraftCardFromDeckCard),
                cardsToAdd.map(deckCardSummaryFromVaultCard)
              ).map(deckCardFromDraftCard)
            }
          : deck
      )
    );
    if (module === "Search") {
      setSearchSelectedCardIds([]);
    } else {
      setVaultSelectedCardIds([]);
    }
    sourceDropHandledRef.current = true;
    clearSourceDragState();
    return true;
  }

  function addSourceCardsToVault(selectionIds: string[], pane: VaultPane): boolean {
    const cardsToAdd = selectedSourceCards("Search", selectionIds);
    if (cardsToAdd.length === 0) {
      return false;
    }

    setOwnedCards((currentOwnedCards) => addCardsToOwnedVault(currentOwnedCards, cardsToAdd));
    setSearchSelectedCardIds([]);
    setVaultSelectedCardIds([]);
    setSubmittedVaultFilters({ ...currentVaultFilters });
    setVaultPage(1);
    if (paneModule(pane) !== "Vault") {
      setPaneModule(pane, "Vault");
    }
    sourceDropHandledRef.current = true;
    clearSourceDragState();
    return true;
  }

  function dropSourceCardsIntoDeck(event: DragEvent<HTMLElement>, deckId: string) {
    const dragModule = sourceDragModuleRef.current ?? sourceDropModule;
    const selectionIds = currentSourceSelectionIds(dragModule);
    const didDrop = addSourceCardsToDeck(deckId, selectionIds, dragModule);
    if (!didDrop) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  }

  function dropSourceCardsIntoVault(event: DragEvent<HTMLElement>, pane: VaultPane) {
    if (sourceDropModule !== "Search") {
      return;
    }

    const didDrop = addSourceCardsToVault(currentSourceSelectionIds("Search"), pane);
    if (!didDrop) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  }

  function releaseSourceCardsIntoDeck(event: MouseEvent<HTMLElement>, deckId: string) {
    const dragStart = sourcePointerDragStartRef.current;
    if (!dragStart) {
      return;
    }

    const movement = Math.hypot(event.clientX - dragStart.x, event.clientY - dragStart.y);
    if (movement < 16) {
      return;
    }

    const didDrop = addSourceCardsToDeck(deckId, dragStart.ids, dragStart.module);
    if (!didDrop) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  }

  function releaseSourceCardsIntoVault(event: MouseEvent<HTMLElement>, pane: VaultPane) {
    const dragStart = sourcePointerDragStartRef.current;
    if (!dragStart || dragStart.module !== "Search") {
      return;
    }

    const movement = Math.hypot(event.clientX - dragStart.x, event.clientY - dragStart.y);
    if (movement < 16) {
      return;
    }

    const didDrop = addSourceCardsToVault(dragStart.ids, pane);
    if (!didDrop) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  }

  function deckDropTargetClassName(deckId: string): string {
    return [
      sourceDropTargetIsAvailable ? "psl-deck-drop-target" : null,
      activeDeckDropTargetId === deckId ? "psl-deck-drop-target-active" : null
    ]
      .filter(Boolean)
      .join(" ");
  }

  function vaultDropTargetClassName(pane: VaultPane): string {
    return [
      vaultDropTargetIsAvailable ? "psl-vault-drop-target" : null,
      activeVaultDropTargetPane === pane ? "psl-vault-drop-target-active" : null
    ]
      .filter(Boolean)
      .join(" ");
  }

  function updateModuleSearchQuery(module: Extract<VaultModule, "Search" | "Vault">, value: string) {
    sourceFilterStateForModule(module).setQuery(value);
  }

  function toggleModuleSetCode(module: Extract<VaultModule, "Search" | "Vault">, setCode: string) {
    sourceFilterStateForModule(module).toggleSetCode(setCode);
  }

  function toggleModuleSetGroup(module: Extract<VaultModule, "Search" | "Vault">, sets: VaultSetSearchItem[]) {
    sourceFilterStateForModule(module).toggleSetGroup(sets);
  }

  function toggleDeckSetGroup(sets: VaultSetSearchItem[]) {
    setDeckSelectedCardIds([]);
    deckFilters.toggleSetGroup(sets);
  }

  function toggleModuleExpandedSetGroup(module: Extract<VaultModule, "Search" | "Vault">, groupName: string) {
    sourceFilterStateForModule(module).toggleExpandedSetGroup(groupName);
  }

  function toggleDeckSetCode(setCode: string) {
    setDeckSelectedCardIds([]);
    deckFilters.toggleSetCode(setCode);
  }

  function toggleDeckExpandedSetGroup(groupName: string) {
    deckFilters.toggleExpandedSetGroup(groupName);
  }

  function toggleModuleManaColor(module: Extract<VaultModule, "Search" | "Vault">, symbol: string) {
    sourceFilterStateForModule(module).toggleManaColor(symbol);
  }

  function toggleDeckManaColor(symbol: string) {
    setDeckSelectedCardIds([]);
    deckFilters.toggleManaColor(symbol);
  }

  function toggleModuleRarity(module: Extract<VaultModule, "Search" | "Vault">, rarity: string) {
    sourceFilterStateForModule(module).toggleRarity(rarity);
  }

  function toggleDeckRarity(rarity: string) {
    setDeckSelectedCardIds([]);
    deckFilters.toggleRarity(rarity);
  }

  function toggleModuleManaValue(module: Extract<VaultModule, "Search" | "Vault">, manaValue: string) {
    sourceFilterStateForModule(module).toggleManaValue(manaValue);
  }

  function toggleDeckManaValue(manaValue: string) {
    setDeckSelectedCardIds([]);
    deckFilters.toggleManaValue(manaValue);
  }

  function updateDeckSearchQuery(value: string) {
    setDeckSelectedCardIds([]);
    deckFilters.setQuery(value);
  }

  function toggleModuleFilter(module: Extract<VaultModule, "Search" | "Vault">, filter: VaultFilterFacet) {
    sourceFilterStateForModule(module).toggleFilter(filter);
  }

  function toggleDeckFilter(filter: VaultFilterFacet) {
    deckFilters.toggleFilter(filter);
  }

  function closeModuleFilter(module: Extract<VaultModule, "Search" | "Vault">, filter: VaultFilterFacet) {
    sourceFilterStateForModule(module).closeFilter(filter);
  }

  function closeDeckFilter(filter: VaultFilterFacet) {
    deckFilters.closeFilter(filter);
  }

  function clearModuleSetCodes(module: Extract<VaultModule, "Search" | "Vault">) {
    sourceFilterStateForModule(module).clearSetCodes();
  }

  function clearModuleManaColors(module: Extract<VaultModule, "Search" | "Vault">) {
    sourceFilterStateForModule(module).clearManaColors();
  }

  function clearModuleRarities(module: Extract<VaultModule, "Search" | "Vault">) {
    sourceFilterStateForModule(module).clearRarities();
  }

  function clearModuleManaValues(module: Extract<VaultModule, "Search" | "Vault">) {
    sourceFilterStateForModule(module).clearManaValues();
  }

  function updateModuleSetFilterQuery(module: Extract<VaultModule, "Search" | "Vault">, value: string) {
    sourceFilterStateForModule(module).setSetFilterQuery(value);
  }

  function searchModuleCards(module: Extract<VaultModule, "Search" | "Vault">) {
    if (module === "Search") {
      const searchFilters = currentSearchFilters;
      setSearchSelectedCardIds([]);
      setSubmittedSearchFilters(searchFilters);
      setSearchPage(1);
      sourceFilterStateForModule(module).setOpenFilter(null);
      void loadSearchCards(searchFilters, 1, searchPageSize, searchOrder);
      return;
    }

    setVaultSelectedCardIds([]);
    setSubmittedVaultFilters(currentVaultFilters);
    setVaultPage(1);
    sourceFilterStateForModule(module).setOpenFilter(null);
  }

  function resetModuleFilters(module: Extract<VaultModule, "Search" | "Vault">) {
    if (module === "Search") {
      setSearchSelectedCardIds([]);
      searchFilters.resetFilters();
      setSubmittedSearchFilters(null);
      setSearchResults(null);
      setIsSearchingSourceCards(false);
      setSourceSearchError(null);
      return;
    }

    setVaultSelectedCardIds([]);
    vaultFilters.resetFilters();
    setSubmittedVaultFilters(null);
  }

  function resetDeckFilters() {
    setDeckSelectedCardIds([]);
    deckFilters.resetFilters();
  }

  function updateModulePageSize(
    module: Extract<VaultModule, "Search" | "Vault">,
    event: ChangeEvent<HTMLSelectElement>
  ) {
    const nextPageSize = Number(event.target.value);
    if (module === "Search") {
      setSearchSelectedCardIds([]);
      setSearchPageSize(nextPageSize);
      setSearchPage(1);
      if (submittedSearchFilters) {
        void loadSearchCards(submittedSearchFilters, 1, nextPageSize, searchOrder);
      }
      return;
    }

    setVaultSelectedCardIds([]);
    setVaultPageSize(nextPageSize);
    setVaultPage(1);
  }

  function updateModuleOrder(
    module: Extract<VaultModule, "Search" | "Vault">,
    event: ChangeEvent<HTMLSelectElement>
  ) {
    const nextOrder = event.target.value as VaultCardOrder;
    if (module === "Search") {
      setSearchSelectedCardIds([]);
      setSearchOrder(nextOrder);
      setSearchPage(1);
      if (submittedSearchFilters) {
        void loadSearchCards(submittedSearchFilters, 1, searchPageSize, nextOrder);
      }
      return;
    }

    setVaultSelectedCardIds([]);
    setVaultOrder(nextOrder);
    setVaultPage(1);
  }

  function updateDeckPageSize(event: ChangeEvent<HTMLSelectElement>) {
    setDeckSelectedCardIds([]);
    setDeckPageSize(Number(event.target.value));
    setDeckPage(1);
  }

  function updateDeckOrder(event: ChangeEvent<HTMLSelectElement>) {
    setDeckSelectedCardIds([]);
    setDeckOrder(event.target.value as VaultCardOrder);
    setDeckPage(1);
  }

  function updateModulePage(module: Extract<VaultModule, "Search" | "Vault">, nextPage: number) {
    if (module === "Search") {
      setSearchSelectedCardIds([]);
      setSearchPage(nextPage);
      if (submittedSearchFilters) {
        void loadSearchCards(submittedSearchFilters, nextPage, searchPageSize, searchOrder);
      }
      return;
    }

    setVaultSelectedCardIds([]);
    setVaultPage(nextPage);
  }

  function updateDeckPage(nextPage: number) {
    setDeckSelectedCardIds([]);
    setDeckPage(nextPage);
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

  function renderPaneHome(pane: VaultPane): ReactNode {
    const availableModules = availableModulesForPaneHome(pane);

    return (
      <section className="psl-source-home-surface" aria-label={`${pane} module home`}>
        <div className="psl-deck-builder-header">
          <p className="psl-eyebrow psl-deck-builder-heading-label">
            {pane === "left" ? "Left pane" : "Right pane"}
          </p>
        </div>
        <div
          className="psl-source-home-grid"
          style={{ "--psl-source-home-columns": availableModules.length } as CSSProperties}
        >
          {availableModules.map((module) => (
            <button
              aria-label={`Open ${pane} ${vaultModuleLabel(module)}`}
              className={[
                "psl-source-home-card",
                module === "Vault" ? vaultDropTargetClassName(pane) : null
              ]
                .filter(Boolean)
                .join(" ")}
              key={`${pane}-${module}`}
              onDragEnter={module === "Vault" ? (event) => enterVaultDropTarget(event, pane) : undefined}
              onDragLeave={module === "Vault" ? (event) => leaveVaultDropTarget(event, pane) : undefined}
              onDragOver={module === "Vault" ? (event) => enterVaultDropTarget(event, pane) : undefined}
              onDrop={module === "Vault" ? (event) => dropSourceCardsIntoVault(event, pane) : undefined}
              onMouseUp={module === "Vault" ? (event) => releaseSourceCardsIntoVault(event, pane) : undefined}
              onClick={() => openPaneModule(pane, module)}
              type="button"
            >
              {module === "Search" ? (
                <Search aria-hidden="true" size={24} />
              ) : module === "Vault" ? (
                <Archive aria-hidden="true" size={24} />
              ) : (
                <WalletCards aria-hidden="true" size={24} />
              )}
              <span>{vaultModuleLabel(module)}</span>
            </button>
          ))}
        </div>
      </section>
    );
  }

  function renderSearchVaultModule(pane: VaultPane, module: Extract<VaultModule, "Search" | "Vault">): ReactNode {
    const isSearchModule = module === "Search";
    const regionLabel = vaultModuleLabel(module);
    const moduleDomId = `${pane}-${module.toLowerCase()}`;
    const searchInputId = `vault-card-search-${moduleDomId}`;
    const sourcePanelId = `vault-source-panel-${moduleDomId}`;
    const openFilter = isSearchModule ? searchOpenFilter : vaultOpenFilter;
    const selectedSetCodes = isSearchModule ? searchSelectedSetCodes : vaultSelectedSetCodes;
    const selectedManaColors = isSearchModule ? searchSelectedManaColors : vaultSelectedManaColors;
    const selectedRarities = isSearchModule ? searchSelectedRarities : vaultSelectedRarities;
    const selectedManaValues = isSearchModule ? searchSelectedManaValues : vaultSelectedManaValues;
    const setFilterQuery = isSearchModule ? searchSetFilterQuery : vaultSetFilterQuery;
    const expandedSetGroups = isSearchModule ? searchExpandedSetGroups : vaultExpandedSetGroups;
    const setFilterItems = isSearchModule ? searchSetFilterItems : vaultSetFilterItems;
    const pageSize = isSearchModule ? searchPageSize : vaultPageSize;
    const order = isSearchModule ? searchOrder : vaultOrder;
    const pagination = isSearchModule ? searchPagination : vaultPaginationState;
    const filtersAreActive = isSearchModule ? searchFiltersAreActive : vaultFiltersAreActive;
    const selectionMode = isSearchModule ? searchSelectionMode : vaultSelectionMode;
    const selectedCardIds = isSearchModule ? searchSelectedCardIds : vaultSelectedCardIds;
    const allVisibleCardsSelected = isSearchModule ? allVisibleSearchCardsSelected : allVisibleVaultCardsSelected;
    const paneHomeLabel = vaultPaneHomeLabel(pane);

    return (
      <section
        aria-label={regionLabel}
        className="psl-vault-module-panel"
        id={sourcePanelId}
        onDragEnter={!isSearchModule ? (event) => enterVaultDropTarget(event, pane) : undefined}
        onDragLeave={!isSearchModule ? (event) => leaveVaultDropTarget(event, pane) : undefined}
        onDragOver={!isSearchModule ? (event) => enterVaultDropTarget(event, pane) : undefined}
        onDrop={!isSearchModule ? (event) => dropSourceCardsIntoVault(event, pane) : undefined}
        onMouseUp={!isSearchModule ? (event) => releaseSourceCardsIntoVault(event, pane) : undefined}
        onMouseUpCapture={!isSearchModule ? (event) => releaseSourceCardsIntoVault(event, pane) : undefined}
        role="region"
      >
        <div className={`psl-vault-search-panel ${isSearchModule ? "psl-source-search-panel" : "psl-deck-search-panel"}`}>
          <div className="psl-vault-source-panel-header">
            <label className="label psl-eyebrow psl-vault-pane-heading-label" htmlFor={searchInputId}>
              {regionLabel}
            </label>
            <div className="psl-vault-card-header-actions">
              {!isSearchModule && !isSeasonWorkspace ? (
                <>
                  <button
                    className="button psl-vault-toolbar-button"
                    disabled={!vaultIsDirty || isSavingProfileVault}
                    onClick={() => {
                      void handleSaveVault();
                    }}
                    type="button"
                  >
                    <Save aria-hidden="true" size={15} />
                    <span>{isSavingProfileVault ? "Saving Vault" : "Save Vault"}</span>
                  </button>
                  <button
                    aria-label="Bulk delete selected Vault cards"
                    className="button psl-vault-toolbar-button"
                    disabled={vaultSelectedCardIds.length === 0 || isSavingProfileVault}
                    onClick={deleteSelectedVaultCards}
                    type="button"
                  >
                    <Trash2 aria-hidden="true" size={15} />
                    <span>Bulk Delete</span>
                  </button>
                </>
              ) : null}
              {selectionMode ? (
                <VaultSelectionActions
                  allSelected={allVisibleCardsSelected}
                  onSelectAll={isSearchModule ? selectAllVisibleSearchCards : selectAllVisibleVaultCards}
                  onSelectNone={isSearchModule ? () => setSearchSelectedCardIds([]) : () => setVaultSelectedCardIds([])}
                  selectAllLabel="Select all source cards"
                  selectNoneLabel="Select none source cards"
                />
              ) : null}
              <VaultModuleSwitchButtons
                modules={switchableModules(pane, module)}
                onOpenModule={(nextModule) => openPaneModule(pane, nextModule)}
              />
              <button
                aria-label={paneHomeLabel}
                className="button psl-vault-toolbar-button psl-deck-home-button"
                onClick={() => setPaneHome(pane)}
                type="button"
              >
                <Home aria-hidden="true" size={15} />
              </button>
            </div>
          </div>

          <VaultCardFilterBar
            expandedSetGroups={expandedSetGroups}
            filterState={openFilter}
            manaOptions={VAULT_MANA_FILTERS}
            manaValueOptions={VAULT_MANA_VALUE_OPTIONS}
            onClearManaColors={() => clearModuleManaColors(module)}
            onClearManaValues={() => clearModuleManaValues(module)}
            onClearRarities={() => clearModuleRarities(module)}
            onClearSetCodes={() => clearModuleSetCodes(module)}
            onCloseFilter={(filter) => closeModuleFilter(module, filter)}
            onSearchQueryChange={(value) => updateModuleSearchQuery(module, value)}
            onSetFilterQueryChange={(value) => updateModuleSetFilterQuery(module, value)}
            onToggleExpandedSetGroup={(groupName) => toggleModuleExpandedSetGroup(module, groupName)}
            onToggleFilter={(filter) => toggleModuleFilter(module, filter)}
            onToggleManaColor={(symbol) => toggleModuleManaColor(module, symbol)}
            onToggleManaValue={(manaValue) => toggleModuleManaValue(module, manaValue)}
            onToggleRarity={(rarity) => toggleModuleRarity(module, rarity)}
            onToggleSetCode={(setCode) => toggleModuleSetCode(module, setCode)}
            onToggleSetGroup={(sets) => toggleModuleSetGroup(module, sets)}
            rarityOptions={VAULT_RARITY_OPTIONS}
            resetAction={{
              disabled: !filtersAreActive,
              label: "Reset",
              onClick: () => resetModuleFilters(module)
            }}
            resultControls={
              <SourceResultControls
                currentPage={pagination.currentPage}
                onOrderChange={(event) => updateModuleOrder(module, event)}
                onPageChange={(nextPage) => updateModulePage(module, nextPage)}
                onPageSizeChange={(event) => updateModulePageSize(module, event)}
                order={order}
                pageSize={pageSize}
                rangeText={pagination.rangeText}
                totalCardCountText={!isSearchModule ? totalCardCountLabel(filteredOwnedCardTotal) : undefined}
                totalPages={pagination.totalPages}
              />
            }
            searchAction={{
              disabled: isSearchModule && isSearchingSourceCards,
              label: isSearchModule && isSearchingSourceCards ? "Searching" : "Search",
              onClick: () => searchModuleCards(module)
            }}
            searchAriaLabel="Card search"
            searchInputId={searchInputId}
            searchPlaceholder={isSearchModule ? "Search all cards" : "Search Vault"}
            searchQuery={isSearchModule ? searchQuery : vaultSearchQuery}
            selectedManaColors={selectedManaColors}
            selectedManaValues={selectedManaValues}
            selectedRarities={selectedRarities}
            selectedSetCodes={selectedSetCodes}
            setFilterItems={setFilterItems}
            setFilterQuery={setFilterQuery}
            setListError={isSearchModule ? setListError : null}
          />
        </div>

        <div
          className={[
            "psl-vault-card-list",
            !isSearchModule ? vaultDropTargetClassName(pane) : null
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {isSearchModule ? (
            <VaultCardResultSurface
              className={`psl-vault-card-scroll-area psl-vault-card-scroll-area-${module.toLowerCase()}`}
              fallback={
                isSearchingSourceCards ? (
                  <p className="psl-vault-empty-state">Searching cards.</p>
                ) : sourceSearchError ? (
                  <p className="psl-vault-empty-state">{sourceSearchError}</p>
                ) : (
                  <p className="psl-vault-empty-state">
                    {submittedSearchFilters === null ? "Search to show cards." : "No cards match this search."}
                  </p>
                )
              }
              hasResults={
                !isSearchingSourceCards && sourceSearchError === null && paginatedSearchCards.length > 0
              }
              items={paginatedSearchCards}
              renderItem={(card) => {
                const selectionId = sourceCardSelectionKey(card);
                return (
                  <VaultSearchCardTile
                    card={card}
                    isSelected={selectedCardIds.includes(selectionId)}
                    isDraggable={true}
                    key={selectionId}
                    onDecreaseQuantity={() => adjustSourceCardQuantity("Search", selectionId, -1)}
                    onDragEnd={() => finishSourceCardDrag("Search", [selectionId])}
                    onDragStart={(event) => startSourceCardDrag(event, selectionId, card, "Search")}
                    onIncreaseQuantity={() => adjustSourceCardQuantity("Search", selectionId, 1)}
                    onMouseDown={(event) => startSourceCardPointerDrag(event, selectionId, "Search")}
                    onSelect={setSelectedCard}
                    onSelectionChange={(isSelected) => toggleSearchCardSelection(selectionId, isSelected)}
                    selectedQuantity={
                      selectedCardIds.includes(selectionId)
                        ? selectedSourceCardQuantity("Search", selectionId)
                        : undefined
                    }
                    selectionMode={selectionMode}
                  />
                );
              }}
            />
          ) : (
            <VaultCardResultSurface
              className={`psl-vault-card-scroll-area psl-vault-card-scroll-area-${module.toLowerCase()}`}
              fallback={
                submittedVaultFilters === null ? (
                  <p className="psl-vault-empty-state">Search to show Vault cards.</p>
                ) : isLoadingProfileVault ? (
                  <p className="psl-vault-empty-state">Loading Vault.</p>
                ) : profileVaultError ? (
                  <p className="psl-vault-empty-state">{profileVaultError}</p>
                ) : ownedCards.length > 0 ? (
                  <p className="psl-vault-empty-state">No Vault cards match this search.</p>
                ) : (
                  <p className="psl-vault-empty-state">Your Vault is empty.</p>
                )
              }
              hasResults={
                submittedVaultFilters !== null &&
                !isLoadingProfileVault &&
                profileVaultError === null &&
                ownedCards.length > 0 &&
                paginatedOwnedCards.length > 0
              }
              items={paginatedOwnedCards}
              renderItem={(ownedCard) => {
                const selectionId = vaultCardSelectionKey(ownedCard);
                return (
                  <VaultSearchCardTile
                    card={ownedCard}
                    isSelected={selectedCardIds.includes(selectionId)}
                    isDraggable={true}
                    key={ownedCard.ownershipId}
                    onDecreaseQuantity={() =>
                      adjustSourceCardQuantity("Vault", selectionId, -1, ownedCard.quantity)
                    }
                    onDelete={isSeasonWorkspace ? undefined : () => deleteVaultCard(ownedCard.ownershipId)}
                    onDragEnd={() => finishSourceCardDrag("Vault", [selectionId])}
                    onDragStart={(event) => startSourceCardDrag(event, selectionId, ownedCard, "Vault")}
                    onIncreaseQuantity={() =>
                      adjustSourceCardQuantity("Vault", selectionId, 1, ownedCard.quantity)
                    }
                    onMouseDown={(event) => startSourceCardPointerDrag(event, selectionId, "Vault")}
                    onSelect={setSelectedCard}
                    onSelectionChange={(isSelected) => toggleVaultCardSelection(selectionId, isSelected)}
                    selectedQuantity={
                      selectedCardIds.includes(selectionId)
                        ? selectedSourceCardQuantity("Vault", selectionId, ownedCard.quantity)
                        : undefined
                    }
                    selectionMode={selectionMode}
                    stackCount={ownedCard.quantity}
                  />
                );
              }}
            />
          )}
        </div>
      </section>
    );
  }

  function renderDeckModule(pane: VaultPane): ReactNode {
    const paneHomeLabel = vaultPaneHomeLabel(pane);

    if (deckPaneView === "home") {
      return (
        <section className="psl-deck-home-surface" aria-label="Decks">
          <div className="psl-deck-builder-header">
            <p className="psl-eyebrow psl-deck-builder-heading-label">Decks</p>
            <div className="psl-vault-card-header-actions">
              <VaultModuleSwitchButtons
                modules={switchableModules(pane, "Deck")}
                onOpenModule={(nextModule) => openPaneModule(pane, nextModule)}
              />
              <button
                aria-label={paneHomeLabel}
                className="button psl-vault-toolbar-button psl-deck-home-button"
                onClick={() => setPaneHome(pane)}
                type="button"
              >
                <Home aria-hidden="true" size={15} />
              </button>
            </div>
          </div>
          {deckError ? <div className="notification is-warning is-light">{deckError}</div> : null}
          {deckSuccess ? (
            <ToastNotification onDismiss={() => setDeckSuccess(null)} tone="success">
              {deckSuccess}
            </ToastNotification>
          ) : null}
          <div className="psl-deck-home-grid">
            <button
              aria-label="Create deck"
              className="psl-deck-home-card psl-deck-home-create-card"
              onClick={openCreateDeckDialog}
              type="button"
            >
              <WalletCards aria-hidden="true" size={24} />
              <span>{isSeasonWorkspace ? "Season deck" : "Deck"}</span>
            </button>
            {decks.map((deck) => (
              <article
                aria-label={`${deck.name} deck`}
                className={`psl-deck-home-card psl-deck-home-existing-card ${deckDropTargetClassName(deck.deckId)}`.trim()}
                key={deck.deckId}
                onDragEnter={(event) => enterDeckDropTarget(event, deck.deckId)}
                onDragLeave={(event) => leaveDeckDropTarget(event, deck.deckId)}
                onDragOver={(event) => enterDeckDropTarget(event, deck.deckId)}
                onDrop={(event) => dropSourceCardsIntoDeck(event, deck.deckId)}
                onMouseUp={(event) => releaseSourceCardsIntoDeck(event, deck.deckId)}
              >
                <button
                  aria-label={`Open ${deck.name}`}
                  className="psl-deck-home-open-button"
                  onClick={() => openDeck(deck.deckId)}
                  type="button"
                >
                  <span className="psl-deck-home-card-title">{deck.name}</span>
                  <span className="psl-deck-home-card-size">{vaultDeckTotalCardCount(deck)} cards</span>
                  <span className="psl-deck-home-card-count">
                    Minimum {deck.deckSize}
                  </span>
                </button>
                <div className="psl-deck-home-card-actions">
                  <button
                    aria-label={`Copy ${deck.name}`}
                    className="button psl-vault-toolbar-button psl-deck-home-action-button"
                    disabled={isCopyingDeck}
                    onClick={() => {
                      void handleCopyDeck(deck);
                    }}
                    type="button"
                  >
                    <Copy aria-hidden="true" size={14} />
                    <span>{isCopyingDeck ? "Copying Deck" : "Copy Deck"}</span>
                  </button>
                  <button
                    aria-label={`Delete ${deck.name}`}
                    className="button psl-vault-toolbar-button psl-deck-home-action-button"
                    disabled={isDeletingDeck}
                    onClick={() => {
                      openDeleteDeckDialog(deck);
                    }}
                    type="button"
                  >
                    <Trash2 aria-hidden="true" size={14} />
                    <span>{isDeletingDeck ? "Deleting Deck" : "Delete Deck"}</span>
                  </button>
                </div>
              </article>
            ))}
          </div>
          {isLoadingDecks && decks.length === 0 ? (
            <p className="psl-vault-empty-state">Loading decks.</p>
          ) : null}
        </section>
      );
    }

    return (
      <section
        aria-label={activeDeck?.name ?? "Deck"}
        className={["psl-vault-module-panel", deckDropTargetClassName(activeDeckIdOrFallback)]
          .filter(Boolean)
          .join(" ")}
        id="deck-builder-panel"
        onDragEnter={(event) => enterDeckDropTarget(event, activeDeckIdOrFallback)}
        onDragLeave={(event) => leaveDeckDropTarget(event, activeDeckIdOrFallback)}
        onDragOver={(event) => enterDeckDropTarget(event, activeDeckIdOrFallback)}
        onDrop={(event) => dropSourceCardsIntoDeck(event, activeDeckIdOrFallback)}
        onMouseUp={(event) => releaseSourceCardsIntoDeck(event, activeDeckIdOrFallback)}
        onMouseUpCapture={(event) => releaseSourceCardsIntoDeck(event, activeDeckIdOrFallback)}
        role="region"
      >
        <div className="psl-vault-search-panel psl-deck-search-panel">
          <div className="psl-vault-source-panel-header">
            <div className="psl-deck-builder-title-block">
              <label className="label psl-eyebrow psl-vault-pane-heading-label" htmlFor="deck-card-search">
                Decks
              </label>
              <p className="psl-deck-builder-subheading">
                {activeDeck?.name ?? "Deck"} - {activeDeckTotalCardCount} cards
              </p>
            </div>
            <div className="psl-vault-card-header-actions">
              {activeDeck ? (
                <>
                  <button
                    className="button psl-vault-toolbar-button"
                    disabled={!deckIsDirty || isSavingDeck}
                    onClick={() => {
                      void handleSaveDeck();
                    }}
                    type="button"
                  >
                    <Save aria-hidden="true" size={15} />
                    <span>{isSavingDeck ? "Saving Deck" : "Save Deck"}</span>
                  </button>
                  <button
                    className="button psl-vault-toolbar-button"
                    disabled={!deckIsDirty || isSavingDeck}
                    onClick={discardDeckDraft}
                    type="button"
                  >
                    <RotateCcw aria-hidden="true" size={15} />
                    <span>Discard Deck</span>
                  </button>
                  {isSeasonWorkspace ? (
                    <button
                      className="button psl-vault-toolbar-button"
                      disabled={isExportingDeck}
                      onClick={() => {
                        void handleExportDeck();
                      }}
                      type="button"
                    >
                      <Upload aria-hidden="true" size={15} />
                      <span>{isExportingDeck ? "Exporting Deck" : "Export to Profile"}</span>
                    </button>
                  ) : null}
                </>
              ) : null}
              {deckSelectionMode ? (
                <VaultSelectionActions
                  allSelected={allVisibleDeckCardsSelected}
                    extraAction={
                      <button
                        aria-label="Delete selected deck cards"
                        className="button psl-vault-toolbar-button psl-vault-selection-button"
                        onClick={openDeleteSelectedDeckCardsDialog}
                        type="button"
                      >
                        <Trash2 aria-hidden="true" size={14} />
                        <span>Delete</span>
                    </button>
                  }
                  onSelectAll={selectAllVisibleDeckCards}
                  onSelectNone={() => setDeckSelectedCardIds([])}
                  selectAllLabel="Select all deck cards"
                  selectNoneLabel="Select none deck cards"
                />
              ) : null}
              <VaultModuleSwitchButtons
                modules={switchableModules(pane, "Deck")}
                onOpenModule={(nextModule) => openPaneModule(pane, nextModule)}
              />
              <button
                aria-label="Deck home"
                className="button psl-vault-toolbar-button psl-deck-home-button"
                onClick={() => setDeckPaneView("home")}
                type="button"
              >
                <WalletCards aria-hidden="true" size={15} />
              </button>
              <button
                aria-label={paneHomeLabel}
                className="button psl-vault-toolbar-button psl-deck-home-button"
                onClick={() => setPaneHome(pane)}
                type="button"
              >
                <Home aria-hidden="true" size={15} />
              </button>
            </div>
          </div>

          <VaultCardFilterBar
            emptyManaMessage="No mana colors in this deck."
            emptyManaValueMessage="No mana values in this deck."
            emptyRarityMessage="No rarities in this deck."
            expandedSetGroups={deckExpandedSetGroups}
            filterState={openDeckFilter}
            manaFilterAriaLabel="Deck mana"
            manaOptions={deckManaFilterOptions}
            manaValueFilterAriaLabel="Deck total mana"
            manaValueOptions={deckManaValueOptions}
            onClearManaColors={deckFilters.clearManaColors}
            onClearManaValues={deckFilters.clearManaValues}
            onClearRarities={deckFilters.clearRarities}
            onClearSetCodes={deckFilters.clearSetCodes}
            onCloseFilter={closeDeckFilter}
            onSearchQueryChange={updateDeckSearchQuery}
            onSetFilterQueryChange={deckFilters.setSetFilterQuery}
            onToggleExpandedSetGroup={toggleDeckExpandedSetGroup}
            onToggleFilter={toggleDeckFilter}
            onToggleManaColor={toggleDeckManaColor}
            onToggleManaValue={toggleDeckManaValue}
            onToggleRarity={toggleDeckRarity}
            onToggleSetCode={toggleDeckSetCode}
            onToggleSetGroup={toggleDeckSetGroup}
            rarityFilterAriaLabel="Deck rarity"
            rarityOptions={deckRarityOptions}
            resetAction={{
              ariaLabel: "Reset deck filters",
              className: "psl-deck-reset-action-field",
              disabled: !deckFiltersAreActive,
              label: "Reset",
              onClick: resetDeckFilters
            }}
            resultControls={
              <SourceResultControls
                currentPage={deckPagination.currentPage}
                firstPageLabel="First deck page"
                lastPageLabel="Last deck page"
                nextPageLabel="Next deck page"
                onOrderChange={updateDeckOrder}
                onPageChange={updateDeckPage}
                onPageSizeChange={updateDeckPageSize}
                order={deckOrder}
                orderAriaLabel="Order deck cards"
                pageNavLabel="Deck pages"
                pageSelectAriaLabel="Deck page"
                pageSize={deckPageSize}
                pageSizeAriaLabel="Deck cards per page"
                previousPageLabel="Previous deck page"
                rangeText={deckPagination.rangeText}
                totalCardCountText={totalCardCountLabel(filteredDeckCardTotal)}
                totalPages={deckPagination.totalPages}
              />
            }
            searchAriaLabel="Deck search"
            searchInputId="deck-card-search"
            searchPlaceholder="Search deck"
            searchQuery={deckSearchQuery}
            selectedManaColors={deckSelectedManaColors}
            selectedManaValues={deckSelectedManaValues}
            selectedRarities={deckSelectedRarities}
            selectedSetCodes={deckSelectedSetCodes}
            setFilterAriaLabel="Deck set"
            setFilterItems={deckSetFilterItems}
            setFilterQuery={deckSetFilterQuery}
            setSearchAriaLabel="Search deck sets"
          />
        </div>

        <div
          className={`psl-deck-builder-surface ${deckDropTargetClassName(activeDeckIdOrFallback)}`.trim()}
        >
          <VaultCardResultSurface
            beforeContent={
              <>
                {deckError ? <div className="notification is-warning is-light">{deckError}</div> : null}
                {deckSuccess ? (
                  <ToastNotification onDismiss={() => setDeckSuccess(null)} tone="success">
                    {deckSuccess}
                  </ToastNotification>
                ) : null}
                {activeDeckSummary?.hasCopyLimitWarnings ? (
                  <div className="notification is-warning is-light">
                    This deck exceeds the configured copy limit for at least one card.
                  </div>
                ) : null}
              </>
            }
            className="psl-vault-card-scroll-area psl-deck-card-scroll-area"
            fallback={
              isLoadingActiveDeck ? (
                <div className="psl-vault-empty-state psl-deck-empty-state">Loading deck.</div>
              ) : activeDeckStacks.length > 0 ? (
                <div className="psl-vault-empty-state psl-deck-empty-state">
                  No deck cards match this filter.
                </div>
              ) : (
                <div className="psl-vault-empty-state psl-deck-empty-state">
                  Empty deck
                </div>
              )
            }
            hasResults={
              !isLoadingActiveDeck &&
              activeDeckStacks.length > 0 &&
              paginatedDeckCardStacks.length > 0
            }
            items={paginatedDeckCardStacks}
            renderItem={(deckCardStack) => {
              const selectionId = deckCardSelectionKey(activeDeckIdOrFallback, deckCardStack.stackKey);
              return (
                <VaultSearchCardTile
                  card={deckCardStack.card}
                  isSelected={deckSelectedCardIds.includes(selectionId)}
                  key={`${activeDeckIdOrFallback}-${deckCardStack.stackKey}`}
                  isDraggable={true}
                  onDelete={() => deleteDeckCardStack(activeDeckIdOrFallback, deckCardStack.stackKey, selectionId)}
                  onDragEnd={() => finishDeckCardDrag([selectionId])}
                  onDragStart={(event) => startDeckCardDrag(event, selectionId, deckCardStack.card)}
                  onMouseDown={(event) => startDeckCardPointerDrag(event, selectionId)}
                  onSelect={setSelectedCard}
                  onSelectionChange={(isSelected) => toggleDeckCardSelection(selectionId, isSelected)}
                  selectionMode={deckSelectionMode}
                  stackCount={deckCardStack.quantity}
                />
              );
            }}
          />
        </div>
      </section>
    );
  }

  function paneShowsHomeSurface(pane: VaultPane): boolean {
    const module = paneModule(pane);
    return module === null || (module === "Deck" && deckPaneView === "home");
  }

  function renderPaneBody(pane: VaultPane): ReactNode {
    const module = paneModule(pane);
    if (module === null) {
      return renderPaneHome(pane);
    }

    if (module === "Deck") {
      return renderDeckModule(pane);
    }

    return renderSearchVaultModule(pane, module);
  }

  return (
    <section
      className="section psl-page-section psl-vault-page"
      onMouseUp={finishUnhandledPointerDrag}
    >
      <div aria-label="Workspace panes" className="psl-vault-mobile-pane-switcher" role="group">
        <button
          aria-controls="vault-workspace-pane"
          aria-label="Vault workspace"
          aria-pressed={mobilePane === "left"}
          className="button psl-vault-mobile-pane-button"
          onClick={() => setMobilePane("left")}
          type="button"
        >
          Vault
        </button>
        <button
          aria-controls="deck-builder-workspace-pane"
          aria-label="Deck Builder workspace"
          aria-pressed={mobilePane === "right"}
          className="button psl-vault-mobile-pane-button"
          onClick={() => setMobilePane("right")}
          type="button"
        >
          Deck Builder
        </button>
      </div>
      <div className="psl-vault-deck-workspace">
        <section
          aria-label="Left pane"
          className={`psl-vault-source-pane${mobilePane === "left" ? " psl-vault-mobile-pane-active" : ""}`}
          id="vault-workspace-pane"
        >
          <div className="psl-vault-source-workspace">
            <div
              className={`psl-vault-source-content${
                paneShowsHomeSurface("left") ? " psl-vault-source-content-home" : ""
              }`}
            >
              {renderPaneBody("left")}
            </div>
          </div>
        </section>

        <section
          aria-label="Right pane"
          className={`psl-deck-builder-pane${mobilePane === "right" ? " psl-vault-mobile-pane-active" : ""}`}
          id="deck-builder-workspace-pane"
        >
          <div className="psl-deck-builder-workspace">
            <div
              className={`psl-deck-builder-content${
                paneShowsHomeSurface("right") ? " psl-deck-builder-content-home" : ""
              }`}
            >
              {renderPaneBody("right")}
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
                onClick={closeCreateDeckDialog}
                type="button"
              >
                X
              </button>
            </div>
            <form className="psl-create-deck-form" onSubmit={createDeck}>
              <div className="field">
                <label className="label" htmlFor="new-deck-name">
                  Deck name
                </label>
                <div className="control">
                  <input
                    className="input"
                    id="new-deck-name"
                    onChange={(event) => setDeckNameDraft(event.target.value)}
                    type="text"
                    value={deckNameDraft}
                  />
                </div>
              </div>
              <div className="field">
                <label className="label" htmlFor="new-deck-size">
                  Deck size
                </label>
                {isSeasonWorkspace ? (
                  <p className="help">Season decks use the current season minimum-size rule.</p>
                ) : (
                  <div className="select psl-create-deck-size-select">
                    <select
                      id="new-deck-size"
                      onChange={(event) => setDeckSizeDraft(Number(event.target.value) as VaultDeckSize)}
                      value={deckSizeDraft}
                    >
                      {VAULT_DECK_SIZE_OPTIONS.map((deckSize) => (
                        <option key={deckSize} value={deckSize}>
                          {deckSize}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <button
                className="button psl-vault-action-button"
                onClick={closeCreateDeckDialog}
                type="button"
              >
                Cancel
              </button>
              <button
                className="button psl-vault-action-button"
                disabled={deckNameDraft.trim().length === 0}
                type="submit"
              >
                <Save aria-hidden="true" size={18} />
                <span>Save</span>
              </button>
            </form>
          </section>
        </div>
      ) : null}
      <VaultConfirmationDialog
        closeAriaLabel="Close delete deck confirmation"
        confirmLabel="Delete"
        headingId="delete-deck-dialog-heading"
        isOpen={isDeleteDeckDialogOpen}
        onCancel={closeDeleteDeckDialog}
        onConfirm={confirmDeleteDeck}
        title={deckPendingDelete ? `Delete ${deckPendingDelete.name}` : "Delete deck"}
      >
        <p>Are you sure you want to delete this deck?</p>
        <p>This removes the full deck and its current draft cards.</p>
      </VaultConfirmationDialog>
      <VaultConfirmationDialog
        closeAriaLabel="Close delete selected deck cards confirmation"
        confirmLabel="Delete"
        headingId="delete-selected-deck-cards-dialog-heading"
        isOpen={isDeleteSelectedDeckCardsDialogOpen}
        onCancel={closeDeleteSelectedDeckCardsDialog}
        onConfirm={deleteSelectedDeckCardStacks}
        title="Delete selected deck cards"
      >
        <p>Are you sure you want to delete the selected cards from this deck?</p>
        <p>This removes the selected deck stacks from the current draft.</p>
      </VaultConfirmationDialog>
      {selectedCard ? (
        <VaultCardDetailModal card={selectedCard} onClose={() => setSelectedCard(null)} />
      ) : null}
    </section>
  );
}

function VaultConfirmationDialog({
  children,
  closeAriaLabel,
  confirmLabel,
  headingId,
  isOpen,
  onCancel,
  onConfirm,
  title
}: {
  children: ReactNode;
  closeAriaLabel: string;
  confirmLabel: string;
  headingId: string;
  isOpen: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  title: string;
}) {
  if (!isOpen) {
    return null;
  }

  return (
    <ConfirmationDialog
      actions={
        <>
          <button
            className="button psl-vault-action-button"
            onClick={onCancel}
            type="button"
          >
            Cancel
          </button>
          <button
            className="button psl-vault-action-button"
            onClick={onConfirm}
            type="button"
          >
            <Trash2 aria-hidden="true" size={15} />
            <span>{confirmLabel}</span>
          </button>
        </>
      }
      closeAriaLabel={closeAriaLabel}
      headingId={headingId}
      isOpen={isOpen}
      onClose={onCancel}
      title={title}
    >
      {children}
    </ConfirmationDialog>
  );
}

function VaultSearchCardTile({
  card,
  isSelected,
  isDraggable = false,
  onDecreaseQuantity,
  onDragEnd,
  onDragStart,
  onDelete,
  onIncreaseQuantity,
  onMouseDown,
  onMouseUp,
  onSelectionChange,
  selectionMode,
  onSelect,
  selectedQuantity,
  stackCount
}: {
  card: VaultCardSummary;
  isSelected: boolean;
  isDraggable?: boolean;
  onDecreaseQuantity?: () => void;
  onDragEnd?: () => void;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
  onDelete?: () => void;
  onIncreaseQuantity?: () => void;
  onMouseDown?: (event: MouseEvent<HTMLElement>) => void;
  onMouseUp?: () => void;
  onSelectionChange: (isSelected: boolean) => void;
  onSelect: (card: VaultCardSummary) => void;
  selectedQuantity?: number;
  selectionMode: boolean;
  stackCount?: number;
}) {
  const [isActionOverlayVisible, setIsActionOverlayVisible] = useState(false);
  const [shownFaceIndex, setShownFaceIndex] = useState(0);
  const previewImageUrl = vaultCardFaceImageUri(card, 0);
  const canFlip = vaultCardFaceImageUri(card, 1) !== null;
  const isShowingBackFace = shownFaceIndex > 0;

  useEffect(() => {
    if (!previewImageUrl) {
      return;
    }

    const image = new Image();
    image.src = previewImageUrl;
  }, [previewImageUrl]);

  const tileClassName = [
    "psl-vault-search-card-tile",
    canFlip ? "psl-vault-search-card-tile-flippable" : null,
    isDraggable ? "psl-vault-search-card-tile-draggable" : null,
    selectionMode ? "psl-vault-search-card-tile-selection-mode" : null,
    isSelected ? "psl-vault-search-card-tile-selected" : null
  ]
    .filter(Boolean)
    .join(" ");

  function toggleFace() {
    setShownFaceIndex((current) => (current > 0 ? 0 : 1));
  }

  return (
    <article
      aria-label={card.name}
      className={tileClassName}
      draggable={isDraggable || undefined}
      onDragEnd={onDragEnd}
      onDragStart={onDragStart}
      onMouseEnter={() => setIsActionOverlayVisible(true)}
      onMouseLeave={() => setIsActionOverlayVisible(false)}
      onMouseDown={onMouseDown}
      onMouseUp={onMouseUp}
    >
      <div className="psl-vault-search-card-frame">
        <label className="psl-vault-card-selection-hotspot">
          <input
            aria-label={`Select ${card.name}`}
            checked={isSelected}
            className="psl-vault-card-select-checkbox"
            onChange={(event) => onSelectionChange(event.currentTarget.checked)}
            type="checkbox"
          />
        </label>
        <button
          aria-label={`View details for ${card.name}`}
          className="psl-vault-search-card-button"
          draggable={isDraggable || undefined}
          onDragEnd={onDragEnd}
          onDragStart={onDragStart}
          onMouseDown={onMouseDown}
          onMouseUp={onMouseUp}
          onClick={() => onSelect(card)}
          type="button"
        >
          <VaultCardImage card={card} className="psl-vault-search-card-image" faceIndex={shownFaceIndex} />
        </button>
        <VaultSelectedCardOverlay
          cardName={card.name}
          isVisible={isActionOverlayVisible}
          onDecreaseQuantity={onDecreaseQuantity}
          onDelete={isSelected ? onDelete : undefined}
          onIncreaseQuantity={onIncreaseQuantity}
          selectedQuantity={selectedQuantity}
          stackCount={stackCount}
        />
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

function VaultSelectedCardOverlay({
  cardName,
  isVisible,
  onDecreaseQuantity,
  onDelete,
  onIncreaseQuantity,
  selectedQuantity,
  stackCount
}: {
  cardName: string;
  isVisible: boolean;
  onDecreaseQuantity?: () => void;
  onDelete?: () => void;
  onIncreaseQuantity?: () => void;
  selectedQuantity?: number;
  stackCount?: number;
}) {
  const showSelectedQuantity = typeof selectedQuantity === "number" && selectedQuantity > 0;
  const showStackCount = !showSelectedQuantity && typeof stackCount === "number" && stackCount > 1;
  const stopOverlayDragStart = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const stopOverlayMouseEvent = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <>
      {isVisible && onDelete ? (
        <button
          aria-label={`Delete ${cardName}`}
          className="psl-profile-edit-button psl-vault-card-delete-button"
          draggable={false}
          onClick={(event) => {
            event.stopPropagation();
            onDelete();
          }}
          onDragStart={stopOverlayDragStart}
          onMouseDown={stopOverlayMouseEvent}
          onMouseUp={stopOverlayMouseEvent}
          type="button"
        >
          <VaultDeleteIcon />
        </button>
      ) : null}
      {showSelectedQuantity ? (
        <div className="psl-vault-card-quantity-controls">
          {isVisible ? (
            <button
              aria-label={`Remove one ${cardName}`}
              className="psl-profile-edit-button psl-vault-card-quantity-button"
              draggable={false}
              onClick={(event) => {
                event.stopPropagation();
                onDecreaseQuantity?.();
              }}
              onDragStart={stopOverlayDragStart}
              onMouseDown={stopOverlayMouseEvent}
              onMouseUp={stopOverlayMouseEvent}
              type="button"
            >
              <Minus aria-hidden="true" size={14} />
            </button>
          ) : null}
          <span
            aria-label={`${selectedQuantity} selected ${cardName} card${selectedQuantity === 1 ? "" : "s"}`}
            className="psl-deck-card-stack-count"
          >
            x{selectedQuantity}
          </span>
          {isVisible ? (
            <button
              aria-label={`Add one ${cardName}`}
              className="psl-profile-edit-button psl-vault-card-quantity-button"
              draggable={false}
              onClick={(event) => {
                event.stopPropagation();
                onIncreaseQuantity?.();
              }}
              onDragStart={stopOverlayDragStart}
              onMouseDown={stopOverlayMouseEvent}
              onMouseUp={stopOverlayMouseEvent}
              type="button"
            >
              <Plus aria-hidden="true" size={14} />
            </button>
          ) : null}
        </div>
      ) : showStackCount ? (
        <span
          aria-label={`${stackCount} cards in ${cardName} stack`}
          className="psl-deck-card-stack-count"
        >
          x{stackCount}
        </span>
      ) : null}
    </>
  );
}

function VaultModuleSwitchButtons({
  modules,
  onOpenModule
}: {
  modules: VaultModule[];
  onOpenModule: (module: VaultModule) => void;
}) {
  if (modules.length === 0) {
    return null;
  }

  return (
    <>
      {modules.map((module) => (
        <button
          className="button psl-vault-toolbar-button psl-vault-source-switch-button"
          key={module}
          onClick={() => onOpenModule(module)}
          type="button"
        >
          {module === "Search" ? (
            <Search aria-hidden="true" size={15} />
          ) : module === "Vault" ? (
            <Archive aria-hidden="true" size={15} />
          ) : (
            <WalletCards aria-hidden="true" size={15} />
          )}
          <span>{vaultModuleLabel(module)}</span>
        </button>
      ))}
    </>
  );
}

function VaultSelectionActions({
  allSelected,
  extraAction,
  onSelectAll,
  onSelectNone,
  selectAllLabel,
  selectNoneLabel
}: {
  allSelected: boolean;
  extraAction?: ReactNode;
  onSelectAll: () => void;
  onSelectNone: () => void;
  selectAllLabel: string;
  selectNoneLabel: string;
}) {
  return (
    <div className="psl-vault-selection-actions">
      <button
        aria-label={selectAllLabel}
        className="button psl-vault-toolbar-button psl-vault-selection-button"
        disabled={allSelected}
        onClick={onSelectAll}
        type="button"
      >
        <Check aria-hidden="true" size={14} />
        <span>All</span>
      </button>
      {extraAction}
      <button
        aria-label={selectNoneLabel}
        className="button psl-vault-toolbar-button psl-vault-selection-button"
        onClick={onSelectNone}
        type="button"
      >
        <X aria-hidden="true" size={14} />
        <span>None</span>
      </button>
    </div>
  );
}

type VaultManaFilterOption = (typeof VAULT_MANA_FILTERS)[number];
type VaultManaValueFilterOption = (typeof VAULT_MANA_VALUE_OPTIONS)[number];
type VaultRarityFilterOption = (typeof VAULT_RARITY_OPTIONS)[number];

function VaultCardFilterBar({
  emptyManaMessage,
  emptyManaValueMessage,
  emptyRarityMessage,
  expandedSetGroups,
  filterState,
  manaFilterAriaLabel,
  manaOptions,
  manaValueFilterAriaLabel,
  manaValueOptions,
  onClearManaColors,
  onClearManaValues,
  onClearRarities,
  onClearSetCodes,
  onCloseFilter,
  onSearchQueryChange,
  onSetFilterQueryChange,
  onToggleExpandedSetGroup,
  onToggleFilter,
  onToggleManaColor,
  onToggleManaValue,
  onToggleRarity,
  onToggleSetCode,
  onToggleSetGroup,
  rarityFilterAriaLabel,
  rarityOptions,
  resetAction,
  resultControls,
  searchAction,
  searchAriaLabel,
  searchInputId,
  searchPlaceholder,
  searchQuery,
  selectedManaColors,
  selectedManaValues,
  selectedRarities,
  selectedSetCodes,
  setFilterAriaLabel,
  setFilterItems,
  setFilterQuery,
  setListError,
  setSearchAriaLabel = "Search sets",
  totalManaSummaryOptionCount = VAULT_MANA_VALUE_OPTIONS.length
}: {
  emptyManaMessage?: string;
  emptyManaValueMessage?: string;
  emptyRarityMessage?: string;
  expandedSetGroups: string[];
  filterState: VaultFilterName;
  manaFilterAriaLabel?: string;
  manaOptions: readonly VaultManaFilterOption[];
  manaValueFilterAriaLabel?: string;
  manaValueOptions: readonly VaultManaValueFilterOption[];
  onClearManaColors: () => void;
  onClearManaValues: () => void;
  onClearRarities: () => void;
  onClearSetCodes: () => void;
  onCloseFilter: (filter: VaultFilterFacet) => void;
  onSearchQueryChange: (value: string) => void;
  onSetFilterQueryChange: (value: string) => void;
  onToggleExpandedSetGroup: (groupName: string) => void;
  onToggleFilter: (filter: VaultFilterFacet) => void;
  onToggleManaColor: (symbol: string) => void;
  onToggleManaValue: (manaValue: string) => void;
  onToggleRarity: (rarity: string) => void;
  onToggleSetCode: (setCode: string) => void;
  onToggleSetGroup: (sets: VaultSetSearchItem[]) => void;
  rarityFilterAriaLabel?: string;
  rarityOptions: readonly VaultRarityFilterOption[];
  resetAction: {
    ariaLabel?: string;
    className?: string;
    disabled: boolean;
    label: string;
    onClick: () => void;
  };
  resultControls: ReactNode;
  searchAction?: {
    disabled: boolean;
    label: string;
    onClick: () => void;
  };
  searchAriaLabel: string;
  searchInputId: string;
  searchPlaceholder: string;
  searchQuery: string;
  selectedManaColors: string[];
  selectedManaValues: string[];
  selectedRarities: string[];
  selectedSetCodes: string[];
  setFilterAriaLabel?: string;
  setFilterItems: VaultSetFilterItem[];
  setFilterQuery: string;
  setListError?: string | null;
  setSearchAriaLabel?: string;
  totalManaSummaryOptionCount?: number;
}) {
  return (
    <>
      <div className="field psl-vault-search-field">
        <div className="control has-icons-left">
          <input
            aria-label={searchAriaLabel}
            className="input"
            id={searchInputId}
            onChange={(event) => onSearchQueryChange(event.target.value)}
            placeholder={searchPlaceholder}
            type="search"
            value={searchQuery}
          />
          <span className="icon is-left">
            <Search aria-hidden="true" size={16} />
          </span>
        </div>
      </div>

      <VaultFilterDropdown
        ariaLabel={setFilterAriaLabel}
        className="psl-vault-set-filter"
        isOpen={filterState === "set"}
        label="Set"
        onClose={() => onCloseFilter("set")}
        onToggle={() => onToggleFilter("set")}
        summary={filterSummary("All", selectedSetCodes.length)}
      >
        <ClearSelectedOption disabled={selectedSetCodes.length === 0} onClear={onClearSetCodes} />
        <div className="control psl-set-filter-search">
          <input
            aria-label={setSearchAriaLabel}
            className="input"
            onChange={(event) => onSetFilterQueryChange(event.target.value)}
            placeholder="Search sets"
            type="search"
            value={setFilterQuery}
          />
        </div>
        <div className="psl-filter-option-list">
          {setFilterItems.length > 0 ? (
            setFilterItems.map((item) =>
              item.kind === "group" ? (
                <SetFilterGroup
                  expanded={expandedSetGroups.includes(item.groupName)}
                  groupName={item.groupName}
                  key={item.groupName}
                  onToggleExpanded={() => onToggleExpandedSetGroup(item.groupName)}
                  onToggleGroup={() => onToggleSetGroup(item.sets)}
                  onToggleSet={onToggleSetCode}
                  selectedSetCodes={selectedSetCodes}
                  sets={item.sets}
                />
              ) : (
                <SetFilterOption
                  key={item.set.id}
                  onToggle={() => onToggleSetCode(item.set.code)}
                  selected={selectedSetCodes.includes(item.set.code)}
                  set={item.set}
                />
              )
            )
          ) : (
            <p className="psl-filter-empty">No sets match.</p>
          )}
        </div>
        {setListError ? <p className="help is-warning">{setListError}</p> : null}
      </VaultFilterDropdown>

      <VaultFilterDropdown
        ariaLabel={manaFilterAriaLabel}
        className="psl-vault-mana-filter"
        isOpen={filterState === "mana"}
        label="Mana"
        onClose={() => onCloseFilter("mana")}
        onToggle={() => onToggleFilter("mana")}
        summary={filterSummary("Any", selectedManaColors.length)}
      >
        <ClearSelectedOption disabled={selectedManaColors.length === 0} onClear={onClearManaColors} />
        <div className="psl-filter-option-list psl-vault-mana-filter-list">
          {manaOptions.length > 0 ? (
            manaOptions.map((manaColor) => (
              <label className="psl-filter-option psl-vault-mana-filter-option" key={manaColor.symbol}>
                <input
                  checked={selectedManaColors.includes(manaColor.symbol)}
                  onChange={() => onToggleManaColor(manaColor.symbol)}
                  type="checkbox"
                />
                <span className="psl-vault-mana-choice">
                  <MagicSymbol className="psl-vault-filter-mana-symbol" symbolClass={manaColor.icon} />
                  <span>{manaColor.symbol}</span>
                </span>
              </label>
            ))
          ) : emptyManaMessage ? (
            <p className="psl-filter-empty">{emptyManaMessage}</p>
          ) : null}
        </div>
      </VaultFilterDropdown>

      <VaultFilterDropdown
        ariaLabel={rarityFilterAriaLabel}
        className="psl-vault-rarity-filter"
        isOpen={filterState === "rarity"}
        label="Rarity"
        onClose={() => onCloseFilter("rarity")}
        onToggle={() => onToggleFilter("rarity")}
        summary={filterSummary("Any", selectedRarities.length)}
      >
        <ClearSelectedOption disabled={selectedRarities.length === 0} onClear={onClearRarities} />
        <div className="psl-filter-option-list">
          {rarityOptions.length > 0 ? (
            rarityOptions.map((rarityOption) => (
              <label className="psl-filter-option" key={rarityOption.value}>
                <input
                  checked={selectedRarities.includes(rarityOption.value)}
                  onChange={() => onToggleRarity(rarityOption.value)}
                  type="checkbox"
                />
                <span aria-hidden="true" className={`psl-rarity-swatch psl-rarity-${rarityOption.value}`} />
                <span>{rarityOption.label}</span>
              </label>
            ))
          ) : emptyRarityMessage ? (
            <p className="psl-filter-empty">{emptyRarityMessage}</p>
          ) : null}
        </div>
      </VaultFilterDropdown>

      <VaultFilterDropdown
        ariaLabel={manaValueFilterAriaLabel}
        className="psl-vault-total-mana-filter"
        isOpen={filterState === "totalMana"}
        label="Total mana"
        onClose={() => onCloseFilter("totalMana")}
        onToggle={() => onToggleFilter("totalMana")}
        summary={filterSummary("Any", selectedManaValues.length, totalManaSummaryOptionCount, "All")}
      >
        <ClearSelectedOption disabled={selectedManaValues.length === 0} onClear={onClearManaValues} />
        <div className="psl-filter-option-list psl-mana-filter-list">
          {manaValueOptions.length > 0 ? (
            manaValueOptions.map((manaValue) => (
              <label className="psl-filter-option" key={manaValue}>
                <input
                  checked={selectedManaValues.includes(manaValue)}
                  onChange={() => onToggleManaValue(manaValue)}
                  type="checkbox"
                />
                <span>{manaValue}</span>
              </label>
            ))
          ) : emptyManaValueMessage ? (
            <p className="psl-filter-empty">{emptyManaValueMessage}</p>
          ) : null}
        </div>
      </VaultFilterDropdown>

      {searchAction ? (
        <div className="field psl-vault-search-action-field">
          <button
            className="button psl-vault-toolbar-button"
            disabled={searchAction.disabled}
            onClick={searchAction.onClick}
            type="button"
          >
            <Search aria-hidden="true" size={14} />
            <span>{searchAction.label}</span>
          </button>
        </div>
      ) : null}

      <div className={`field psl-vault-search-action-field ${resetAction.className ?? ""}`.trim()}>
        <button
          aria-label={resetAction.ariaLabel}
          className="button psl-vault-toolbar-button"
          disabled={resetAction.disabled}
          onClick={resetAction.onClick}
          type="button"
        >
          <RotateCcw aria-hidden="true" size={14} />
          <span>{resetAction.label}</span>
        </button>
      </div>

      {resultControls}
    </>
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

  return <img alt={card.name} className={className} draggable={false} loading="lazy" src={imageUrl} />;
}

function setSourceCardDragImage(event: DragEvent<HTMLElement>, card: VaultCardSummary) {
  if (typeof event.dataTransfer.setDragImage !== "function") {
    return;
  }

  const imageUrl = vaultCardFaceImageUri(card, 0);
  if (!imageUrl) {
    return;
  }

  const previewWidth = 72;
  const previewHeight = 101;
  const dragImageOffsetX = previewWidth / 2;
  const dragImageOffsetY = Math.round(previewHeight / 2);
  const renderedImage = event.currentTarget.querySelector<HTMLImageElement>(".psl-vault-search-card-image");
  const preview = document.createElement("canvas");
  preview.className = "psl-vault-drag-preview-card";
  preview.setAttribute("aria-hidden", "true");
  preview.width = previewWidth;
  preview.height = previewHeight;
  Object.assign(preview.style, {
    borderRadius: "6px",
    boxShadow: "0 0.55rem 1rem rgba(0, 0, 0, 0.42)",
    height: `${previewHeight}px`,
    left: `${Math.max(0, event.clientX - dragImageOffsetX)}px`,
    pointerEvents: "none",
    position: "fixed",
    top: `${Math.max(0, event.clientY - dragImageOffsetY)}px`,
    width: `${previewWidth}px`,
    zIndex: "2147483647"
  });

  const context = preview.getContext("2d");
  if (!context) {
    return;
  }

  context.fillStyle = "#111827";
  context.fillRect(0, 0, previewWidth, previewHeight);
  if (renderedImage) {
    try {
      context.drawImage(renderedImage, 0, 0, previewWidth, previewHeight);
    } catch {
      // ponytail: drawn fallback is still better than browser default full-tile ghost if image decode lags.
    }
  }
  context.strokeStyle = "rgba(214, 168, 73, 0.82)";
  context.lineWidth = 2;
  context.strokeRect(1, 1, previewWidth - 2, previewHeight - 2);

  document.body.appendChild(preview);
  event.dataTransfer.setDragImage(preview, dragImageOffsetX, dragImageOffsetY);
  window.setTimeout(() => {
    preview.remove();
  }, 250);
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
    <MagicSymbol
      className="psl-vault-transform-symbol"
      symbolClass={isShowingBackFace ? "ms-untap" : "ms-tap"}
      variant="glyph"
    />
  );
}

function VaultDeleteIcon() {
  return <MagicSymbol className="psl-vault-delete-symbol" symbolClass="ms-x" variant="glyph" />;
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
  firstPageLabel = "First source page",
  lastPageLabel = "Last source page",
  nextPageLabel = "Next source page",
  onOrderChange,
  onPageChange,
  onPageSizeChange,
  order,
  orderAriaLabel = "Order source cards",
  pageNavLabel = "Vault source pages",
  pageSelectAriaLabel = "Vault source page",
  pageSize,
  pageSizeAriaLabel = "Cards per page",
  previousPageLabel = "Previous source page",
  rangeText,
  totalCardCountText,
  totalPages
}: {
  currentPage: number;
  firstPageLabel?: string;
  lastPageLabel?: string;
  nextPageLabel?: string;
  onOrderChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  order: VaultCardOrder;
  orderAriaLabel?: string;
  pageNavLabel?: string;
  pageSelectAriaLabel?: string;
  pageSize: number;
  pageSizeAriaLabel?: string;
  previousPageLabel?: string;
  rangeText: string;
  totalCardCountText?: string;
  totalPages: number;
}) {
  return (
    <div className="psl-vault-source-result-controls">
      <div className="psl-vault-source-control-side psl-vault-source-control-left">
        <label className="psl-vault-inline-select-label">
          <span>Display</span>
          <select
            aria-label={pageSizeAriaLabel}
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
        {totalCardCountText ? <span className="psl-vault-source-total">{totalCardCountText}</span> : null}
      </div>

      <nav aria-label={pageNavLabel} className="psl-vault-source-pagination">
        <button
          aria-label={firstPageLabel}
          className="button psl-vault-page-button"
          disabled={currentPage <= 1}
          onClick={() => onPageChange(1)}
          type="button"
        >
          &lt;&lt;
        </button>
        <button
          aria-label={previousPageLabel}
          className="button psl-vault-page-button"
          disabled={currentPage <= 1}
          onClick={() => onPageChange(currentPage - 1)}
          type="button"
        >
          &lt;
        </button>
        <label className="psl-vault-inline-select-label psl-vault-page-select-label">
          <select
            aria-label={pageSelectAriaLabel}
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
          aria-label={nextPageLabel}
          className="button psl-vault-page-button"
          disabled={currentPage >= totalPages}
          onClick={() => onPageChange(currentPage + 1)}
          type="button"
        >
          &gt;
        </button>
        <button
          aria-label={lastPageLabel}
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
            aria-label={orderAriaLabel}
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
  deckCards: VaultCardSummary[],
  facet: VaultFilterFacet,
  filters: VaultCardFilters
): VaultCardSummary[] {
  return deckCards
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
    filters.manaColors.length === 0 ||
    filters.manaColors.some((manaColor) => cardMatchesManaColor(card, manaColor));
  const rarityMatches =
    normalizedRarities.length === 0 || normalizedRarities.includes(card.rarity.toLowerCase());
  const totalManaMatches =
    filters.manaValues.length === 0 ||
    filters.manaValues.some((manaValue) => cardMatchesManaValue(card, manaValue));

  return queryMatches && setMatches && manaMatches && rarityMatches && totalManaMatches;
}

function cardMatchesManaColor(card: VaultCardSummary, manaColor: string): boolean {
  return manaColor === "C" ? card.colors.length === 0 : card.colors.includes(manaColor);
}

function cardMatchesManaValue(card: VaultCardSummary, manaValue: string): boolean {
  const numericManaValue = Number.parseInt(card.manaValue, 10);
  if (manaValue === "10+") {
    return Number.isFinite(numericManaValue) && numericManaValue >= 10;
  }
  return card.manaValue === manaValue;
}

function orderVaultCards<TCard extends VaultCardSummary>(cards: TCard[], order: VaultCardOrder): TCard[] {
  return [...cards].sort((firstCard, secondCard) => compareVaultCards(firstCard, secondCard, order));
}

function deckCardStackKey(card: VaultCardSummary): string {
  return normalizeCardName(card.name);
}

function normalizeCardName(value: string): string {
  return value.trim().toLowerCase();
}

function deckCardStackFromGroup(group: {
  representativeCard: DeckCardSummary;
  totalQuantity: number;
  uncoveredQuantity: number;
  hasOwnershipWarning: boolean;
  excessQuantity: number;
  hasCopyLimitWarning: boolean;
  name: string;
}): DeckCardStack {
  return {
    card: vaultCardFromDeckCardSummary(group.representativeCard),
    excessQuantity: group.excessQuantity,
    hasCopyLimitWarning: group.hasCopyLimitWarning,
    hasOwnershipWarning: group.hasOwnershipWarning,
    quantity: group.totalQuantity,
    stackKey: normalizeCardName(group.name),
    uncoveredQuantity: group.uncoveredQuantity
  };
}

function orderDeckCardStacks(deckCardStacks: DeckCardStack[], order: VaultCardOrder): DeckCardStack[] {
  return [...deckCardStacks].sort((firstDeckCardStack, secondDeckCardStack) =>
    compareVaultCards(firstDeckCardStack.card, secondDeckCardStack.card, order)
  );
}

function deckCardTotal(deckCards: DeckCard[]): number {
  return deckCards.length;
}

function vaultDeckTotalCardCount(deck: VaultDeck): number {
  if (deck.cards.length > 0 || deck.isLoaded) {
    return deckCardTotal(deck.cards);
  }

  return deckCardTotal(deck.savedCards);
}

function totalCardCountLabel(totalCardCount: number): string {
  return `${totalCardCount} total card${totalCardCount === 1 ? "" : "s"}`;
}

function repeatSelectedCard<TCard>(card: TCard, quantity: number): TCard[] {
  return Array.from({ length: normalizeSelectedCardQuantity(quantity) }, () => card);
}

function normalizeSelectedCardQuantity(quantity: number | undefined, maxQuantity?: number): number {
  const normalizedQuantity =
    typeof quantity === "number" && Number.isFinite(quantity) ? Math.max(1, Math.floor(quantity)) : 1;
  if (typeof maxQuantity !== "number") {
    return normalizedQuantity;
  }

  return Math.min(normalizedQuantity, Math.max(1, Math.floor(maxQuantity)));
}

function syncSelectedCardQuantities(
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

function deckCardSummaryFromVaultCard(card: VaultCardSummary): DeckCardSummary {
  return {
    id: card.cardId,
    name: card.name,
    set: {
      code: card.setCode.toLowerCase(),
      id: `deck-set-${card.setCode.toLowerCase()}`,
      name: card.setName,
      releasedAt: null
    },
    collectorNumber: card.collectorNumber,
    rarity: card.rarity.toLowerCase(),
    manaCost: card.manaCost || null,
    cmc: Number.isFinite(Number.parseInt(card.manaValue, 10))
      ? Number.parseInt(card.manaValue, 10)
      : null,
    typeLine: card.typeLine || null,
    oracleText: card.oracleText,
    imageUris: card.imageUris
  };
}

function vaultCardFromDeckCardSummary(card: DeckCardSummary): VaultCardSummary {
  return {
    cardId: card.id,
    collectorNumber: card.collectorNumber,
    colors: colorsFromManaCost(card.manaCost),
    finishes: [],
    imageUris: card.imageUris,
    keywords: [],
    layout: null,
    manaCost: card.manaCost ?? "",
    manaValue: card.cmc === null ? "" : String(card.cmc),
    name: card.name,
    oracleText: card.oracleText,
    power: null,
    rarity: card.rarity ? formatDisplayLabel(card.rarity) : "Unknown",
    setCode: card.set.code.toUpperCase(),
    setName: card.set.name,
    toughness: null,
    typeLine: card.typeLine ?? ""
  };
}

function deckDraftCardFromDeckCard(card: DeckCard): DeckDraftCard {
  return {
    card: deckCardSummaryFromVaultCard(card.card),
    selectedCardId: card.selectedCardId
  };
}

function deckCardFromDraftCard(card: DeckDraftCard): DeckCard {
  return {
    card: vaultCardFromDeckCardSummary(card.card),
    selectedCardId: card.selectedCardId
  };
}

function cloneDeckCards(cards: DeckCard[]): DeckCard[] {
  return cards.map((card) => ({ ...card }));
}

function removeOneDeckCardPerStack(cards: DeckCard[], stackKeys: string[]): DeckCard[] {
  const remainingRemovals = new Map<string, number>();
  for (const stackKey of stackKeys) {
    remainingRemovals.set(stackKey, (remainingRemovals.get(stackKey) ?? 0) + 1);
  }

  return cards.filter((card) => {
    const stackKey = deckCardStackKey(card.card);
    const remainingRemovalCount = remainingRemovals.get(stackKey) ?? 0;
    if (remainingRemovalCount <= 0) {
      return true;
    }

    remainingRemovals.set(stackKey, remainingRemovalCount - 1);
    return false;
  });
}

function deckCardsMatch(firstCards: DeckCard[], secondCards: DeckCard[]): boolean {
  if (firstCards.length !== secondCards.length) {
    return false;
  }

  return firstCards.every((card, index) => {
    const comparisonCard = secondCards[index];
    return (
      comparisonCard?.card.cardId === card.card.cardId &&
      comparisonCard.selectedCardId === card.selectedCardId
    );
  });
}

function buildOwnedQuantityByCardIdMap(cards: OwnedVaultCard[]): Map<string, number> {
  const quantities = new Map<string, number>();
  for (const card of cards) {
    quantities.set(card.cardId, card.quantity);
  }
  return quantities;
}

function mergeProfileDeckSummaries(currentDecks: VaultDeck[], summaries: ProfileDeckSummary[]): VaultDeck[] {
  const mergedDecks = summaries.map((summary) => {
    const existingDeck = currentDecks.find((deck) => deck.deckId === summary.id);
    return {
      ...profileVaultDeckFromSummary(summary),
      cards: existingDeck ? cloneDeckCards(existingDeck.cards) : [],
      savedCards: existingDeck ? cloneDeckCards(existingDeck.savedCards) : [],
      isLoaded: existingDeck?.isLoaded ?? false
    };
  });
  const mergedDeckIds = new Set(mergedDecks.map((deck) => deck.deckId));
  return [...mergedDecks, ...currentDecks.filter((deck) => !mergedDeckIds.has(deck.deckId))];
}

function mergeSeasonDeckSummaries(currentDecks: VaultDeck[], summaries: SeasonDeckSummary[]): VaultDeck[] {
  const mergedDecks = summaries.map((summary) => {
    const existingDeck = currentDecks.find((deck) => deck.deckId === summary.id);
    return {
      ...seasonVaultDeckFromSummary(summary),
      cards: existingDeck ? cloneDeckCards(existingDeck.cards) : [],
      savedCards: existingDeck ? cloneDeckCards(existingDeck.savedCards) : [],
      isLoaded: existingDeck?.isLoaded ?? false
    };
  });
  const mergedDeckIds = new Set(mergedDecks.map((deck) => deck.deckId));
  return [...mergedDecks, ...currentDecks.filter((deck) => !mergedDeckIds.has(deck.deckId))];
}

function profileVaultDeckFromSummary(summary: ProfileDeckSummary): VaultDeck {
  return {
    cards: [],
    deckId: summary.id,
    deckSize: summary.minimumLegalCardCount,
    isLoaded: false,
    maxCopiesPerCard: null,
    name: summary.name,
    ownerUserId: null,
    savedCards: [],
    updatedAt: summary.updatedAt
  };
}

function profileVaultDeckFromDetail(currentDeck: VaultDeck, detail: ProfileDeckDetail): VaultDeck {
  const cards = profileDeckDraftFromDetail(detail).map(deckCardFromDraftCard);
  return {
    ...currentDeck,
    cards: cloneDeckCards(cards),
    deckSize: detail.minimumLegalCardCount,
    isLoaded: true,
    name: detail.name,
    savedCards: cloneDeckCards(cards),
    updatedAt: detail.updatedAt
  };
}

function seasonVaultDeckFromSummary(summary: SeasonDeckSummary): VaultDeck {
  return {
    cards: [],
    deckId: summary.id,
    deckSize: summary.minimumLegalCardCount,
    isLoaded: false,
    maxCopiesPerCard: summary.maxCopiesPerCard,
    name: summary.name,
    ownerUserId: summary.ownerUserId,
    savedCards: [],
    updatedAt: summary.updatedAt
  };
}

function seasonVaultDeckFromDetail(currentDeck: VaultDeck, detail: SeasonDeckDetail): VaultDeck {
  const cards = seasonDeckDraftFromDetail(detail).map(deckCardFromDraftCard);
  return {
    ...currentDeck,
    cards: cloneDeckCards(cards),
    deckSize: detail.minimumLegalCardCount,
    isLoaded: true,
    maxCopiesPerCard: detail.maxCopiesPerCard,
    name: detail.name,
    ownerUserId: detail.ownerUserId,
    savedCards: cloneDeckCards(cards),
    updatedAt: detail.updatedAt
  };
}

function addCardsToOwnedVault(ownedCards: OwnedVaultCard[], cardsToAdd: VaultCardSummary[]): OwnedVaultCard[] {
  const nextOwnedCards = [...ownedCards];
  for (const card of cardsToAdd) {
    const existingIndex = nextOwnedCards.findIndex((ownedCard) => ownedCard.cardId === card.cardId);
    if (existingIndex >= 0) {
      const existingOwnedCard = nextOwnedCards[existingIndex];
      nextOwnedCards[existingIndex] = {
        ...existingOwnedCard,
        personalQuantity: existingOwnedCard.personalQuantity + 1,
        quantity: existingOwnedCard.quantity + 1
      };
      continue;
    }

    nextOwnedCards.push(createOwnedVaultCard(card));
  }

  return nextOwnedCards;
}

function createOwnedVaultCard(card: VaultCardSummary): OwnedVaultCard {
  return {
    ...card,
    ownershipId: `draft-${card.cardId}`,
    personalQuantity: 1,
    seasonFloorQuantity: 0,
    quantity: 1
  };
}

function ownedVaultCardFromProfileVaultEntry(entry: ProfileVaultEntry): OwnedVaultCard {
  return {
    cardId: entry.card.id,
    collectorNumber: entry.card.collectorNumber,
    colors: colorsFromManaCost(entry.card.manaCost),
    finishes: [],
    imageUris: entry.card.imageUris,
    keywords: [],
    layout: null,
    manaCost: entry.card.manaCost ?? "",
    manaValue: entry.card.cmc ?? "",
    name: entry.card.name,
    oracleText: entry.card.oracleText,
    ownershipId: entry.id,
    personalQuantity: entry.personalQuantity,
    power: null,
    quantity: entry.totalQuantity,
    rarity: entry.card.rarity ? formatDisplayLabel(entry.card.rarity) : "Unknown",
    seasonFloorQuantity: entry.seasonFloorQuantity,
    setCode: entry.card.set.code.toUpperCase(),
    setName: entry.card.set.name,
    toughness: null,
    typeLine: entry.card.typeLine ?? ""
  };
}

function ownedVaultCardFromSeasonCardPoolEntry(entry: CardPoolEntry): OwnedVaultCard {
  return {
    cardId: entry.card.id,
    collectorNumber: entry.card.collectorNumber,
    colors: colorsFromManaCost(entry.card.manaCost),
    finishes: [formatDisplayLabel(entry.finish)],
    imageUris: entry.card.imageUris,
    keywords: [],
    layout: null,
    manaCost: entry.card.manaCost ?? "",
    manaValue: entry.card.cmc ?? "",
    name: entry.card.name,
    oracleText: entry.card.oracleText,
    ownershipId: entry.id,
    personalQuantity: entry.quantity,
    power: null,
    quantity: entry.quantity,
    rarity: entry.card.rarity ? formatDisplayLabel(entry.card.rarity) : "Unknown",
    seasonFloorQuantity: 0,
    setCode: entry.card.set.code.toUpperCase(),
    setName: entry.card.set.name,
    toughness: null,
    typeLine: entry.card.typeLine ?? ""
  };
}

async function loadAllSeasonVaultEntries(seasonId: string, ownerUserId: string): Promise<CardPoolEntry[]> {
  const allEntries: CardPoolEntry[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const pool = await loadCardPool({ limit: 200, offset, ownerUserId, seasonId });
    allEntries.push(...pool.items);
    hasMore = pool.pagination.hasMore;
    offset += pool.pagination.limit;
  }

  return allEntries;
}

function profileVaultSaveItems(ownedCards: OwnedVaultCard[]) {
  return [...ownedCards]
    .sort((firstCard, secondCard) => compareCardNames(firstCard, secondCard))
    .map((ownedCard) => ({
      cardPrintingId: ownedCard.cardId,
      personalQuantity: ownedCard.personalQuantity
    }));
}

function profileVaultDraftIsDirty(savedOwnedCards: OwnedVaultCard[], draftOwnedCards: OwnedVaultCard[]): boolean {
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

function colorsFromManaCost(manaCost: string | null): string[] {
  if (!manaCost) {
    return [];
  }

  return ["W", "U", "B", "R", "G"].filter((symbol) => manaCost.includes(`{${symbol}}`));
}

function safeVaultPersistenceError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }

  return fallback;
}

function safeDeckPersistenceError(error: unknown, fallback: string): string {
  return safeVaultPersistenceError(error, fallback);
}

function compareVaultCards(
  firstCard: VaultCardSummary,
  secondCard: VaultCardSummary,
  order: VaultCardOrder
): number {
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

function paginateDeckCardStacks(
  deckCardStacks: DeckCardStack[],
  pagination: { endIndex: number; startIndex: number }
): DeckCardStack[] {
  return deckCardStacks.slice(pagination.startIndex, pagination.endIndex);
}

function vaultNumericSelectWidth(maxValue: number) {
  const digitCount = String(maxValue).length;
  return `${Math.max(4.2, digitCount * 0.65 + 2.25).toFixed(2)}rem`;
}

function updateSelectionIds(selectionIds: string[], selectionId: string, isSelected: boolean): string[] {
  if (isSelected) {
    return selectionIds.includes(selectionId) ? selectionIds : [...selectionIds, selectionId];
  }

  return selectionIds.filter((currentSelectionId) => currentSelectionId !== selectionId);
}

function removeQuantityKeys(quantities: Record<string, number>, selectionIds: string[]): Record<string, number> {
  const nextQuantities = { ...quantities };
  for (const selectionId of selectionIds) {
    delete nextQuantities[selectionId];
  }
  return nextQuantities;
}

function sourceCardSelectionKey(card: VaultCardSummary): string {
  return `source:${card.cardId}:${card.setCode}:${card.collectorNumber}:${normalizeCardName(card.name)}`;
}

function vaultCardSelectionKey(card: OwnedVaultCard): string {
  return `vault:${card.ownershipId}`;
}

function deckCardSelectionKey(deckId: string, stackKey: string): string {
  return `deck:${deckId}:${stackKey}`;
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
