import {
  Archive,
  Download,
  Search,
  Trash2,
  Upload,
  WalletCards
} from "lucide-react";
import type {
  CSSProperties,
  ChangeEvent,
  Dispatch,
  DragEvent,
  MouseEvent,
  ReactNode,
  SetStateAction
} from "react";

import { ToastNotification, type ToastTone } from "../../components/ToastNotification";
import { ActiveDeckHeader, type DeckNameDraft } from "./ActiveDeckHeader";
import { ActiveDeckList } from "./ActiveDeckList";
import { CollectionSetsPanel } from "./CollectionSetsPanel";
import { DeckAnalyticsPanel } from "./DeckAnalyticsPanel";
import { DeckLibraryPanel } from "./DeckLibraryPanel";
import {
  LibraryDensityToggle,
  LibraryViewToggle,
  type LibraryDensity,
  type LibraryView
} from "./LibraryPrimitives";
import { countLabel } from "../../app/formatCount";
import {
  SourceResultControls,
  boldCounts,
  formatDisplayLabel,
  isUnownedVaultCard,
  sourceCardSelectionKey,
  vaultCardSelectionKey,
  vaultCardSelectionLimit,
  vaultPagination,
  vaultRangeOfTotal,
  vaultSearchPagination,
  VaultCardFilterBar,
  VaultPaneTabs,
  VaultSearchCardTile,
  VaultSelectionBar,
  type VaultPaneTab
} from "./VaultCardPresentation";
import { VaultCardResultSurface } from "./VaultCardResultSurface";
import { VaultCardColumnChooser, VaultCardTable, type VaultCardColumnChoice } from "./VaultCardTable";
import type { DeckDraftSummary } from "../decks/deckDrafts";
import type { VaultCardFilterState } from "./useVaultCardFilters";
import {
  VAULT_MANA_FILTERS,
  VAULT_MANA_VALUE_OPTIONS,
  VAULT_OWNED_CARD_ORDER_OPTIONS,
  VAULT_RARITY_OPTIONS,
  type DeckCardStack,
  type DeckPaneView,
  type OwnedVaultCard,
  type VaultCardFilters,
  type VaultCardOrder,
  type VaultCardSummary,
  type VaultDeck,
  type VaultFilterFacet,
  type VaultFilterName,
  type VaultModule,
  type VaultModuleOption,
  type VaultPane,
  type VaultPaneModuleId,
  type VaultSetFilterItem,
  type VaultSetSearchItem
} from "./vaultDeckBuilderTypes";

// The pane tab and pane names (#674, #682); messages keep naming the Season Pool as before.
export function vaultModuleLabel(module: VaultModule, isSeasonWorkspace = false): string {
  switch (module) {
    case "Search":
      return "Card search";
    case "Vault":
      return isSeasonWorkspace ? "Season pool" : "Vault";
    case "Deck":
      return isSeasonWorkspace ? "Season decks" : "Decks";
  }
}

export function vaultPaneHomeLabel(pane: VaultPane): string {
  return pane === "left" ? "Left home" : "Right home";
}

export function otherVaultPane(pane: VaultPane): VaultPane {
  return pane === "left" ? "right" : "left";
}

// A drag or pointer event on the pane's tab row (#682).
function isOnPaneTabs(event: DragEvent<HTMLElement> | MouseEvent<HTMLElement>): boolean {
  return event.target instanceof Element && event.target.closest(".psl-vault-pane-tabs") !== null;
}

type StateSetter<T> = Dispatch<SetStateAction<T>>;
type SourceModule = Extract<VaultModule, "Search" | "Vault">;
type VaultPagination = ReturnType<typeof vaultPagination>;
type SearchPaginationState = ReturnType<typeof vaultSearchPagination>;

export interface VaultWorkspaceRendererModel {
  activeDeck: VaultDeck | null;
  // Why the open deck's saved cards are old, if they are: a Weekly Add save (#534) or a refused save (#810).
  activeDeckChange: string | undefined;
  activeDeckIdOrFallback: string;
  activeDeckStacks: DeckCardStack[];
  activeDeckSummary: DeckDraftSummary | null;
  activeDeckTotalCardCount: number;
  // What a drop does, for the selection bar's Add buttons (#935); each answers how many copies it added.
  addSourceCardsToDeck: (deckId: string, selectionIds: string[], module: SourceModule | null) => number;
  addSourceCardsToVault: (selectionIds: string[], pane: VaultPane) => number;
  adjustSourceCardQuantity: (
    module: VaultModule,
    selectionId: string,
    delta: number,
    maxQuantity?: number
  ) => void;
  allVisibleDeckCardsSelected: boolean;
  allVisibleVaultCardsSelected: boolean;
  availableModulesForPaneHome: (pane: VaultPane) => VaultModuleOption[];
  paneTabs: (pane: VaultPane) => VaultPaneTab[];
  vaultColumnChoice: VaultCardColumnChoice;
  /** Opens the export dialog for a library deck (#674). */
  openDeckExportFor: (deckToExport: VaultDeck) => void;
  clearModuleManaColors: (module: SourceModule) => void;
  clearModuleManaValues: (module: SourceModule) => void;
  clearModuleRarities: (module: SourceModule) => void;
  clearModuleSetCodes: (module: SourceModule) => void;
  closeDeckFilter: (filter: VaultFilterFacet) => void;
  closeModuleFilter: (module: SourceModule, filter: VaultFilterFacet) => void;
  deckCardSelectionKey: (deckId: string, stackKey: string) => string;
  deckDropTargetClassName: (deckId: string) => string;
  deckError: string | null;
  deckExpandedSetGroups: string[];
  deckFilters: VaultCardFilterState<VaultCardOrder>;
  deckFiltersAreActive: boolean;
  deckIsDirty: boolean;
  deckManaFilterOptions: (typeof VAULT_MANA_FILTERS)[number][];
  deckManaValueOptions: (typeof VAULT_MANA_VALUE_OPTIONS)[number][];
  deckOrder: VaultCardOrder;
  deckPageSize: number;
  deckPagination: VaultPagination;
  deckPaneView: DeckPaneView;
  /** Renaming a deck (#466): the library's Rename, and the open deck's name edited in its header. */
  deckRename: {
    /** The open deck's name being typed in its header. */
    activeDeckDraft: DeckNameDraft | null;
    cancel: () => void;
    change: (name: string) => void;
    start: (deck: VaultDeck, inHeader: boolean) => void;
    submit: () => void;
  };
  deckRarityOptions: (typeof VAULT_RARITY_OPTIONS)[number][];
  deckSearchQuery: string;
  deckSelectedCardIds: string[];
  deckSelectedManaColors: string[];
  deckSelectedManaValues: string[];
  deckSelectedRarities: string[];
  deckSelectedSetCodes: string[];
  deckSelectionMode: boolean;
  deckSetFilterItems: VaultSetFilterItem[];
  // Each module's sets before the set search, for the set chips' names.
  setCatalogs: Record<VaultModule, VaultSetSearchItem[]>;
  deckSetFilterQuery: string;
  deckSuccess: string | null;
  decks: VaultDeck[];
  deleteDeckCardStack: (deckId: string, stackKey: string, selectionId: string) => void;
  deleteSelectedVaultCards: () => void;
  deleteVaultCard: (ownershipId: string) => void;
  discardDeckDraft: () => void;
  dropSourceCardsIntoDeck: (event: DragEvent<HTMLElement>, deckId: string) => void;
  dropSourceCardsIntoVault: (event: DragEvent<HTMLElement>, pane: VaultPane) => void;
  enterDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  enterVaultDropTarget: (event: DragEvent<HTMLElement>, pane: VaultPane) => void;
  filteredDeckCardTotal: number;
  finishDeckCardDrag: (fallbackSelectionIds?: string[]) => void;
  finishSourceCardDrag: (fallbackModule?: SourceModule | null, fallbackSelectionIds?: string[]) => void;
  handleCopyDeck: (deckToCopy: VaultDeck) => void;
  handleExportDeck: () => void;
  handleSaveDeck: () => void;
  handleSaveVault: () => void;
  isCopyingDeck: boolean;
  isDeletingDeck: boolean;
  isExportingDeck: boolean;
  isLoadingActiveDeck: boolean;
  isLoadingDecks: boolean;
  isLoadingProfileVault: boolean;
  isSavingDeck: boolean;
  isSavingProfileVault: boolean;
  isSearchingSourceCards: boolean;
  // The season is archived, so its decks open and export but never change (#914).
  isSeasonLocked: boolean;
  isSeasonWorkspace: boolean;
  seasonId: string | null;
  libraryDensity: LibraryDensity;
  setLibraryDensity: (density: LibraryDensity) => void;
  vaultCardView: LibraryView;
  setVaultCardView: (view: LibraryView) => void;
  deckLibraryView: LibraryView;
  setDeckLibraryView: (view: LibraryView) => void;
  deckLibraryDensity: LibraryDensity;
  setDeckLibraryDensity: (density: LibraryDensity) => void;
  deckCardView: LibraryView;
  setDeckCardView: (view: LibraryView) => void;
  leaveDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  leaveVaultDropTarget: (event: DragEvent<HTMLElement>, pane: VaultPane) => void;
  openCreateDeckDialog: () => void;
  openDeck: (deckId: string) => void;
  openDeckFilter: VaultFilterName;
  /** Opens the gallery a deck's cover is chosen from (#467). */
  openDeckCoverDialog: (deckToCover: VaultDeck) => void;
  /** Opens the export dialog for the open deck (#274). */
  openDeckExport: () => void;
  openDeleteDeckDialog: (deckToDelete: VaultDeck) => void;
  openDeleteSelectedDeckCardsDialog: () => void;
  openImportWizard: () => void;
  openPaneModule: (pane: VaultPane, module: VaultPaneModuleId) => void;
  // The deck open in the other pane, the Add button's deck (#935), with why it refuses cards, as a drop is refused.
  otherPaneDeck: (pane: VaultPane) => { name: string; refusal: () => string | null } | null;
  // The page's toast, on screen whichever pane shows, for what an Add added or why it was refused (#935).
  notify: (message: string, tone: ToastTone) => void;
  // The Vault takes cards only once loaded (#627).
  isWorkspaceVaultLoaded: boolean;
  /** Opens the export dialog for the Vault or Season Pool (#274). */
  openSourceExport: () => void;
  ownedCards: OwnedVaultCard[];
  paginatedDeckCardStacks: DeckCardStack[];
  paginatedSearchCards: VaultCardSummary[];
  // The Vault or Season Pool page: owned cards, plus unowned ones while they show.
  paginatedVaultCards: OwnedVaultCard[];
  paneModule: (pane: VaultPane) => VaultModule | null;
  profileVaultError: string | null;
  vaultNotice: string | null;
  setVaultNotice: StateSetter<string | null>;
  releaseSourceCardsIntoDeck: (event: MouseEvent<HTMLElement>, deckId: string) => void;
  releaseSourceCardsIntoVault: (event: MouseEvent<HTMLElement>, pane: VaultPane) => void;
  reloadActiveDeck: () => void;
  // Reads the saved Vault again after a failed read.
  reloadProfileVault: () => void;
  resetDeckFilters: () => void;
  resetModuleFilters: (module: SourceModule) => void;
  searchModuleCards: (module: SourceModule) => void;
  searchQuery: string;
  selectAllVisibleDeckCards: () => void;
  startDeckCardDrag: (event: DragEvent<HTMLElement>, selectionId: string, card: VaultCardSummary) => void;
  startDeckCardPointerDrag: (event: MouseEvent<HTMLElement>, selectionId: string) => void;
  startSourceCardDrag: (
    event: DragEvent<HTMLElement>,
    selectionId: string,
    card: VaultCardSummary,
    module: SourceModule
  ) => void;
  startSourceCardPointerDrag: (
    event: MouseEvent<HTMLElement>,
    selectionId: string,
    module: SourceModule
  ) => void;
  // More Season Pool toolbar controls: the Weekly Add on /vault (#471).
  sourceActions?: ReactNode;
  toggleDeckCardSelection: (selectionId: string, isSelected: boolean) => void;
  toggleDeckExpandedSetGroup: (groupKey: string) => void;
  toggleDeckFilter: (filter: VaultFilterFacet) => void;
  toggleDeckManaColor: (symbol: string) => void;
  toggleDeckManaValue: (manaValue: string) => void;
  toggleDeckRarity: (rarity: string) => void;
  toggleDeckSetCode: (setCode: string) => void;
  toggleDeckSetGroup: (sets: VaultSetSearchItem[]) => void;
  toggleModuleExpandedSetGroup: (module: SourceModule, groupKey: string) => void;
  toggleModuleFilter: (module: SourceModule, filter: VaultFilterFacet) => void;
  toggleModuleManaColor: (module: SourceModule, symbol: string) => void;
  toggleModuleManaValue: (module: SourceModule, manaValue: string) => void;
  toggleModuleRarity: (module: SourceModule, rarity: string) => void;
  toggleModuleSetCode: (module: SourceModule, setCode: string) => void;
  toggleModuleSetGroup: (module: SourceModule, sets: VaultSetSearchItem[]) => void;
  toggleSearchCardSelection: (selectionId: string, isSelected: boolean) => void;
  toggleVaultCardSelection: (selectionId: string, isSelected: boolean) => void;
  updateDeckOrder: (event: ChangeEvent<HTMLSelectElement>) => void;
  updateDeckPage: (page: number) => void;
  updateDeckPageSize: (event: ChangeEvent<HTMLSelectElement>) => void;
  updateDeckSearchQuery: (value: string) => void;
  updateModuleOrder: (module: SourceModule, order: VaultCardOrder) => void;
  updateModulePage: (module: SourceModule, page: number) => void;
  updateModulePageSize: (module: SourceModule, event: ChangeEvent<HTMLSelectElement>) => void;
  updateModuleSearchQuery: (module: SourceModule, value: string) => void;
  updateModuleSetFilterQuery: (module: SourceModule, value: string) => void;
  vaultFiltersAreActive: boolean;
  vaultIsDirty: boolean;
  vaultPaginationState: VaultPagination;
  vaultSelectionMode: boolean;
  vaultSetFilterItems: VaultSetFilterItem[];
  searchExpandedSetGroups: string[];
  searchOpenFilter: VaultFilterName;
  searchOrder: VaultCardOrder;
  searchPageSize: number;
  searchPagination: SearchPaginationState;
  searchSelectedCardIds: string[];
  searchSelectedManaColors: string[];
  searchSelectedManaValues: string[];
  searchSelectedRarities: string[];
  searchSelectedSetCodes: string[];
  searchSetFilterItems: VaultSetFilterItem[];
  searchSetFilterQuery: string;
  searchFiltersAreActive: boolean;
  searchSelectionMode: boolean;
  allVisibleSearchCardsSelected: boolean;
  selectAllVisibleSearchCards: () => void;
  selectAllVisibleVaultCards: () => void;
  // ‹ Decks: back to the deck library.
  showDeckLibrary: () => void;
  setDeckSelectedCardIds: StateSetter<string[]>;
  // Opens a card in the in-page pop-up, never its own window (#523).
  inspectCard: (card: VaultCardSummary) => void;
  setDeckSuccess: StateSetter<string | null>;
  setListError: string | null;
  setSearchSelectedCardIds: StateSetter<string[]>;
  setVaultSelectedCardIds: StateSetter<string[]>;
  selectedSourceCardQuantity: (
    module: VaultModule,
    selectionId: string,
    maxQuantity?: number
  ) => number;
  sourceSearchError: string | null;
  submittedSearchFilters: VaultCardFilters | null;
  vaultSearchQuery: string;
  vaultExpandedSetGroups: string[];
  vaultOpenFilter: VaultFilterName;
  vaultOrder: VaultCardOrder;
  vaultPageSize: number;
  vaultSelectedCardIds: string[];
  vaultSelectedManaColors: string[];
  vaultSelectedManaValues: string[];
  vaultSelectedRarities: string[];
  vaultSelectedSetCodes: string[];
  vaultSetFilterQuery: string;
  vaultDropTargetClassName: (pane: VaultPane) => string;
  // "X / Y owned" while unowned cards show, then the filtered owned printings and copies.
  vaultTotalsText: string;
  showUnownedCards: boolean;
  setShowUnownedCards: (show: boolean) => void;
  // Season Pool only (#469); always false in the profile Vault.
  hideLands: boolean;
  updateHideLands: (hide: boolean) => void;
  // Why unowned cards are not showing yet (no set chosen, loading, or a load error).
  unownedCardsStatus: string | null;
}

export function createVaultWorkspaceRenderers(model: VaultWorkspaceRendererModel) {
  const { activeDeck, activeDeckChange, activeDeckIdOrFallback, activeDeckStacks, activeDeckSummary, activeDeckTotalCardCount, adjustSourceCardQuantity, allVisibleDeckCardsSelected, allVisibleVaultCardsSelected, availableModulesForPaneHome, paneTabs, vaultColumnChoice, openDeckExportFor, clearModuleManaColors, clearModuleManaValues, clearModuleRarities, clearModuleSetCodes, closeDeckFilter, closeModuleFilter, deckCardSelectionKey, deckDropTargetClassName, deckError, deckExpandedSetGroups, deckFilters, deckFiltersAreActive, deckIsDirty, deckManaFilterOptions, deckManaValueOptions, deckOrder, deckPageSize, deckPagination, deckPaneView, deckRarityOptions, deckRename, deckSearchQuery, deckSelectedCardIds, deckSelectedManaColors, deckSelectedManaValues, deckSelectedRarities, deckSelectedSetCodes, deckSelectionMode, deckSetFilterItems, deckSetFilterQuery, deckSuccess, decks, deleteDeckCardStack, deleteSelectedVaultCards, deleteVaultCard, discardDeckDraft, dropSourceCardsIntoDeck, dropSourceCardsIntoVault, enterDeckDropTarget, enterVaultDropTarget, filteredDeckCardTotal, finishDeckCardDrag, finishSourceCardDrag, handleCopyDeck, handleExportDeck, handleSaveDeck, handleSaveVault, isCopyingDeck, isDeletingDeck, isExportingDeck, isLoadingActiveDeck, isLoadingDecks, isLoadingProfileVault, isSavingDeck, isSavingProfileVault, isSearchingSourceCards, isSeasonLocked, isSeasonWorkspace, libraryDensity, setLibraryDensity, vaultCardView, setVaultCardView, deckLibraryView, setDeckLibraryView, deckLibraryDensity, setDeckLibraryDensity, deckCardView, setDeckCardView, leaveDeckDropTarget, leaveVaultDropTarget, openCreateDeckDialog, openDeck, openDeckCoverDialog, openDeckExport, openDeckFilter, openDeleteDeckDialog, openDeleteSelectedDeckCardsDialog, openImportWizard, openPaneModule, openSourceExport, ownedCards, paginatedDeckCardStacks, paginatedSearchCards, paginatedVaultCards, paneModule, profileVaultError, vaultNotice, setVaultNotice, releaseSourceCardsIntoDeck, releaseSourceCardsIntoVault, reloadActiveDeck, reloadProfileVault, resetDeckFilters, resetModuleFilters, searchModuleCards, searchQuery, selectAllVisibleDeckCards, startDeckCardDrag, startDeckCardPointerDrag, startSourceCardDrag, startSourceCardPointerDrag, toggleDeckCardSelection, toggleDeckExpandedSetGroup, toggleDeckFilter, toggleDeckManaColor, toggleDeckManaValue, toggleDeckRarity, toggleDeckSetCode, toggleDeckSetGroup, toggleModuleExpandedSetGroup, toggleModuleFilter, toggleModuleManaColor, toggleModuleManaValue, toggleModuleRarity, toggleModuleSetCode, toggleModuleSetGroup, toggleSearchCardSelection, toggleVaultCardSelection, updateDeckOrder, updateDeckPage, updateDeckPageSize, updateDeckSearchQuery, updateModuleOrder, updateModulePage, updateModulePageSize, updateModuleSearchQuery, updateModuleSetFilterQuery, vaultFiltersAreActive, vaultIsDirty, vaultPaginationState, vaultSelectionMode, vaultSetFilterItems, setCatalogs,
    searchExpandedSetGroups, searchOpenFilter, searchOrder, searchPageSize, searchPagination,
    searchSelectedCardIds, searchSelectedManaColors, searchSelectedManaValues, searchSelectedRarities,
    searchSelectedSetCodes, searchSetFilterItems, searchSetFilterQuery, searchFiltersAreActive,
    searchSelectionMode,
    allVisibleSearchCardsSelected, selectAllVisibleSearchCards, selectAllVisibleVaultCards,
    showDeckLibrary, setDeckSelectedCardIds, setDeckSuccess, setListError, setSearchSelectedCardIds,
    inspectCard, setVaultSelectedCardIds, selectedSourceCardQuantity, sourceSearchError,
    submittedSearchFilters, vaultSearchQuery,
    vaultExpandedSetGroups, vaultOpenFilter, vaultOrder, vaultPageSize, vaultSelectedCardIds,
    vaultSelectedManaColors, vaultSelectedManaValues, vaultSelectedRarities, vaultSelectedSetCodes,
    vaultSetFilterQuery, vaultDropTargetClassName, vaultTotalsText, showUnownedCards, setShowUnownedCards,
    hideLands, updateHideLands, unownedCardsStatus, sourceActions,
    addSourceCardsToDeck, addSourceCardsToVault, otherPaneDeck, notify, isWorkspaceVaultLoaded } = model;

  // The pane's tabs (#674); its own Vault tab takes dropped cards, as the Vault tile does.
  function renderPaneTabs(pane: VaultPane): ReactNode {
    return (
      <VaultPaneTabs
        dropTarget={{
          className: vaultDropTargetClassName(pane),
          onDragEnter: (event) => enterVaultDropTarget(event, pane),
          onDragLeave: (event) => leaveVaultDropTarget(event, pane),
          onDragOver: (event) => enterVaultDropTarget(event, pane),
          onDrop: (event) => dropSourceCardsIntoVault(event, pane),
          onMouseUp: (event) => releaseSourceCardsIntoVault(event, pane)
        }}
        onOpenModule={(nextModule) => openPaneModule(pane, nextModule)}
        tabs={paneTabs(pane)}
      />
    );
  }

  // The tab row, with the view toggles at its right end.
  function renderPaneHead(pane: VaultPane, tools: ReactNode): ReactNode {
    return (
      <div className="psl-vault-pane-head">
        {renderPaneTabs(pane)}
        <div aria-label="Library toolbar" className="psl-vault-pane-head-tools" role="toolbar">
          {tools}
        </div>
      </div>
    );
  }

  // An empty pane shows the module tiles (#674).
  function renderPaneHome(pane: VaultPane): ReactNode {
    const availableModules = availableModulesForPaneHome(pane);

    return (
      <section className="psl-source-home-surface" aria-label={`${pane} module home`}>
        <div
          className="psl-source-home-grid"
          style={{ "--psl-source-home-columns": availableModules.length } as CSSProperties}
        >
          {availableModules.map(({ detail, id, label, module }) => {
            // Only this workspace's own Vault takes cards dropped on its card.
            const isVaultCard = id === "Vault";
            return (
              <button
                aria-label={`Open ${pane} ${label}${detail ? `: ${detail}` : ""}`}
                className={[
                  "psl-source-home-card",
                  isVaultCard ? vaultDropTargetClassName(pane) : null
                ]
                  .filter(Boolean)
                  .join(" ")}
                key={`${pane}-${id}`}
                onDragEnter={isVaultCard ? (event) => enterVaultDropTarget(event, pane) : undefined}
                onDragLeave={isVaultCard ? (event) => leaveVaultDropTarget(event, pane) : undefined}
                onDragOver={isVaultCard ? (event) => enterVaultDropTarget(event, pane) : undefined}
                onDrop={isVaultCard ? (event) => dropSourceCardsIntoVault(event, pane) : undefined}
                onMouseUp={isVaultCard ? (event) => releaseSourceCardsIntoVault(event, pane) : undefined}
                onClick={() => openPaneModule(pane, id)}
                type="button"
              >
                {module === "Search" ? (
                  <Search aria-hidden="true" className="psl-vault-icon" size={24} />
                ) : module === "Vault" ? (
                  <Archive aria-hidden="true" className="psl-vault-icon" size={24} />
                ) : (
                  <WalletCards aria-hidden="true" className="psl-vault-icon" size={24} />
                )}
                {detail ? (
                  <span className="psl-source-home-card-text">
                    <span>{label}</span>
                    <span className="psl-source-home-card-detail">{detail}</span>
                  </span>
                ) : (
                  <span>{label}</span>
                )}
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  function renderSearchVaultModule(pane: VaultPane, module: Extract<VaultModule, "Search" | "Vault">): ReactNode {
    const isSearchModule = module === "Search";
    // What messages call this list, as before the tabs' sentence-case names (#674).
    const sourceNoun = isSearchModule ? "Card Search" : isSeasonWorkspace ? "Season Pool" : "Vault";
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
    const selectedCopies = selectedCardIds.reduce(
      (total, selectionId) => total + selectedSourceCardQuantity(module, selectionId),
      0
    );
    const deckTarget = otherPaneDeck(pane);
    // A deck named Vault is "deck: Vault", so its Add and Add to Vault keep their own names, each its visible text.
    const deckTargetLabel =
      deckTarget && deckTarget.name.replace(/\s+/g, "").toLowerCase() === "vault"
        ? `deck: ${deckTarget.name}`
        : deckTarget?.name;

    // A refused Add keeps the selection; both outcomes show in the page's toast, since a phone hides the deck (#935).
    function addSelectionToDeck(deckLabel: string, refusal: string | null) {
      if (refusal) {
        notify(refusal, "warning");
        return;
      }
      const added = addSourceCardsToDeck(activeDeckIdOrFallback, selectedCardIds, module);
      if (added > 0) {
        notify(`Added ${countLabel(added, "card")} to ${deckLabel}.`, "success");
      }
    }

    function addSelectionToVault() {
      // The Vault the other pane shows, or else this pane's, as the pane's Vault tab takes a drop.
      const vaultPane = paneModule(otherVaultPane(pane)) === "Vault" ? otherVaultPane(pane) : pane;
      const added = addSourceCardsToVault(selectedCardIds, vaultPane);
      if (added > 0) {
        notify(`Added ${countLabel(added, "card")} to the Vault.`, "success");
      }
    }
    // Card Search keeps the grid; #89 adds table view to Vault and Season Pool only.
    const showVaultCardTable = !isSearchModule && vaultCardView === "table";
    const cardScrollAreaClassName = [
      `psl-vault-card-scroll-area psl-vault-card-scroll-area-${module.toLowerCase()}`,
      `psl-vault-card-density-${libraryDensity}`
    ].join(" ");

    return (
      <section
        className="psl-vault-module-panel"
        id={sourcePanelId}
        onDragEnter={!isSearchModule ? (event) => enterVaultDropTarget(event, pane) : undefined}
        onDragLeave={!isSearchModule ? (event) => leaveVaultDropTarget(event, pane) : undefined}
        onDragOver={!isSearchModule ? (event) => enterVaultDropTarget(event, pane) : undefined}
        onDrop={!isSearchModule ? (event) => dropSourceCardsIntoVault(event, pane) : undefined}
        onMouseUp={!isSearchModule ? (event) => releaseSourceCardsIntoVault(event, pane) : undefined}
        onMouseUpCapture={!isSearchModule ? (event) => releaseSourceCardsIntoVault(event, pane) : undefined}
      >
        <div className={`psl-vault-search-panel psl-vault-pane-rows ${isSearchModule ? "psl-source-search-panel" : "psl-deck-search-panel"}`}>
          {renderPaneHead(
            pane,
            <>
              {/* Card Search keeps the grid; #89 adds table view to Vault and Season Pool only. */}
              {!isSearchModule ? (
                <LibraryViewToggle ariaLabel={`${sourceNoun} card view`} onChange={setVaultCardView} value={vaultCardView} />
              ) : null}
              {/* Density only sizes grid tiles, so a table has Columns in its place and five tabs fit (AID-705). */}
              {showVaultCardTable ? (
                <VaultCardColumnChooser columnChoice={vaultColumnChoice} />
              ) : (
                <LibraryDensityToggle onChange={setLibraryDensity} value={libraryDensity} />
              )}
            </>
          )}

          {!isSearchModule ? (
            // The view's actions in one row (#674). The Season Pool has no Save, Import or Delete.
            <div aria-label={`${sourceNoun} actions`} className="psl-vault-context-row" role="group">
              <label className="checkbox psl-vault-unowned-toggle">
                <input
                  checked={showUnownedCards}
                  className="psl-checkbox"
                  onChange={(event) => setShowUnownedCards(event.currentTarget.checked)}
                  type="checkbox"
                />
                Show unowned cards
              </label>
              {isSeasonWorkspace ? (
                <label className="checkbox psl-vault-hide-lands-toggle">
                  <input
                    checked={hideLands}
                    className="psl-checkbox"
                    onChange={(event) => updateHideLands(event.currentTarget.checked)}
                    type="checkbox"
                  />
                  Hide lands
                </label>
              ) : vaultIsDirty ? (
                <span className="psl-vault-chip">Unsaved changes</span>
              ) : null}
              <span className="psl-vault-row-spacer" />
              {sourceActions}
              {!isSeasonWorkspace ? (
                <button className="button is-small" onClick={openImportWizard} type="button">
                  <Upload aria-hidden="true" className="psl-vault-icon" size={15} />
                  <span>Import</span>
                </button>
              ) : null}
              <button className="button is-small" onClick={openSourceExport} type="button">
                <Download aria-hidden="true" className="psl-vault-icon" size={15} />
                <span>Export</span>
              </button>
              {!isSeasonWorkspace ? (
                <button
                  className="button is-primary is-small"
                  disabled={!vaultIsDirty || isSavingProfileVault}
                  onClick={handleSaveVault}
                  type="button"
                >
                  {isSavingProfileVault ? "Saving Vault" : "Save Vault"}
                </button>
              ) : null}
            </div>
          ) : null}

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
            onToggleExpandedSetGroup={(groupKey) => toggleModuleExpandedSetGroup(module, groupKey)}
            onToggleFilter={(filter) => toggleModuleFilter(module, filter)}
            onToggleManaColor={(symbol) => toggleModuleManaColor(module, symbol)}
            onToggleManaValue={(manaValue) => toggleModuleManaValue(module, manaValue)}
            onToggleRarity={(rarity) => toggleModuleRarity(module, rarity)}
            onToggleSetCode={(setCode) => toggleModuleSetCode(module, setCode)}
            onToggleSetGroup={(sets) => toggleModuleSetGroup(module, sets)}
            paneLayout
            rarityOptions={VAULT_RARITY_OPTIONS}
            resetAction={{
              disabled: !filtersAreActive,
              label: "Clear all",
              onClick: () => resetModuleFilters(module)
            }}
            resultControls={
              <SourceResultControls
                currentPage={pagination.currentPage}
                layout="bar"
                onOrderChange={(event) => updateModuleOrder(module, event.target.value as VaultCardOrder)}
                onPageChange={(nextPage) => updateModulePage(module, nextPage)}
                onPageSizeChange={(event) => updateModulePageSize(module, event)}
                order={order}
                orderOptions={isSearchModule ? undefined : VAULT_OWNED_CARD_ORDER_OPTIONS}
                pageNavLabel={isSeasonWorkspace ? "Season Pool source pages" : undefined}
                pageSelectAriaLabel={isSeasonWorkspace ? "Season Pool source page" : undefined}
                pageSize={pageSize}
                // The mockup's counts (#788): Card search and the Season Pool "1–100 of 237", the Vault its printings
                // and copies.
                rangeText={boldCounts(
                  isSearchModule
                    ? vaultRangeOfTotal(pagination)
                    : isSeasonWorkspace
                      ? `${vaultRangeOfTotal(pagination)}${hideLands ? " · lands hidden" : ""}`
                      : vaultTotalsText
                )}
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
            searchPlaceholder={isSearchModule ? "Search all cards" : `Search ${sourceNoun}`}
            searchQuery={isSearchModule ? searchQuery : vaultSearchQuery}
            selectedManaColors={selectedManaColors}
            selectedManaValues={selectedManaValues}
            selectedRarities={selectedRarities}
            selectedSetCodes={selectedSetCodes}
            setCatalog={setCatalogs[module]}
            setFilterItems={setFilterItems}
            setFilterQuery={setFilterQuery}
            setListError={isSearchModule ? setListError : null}
          />
          {selectedCardIds.length > 0 ? (
            <VaultSelectionBar
              allSelected={allVisibleCardsSelected}
              bulkAction={
                <>
                  {/* Adds what a drop adds, with a tap or a key: a phone shows one pane, so never the deck (#935). */}
                  {deckTarget && deckTargetLabel ? (
                    <button
                      className="psl-vault-selection-link psl-vault-selection-add"
                      onClick={() => addSelectionToDeck(deckTargetLabel, deckTarget.refusal())}
                      title={`Add to ${deckTargetLabel}`}
                      type="button"
                    >
                      {`Add to ${deckTargetLabel}`}
                    </button>
                  ) : null}
                  {isSearchModule ? (
                    <button
                      className="psl-vault-selection-link"
                      disabled={!isWorkspaceVaultLoaded}
                      onClick={addSelectionToVault}
                      type="button"
                    >
                      Add to Vault
                    </button>
                  ) : null}
                  {!isSearchModule && !isSeasonWorkspace ? (
                    <button
                      aria-label="Bulk delete selected Vault cards"
                      className="psl-vault-selection-link psl-vault-selection-danger"
                      disabled={isSavingProfileVault}
                      onClick={deleteSelectedVaultCards}
                      type="button"
                    >
                      <Trash2 aria-hidden="true" className="psl-vault-icon" size={14} />
                      <span>Delete selected</span>
                    </button>
                  ) : null}
                </>
              }
              copies={selectedCopies}
              count={selectedCardIds.length}
              hint={
                isSearchModule
                  ? "Add, or drag onto a deck or the Vault tab"
                  : deckTarget
                    ? "Add, or drag onto a deck"
                    : "Open a deck to add, or drag onto one"
              }
              onSelectAll={isSearchModule ? selectAllVisibleSearchCards : selectAllVisibleVaultCards}
              onSelectNone={isSearchModule ? () => setSearchSelectedCardIds([]) : () => setVaultSelectedCardIds([])}
              selectAllLabel="Select all source cards"
              selectNoneLabel="Select none source cards"
            />
          ) : null}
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
              className={cardScrollAreaClassName}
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
              renderItem={(card: VaultCardSummary) => {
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
                    onSelect={inspectCard}
                    onSelectionChange={(isSelected) => toggleSearchCardSelection(selectionId, isSelected)}
                    selectedQuantity={
                      selectedCardIds.includes(selectionId)
                        ? selectedSourceCardQuantity("Search", selectionId)
                        : undefined
                    }
                    selectionMode={selectionMode}
                    showActions
                  />
                );
              }}
            />
          ) : (
            <VaultCardResultSurface
              beforeContent={
                <>
                  {vaultNotice ? (
                    <ToastNotification onDismiss={() => setVaultNotice(null)}>{vaultNotice}</ToastNotification>
                  ) : null}
                  {unownedCardsStatus ? <p className="psl-vault-unowned-status">{unownedCardsStatus}</p> : null}
                </>
              }
              className={cardScrollAreaClassName}
              fallback={
                isLoadingProfileVault ? (
                  <p className="psl-vault-empty-state">{`Loading ${sourceNoun}.`}</p>
                ) : profileVaultError ? (
                  <p className="psl-vault-empty-state">{profileVaultError}</p>
                ) : ownedCards.length > 0 || showUnownedCards ? (
                  <p className="psl-vault-empty-state">{`No ${sourceNoun} cards match this search.`}</p>
                ) : (
                  <div className="psl-vault-empty-state">
                    <p>{`Your ${sourceNoun} is empty.`}</p>
                    {/* Import fills the profile Vault only, not a Season Pool (#701). */}
                    {!isSeasonWorkspace ? (
                      <button className="button psl-vault-action-button" onClick={openImportWizard} type="button">
                        Import cards
                      </button>
                    ) : null}
                  </div>
                )
              }
              hasResults={!isLoadingProfileVault && profileVaultError === null && paginatedVaultCards.length > 0}
              items={paginatedVaultCards}
              renderResults={
                showVaultCardTable
                  ? (cards) => (
                      <VaultCardTable
                        ariaLabel={`${sourceNoun} cards`}
                        cards={cards}
                        columnChoice={vaultColumnChoice}
                        isSelected={(card) => selectedCardIds.includes(vaultCardSelectionKey(card))}
                        onAdjustQuantity={(card, delta) =>
                          adjustSourceCardQuantity("Vault", vaultCardSelectionKey(card), delta, vaultCardSelectionLimit(card))
                        }
                        onDelete={isSeasonWorkspace ? undefined : (card) => deleteVaultCard(card.ownershipId)}
                        onDragEnd={(card) => finishSourceCardDrag("Vault", [vaultCardSelectionKey(card)])}
                        onDragStart={(event, card) =>
                          startSourceCardDrag(event, vaultCardSelectionKey(card), card, "Vault")
                        }
                        onMouseDown={(event, card) =>
                          startSourceCardPointerDrag(event, vaultCardSelectionKey(card), "Vault")
                        }
                        onOrderChange={(nextOrder) => updateModuleOrder("Vault", nextOrder)}
                        onSelect={inspectCard}
                        onSelectionChange={(card, isSelected) =>
                          toggleVaultCardSelection(vaultCardSelectionKey(card), isSelected)
                        }
                        order={vaultOrder}
                        selectedQuantity={(card) =>
                          selectedSourceCardQuantity("Vault", vaultCardSelectionKey(card), vaultCardSelectionLimit(card))
                        }
                      />
                    )
                  : undefined
              }
              renderItem={(ownedCard: OwnedVaultCard) => {
                if (isUnownedVaultCard(ownedCard)) {
                  // Unowned printings only open their pop-up: no selection, drag, or delete. They keep the row under
                  // the card, rarity and set and number, as the owned ones beside them (#788 item 17).
                  return (
                    <VaultSearchCardTile
                      card={ownedCard}
                      isSelected={false}
                      isUnowned
                      key={ownedCard.ownershipId}
                      onSelect={inspectCard}
                      onSelectionChange={() => undefined}
                      selectionMode={selectionMode}
                      showActions
                    />
                  );
                }
                const selectionId = vaultCardSelectionKey(ownedCard);
                return (
                  <VaultSearchCardTile
                    card={ownedCard}
                    finishLabel={formatDisplayLabel(ownedCard.finish)}
                    isSelected={selectedCardIds.includes(selectionId)}
                    isDraggable={true}
                    isIncluded={ownedCard.isIncluded}
                    key={ownedCard.ownershipId}
                    onDecreaseQuantity={() =>
                      adjustSourceCardQuantity("Vault", selectionId, -1, vaultCardSelectionLimit(ownedCard))
                    }
                    onDelete={isSeasonWorkspace ? undefined : () => deleteVaultCard(ownedCard.ownershipId)}
                    onDragEnd={() => finishSourceCardDrag("Vault", [selectionId])}
                    onDragStart={(event) => startSourceCardDrag(event, selectionId, ownedCard, "Vault")}
                    onIncreaseQuantity={() =>
                      adjustSourceCardQuantity("Vault", selectionId, 1, vaultCardSelectionLimit(ownedCard))
                    }
                    onMouseDown={(event) => startSourceCardPointerDrag(event, selectionId, "Vault")}
                    onSelect={inspectCard}
                    onSelectionChange={(isSelected) => toggleVaultCardSelection(selectionId, isSelected)}
                    selectedQuantity={
                      selectedCardIds.includes(selectionId)
                        ? selectedSourceCardQuantity("Vault", selectionId, vaultCardSelectionLimit(ownedCard))
                        : undefined
                    }
                    selectionMode={selectionMode}
                    showActions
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
    const homeLabel = vaultModuleLabel("Deck", isSeasonWorkspace);
    const stackSelectionId = (stack: DeckCardStack) => deckCardSelectionKey(activeDeckIdOrFallback, stack.stackKey);
    // A Collection's cards are its sets' saved Vault cards (#283): shown, filtered and exported, never edited here.
    const isCollection = activeDeck?.isCollection ?? false;
    // So are an archived season's decks' cards, and any while the season isn't read yet (#914).
    const isReadOnly = isCollection || isSeasonLocked;

    if (deckPaneView === "home") {
      return (
        <DeckLibraryPanel
          deckDropTargetClassName={deckDropTargetClassName}
          deckError={deckError}
          deckSuccess={deckSuccess}
          decks={decks}
          dropSourceCardsIntoDeck={dropSourceCardsIntoDeck}
          enterDeckDropTarget={enterDeckDropTarget}
          handleCopyDeck={handleCopyDeck}
          isCopyingDeck={isCopyingDeck}
          libraryDensity={deckLibraryDensity}
          libraryView={deckLibraryView}
          onLibraryDensityChange={setDeckLibraryDensity}
          onLibraryViewChange={setDeckLibraryView}
          isDeletingDeck={isDeletingDeck}
          isLoadingDecks={isLoadingDecks}
          isSeasonLocked={isSeasonLocked}
          isSeasonWorkspace={isSeasonWorkspace}
          leaveDeckDropTarget={leaveDeckDropTarget}
          openCreateDeckDialog={openCreateDeckDialog}
          openDeck={openDeck}
          openDeckCoverDialog={openDeckCoverDialog}
          openDeckExport={openDeckExportFor}
          openDeleteDeckDialog={openDeleteDeckDialog}
          openRenameDeckDialog={(deck) => deckRename.start(deck, false)}
          paneTabs={renderPaneTabs(pane)}
          releaseSourceCardsIntoDeck={releaseSourceCardsIntoDeck}
          setDeckSuccess={setDeckSuccess}
        />
      );
    }

    return (
      <section
        aria-label={activeDeck?.name ?? "Deck"}
        // A Collection takes no dropped cards; a drop on it is refused with a message (addCardsToDeck).
        className={["psl-vault-module-panel", isReadOnly ? null : deckDropTargetClassName(activeDeckIdOrFallback)]
          .filter(Boolean)
          .join(" ")}
        id="deck-builder-panel"
        // The pane's tabs sit inside the deck but are their own targets: a card let go there, even one the Vault tab
        // refuses, is not the deck's (#682), so over any tab the deck stops looking like the drop target (#797). A
        // dragover carries no relatedTarget, so the leave check lets it go.
        onDragEnter={(event) => isOnPaneTabs(event) || enterDeckDropTarget(event, activeDeckIdOrFallback)}
        onDragLeave={(event) => leaveDeckDropTarget(event, activeDeckIdOrFallback)}
        onDragOver={(event) =>
          isOnPaneTabs(event)
            ? leaveDeckDropTarget(event, activeDeckIdOrFallback)
            : enterDeckDropTarget(event, activeDeckIdOrFallback)
        }
        onDrop={(event) => isOnPaneTabs(event) || dropSourceCardsIntoDeck(event, activeDeckIdOrFallback)}
        onMouseUp={(event) => isOnPaneTabs(event) || releaseSourceCardsIntoDeck(event, activeDeckIdOrFallback)}
        onMouseUpCapture={(event) => isOnPaneTabs(event) || releaseSourceCardsIntoDeck(event, activeDeckIdOrFallback)}
        role="region"
      >
        <div className="psl-vault-search-panel psl-vault-pane-rows psl-deck-search-panel">
          {renderPaneHead(
            pane,
            <LibraryViewToggle alternateView="list" ariaLabel="Deck card view" onChange={setDeckCardView} value={deckCardView} />
          )}
          <ActiveDeckHeader
            deck={
              activeDeck
                ? {
                    cardCount: activeDeckTotalCardCount,
                    minimumCardCount: activeDeck.deckSize,
                    name: activeDeck.name
                  }
                : null
            }
            deckId={activeDeckIdOrFallback}
            deckOptions={decks.map((deck) => ({ id: deck.deckId, name: deck.name }))}
            hasCopyLimitWarning={activeDeckSummary?.hasCopyLimitWarnings ?? false}
            hasOwnershipWarning={activeDeckSummary?.hasOwnershipWarnings ?? false}
            homeLabel={homeLabel}
            isCopying={isCopyingDeck}
            isDeleting={isDeletingDeck}
            ownershipCheckStatus={activeDeckSummary?.ownershipCheckStatus ?? null}
            isDirty={deckIsDirty}
            isExporting={isExportingDeck}
            isSaving={isSavingDeck}
            isSeasonLocked={isSeasonLocked}
            nameDraft={deckRename.activeDeckDraft}
            onNameDraftChange={deckRename.change}
            onRename={() => {
              if (activeDeck) {
                deckRename.start(activeDeck, true);
              }
            }}
            onRenameCancel={deckRename.cancel}
            onRenameSubmit={deckRename.submit}
            onChangeCover={() => {
              if (activeDeck) {
                openDeckCoverDialog(activeDeck);
              }
            }}
            onCopy={() => {
              if (activeDeck) {
                void handleCopyDeck(activeDeck);
              }
            }}
            onDeckHome={showDeckLibrary}
            onDelete={() => {
              if (activeDeck) {
                openDeleteDeckDialog(activeDeck);
              }
            }}
            onDiscard={discardDeckDraft}
            onDownload={openDeckExport}
            onExport={
              isSeasonWorkspace
                ? () => {
                    void handleExportDeck();
                  }
                : null
            }
            onSave={() => {
              void handleSaveDeck();
            }}
            onSwitchDeck={openDeck}
          />
          {/* The whole draft, not the filtered page the cards below show; collapsible (#674). */}
          {activeDeck?.collection ? (
            <CollectionSetsPanel collection={activeDeck.collection} />
          ) : isCollection ? null : (
            <DeckAnalyticsPanel stacks={activeDeckStacks} />
          )}

          <VaultCardFilterBar
            emptyManaMessage="No mana colors in this deck."
            emptyManaValueMessage="No mana values in this deck."
            emptyRarityMessage="No rarities in this deck."
            expandedSetGroups={deckExpandedSetGroups}
            filterState={openDeckFilter}
            manaFilterAriaLabel="Deck colors"
            manaOptions={deckManaFilterOptions}
            manaValueFilterAriaLabel="Deck mana value"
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
            paneLayout
            rarityFilterAriaLabel="Deck rarity"
            rarityOptions={deckRarityOptions}
            resetAction={{
              ariaLabel: "Clear all deck filters",
              disabled: !deckFiltersAreActive,
              label: "Clear all",
              onClick: resetDeckFilters
            }}
            resultControls={
              <SourceResultControls
                currentPage={deckPagination.currentPage}
                layout="bar"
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
                // "24 cards · 38 copies" (#788): the cards and copies the filters leave.
                rangeText={boldCounts(
                  `${countLabel(deckPagination.totalCount, "card")} · ${countLabel(filteredDeckCardTotal, "copy", "copies")}`
                )}
                totalPages={deckPagination.totalPages}
              />
            }
            searchAriaLabel="Deck search"
            searchInputId="deck-card-search"
            searchPlaceholder="Search this deck"
            searchQuery={deckSearchQuery}
            selectedManaColors={deckSelectedManaColors}
            selectedManaValues={deckSelectedManaValues}
            selectedRarities={deckSelectedRarities}
            selectedSetCodes={deckSelectedSetCodes}
            setFilterAriaLabel="Deck set"
            setCatalog={setCatalogs.Deck}
            setFilterItems={deckSetFilterItems}
            setFilterQuery={deckSetFilterQuery}
            setSearchAriaLabel="Search deck sets"
          />
          {deckSelectionMode && !isReadOnly ? (
            <VaultSelectionBar
              allSelected={allVisibleDeckCardsSelected}
              bulkAction={
                <button
                  aria-label="Delete selected deck cards"
                  className="psl-vault-selection-link psl-vault-selection-danger"
                  onClick={openDeleteSelectedDeckCardsDialog}
                  type="button"
                >
                  <Trash2 aria-hidden="true" className="psl-vault-icon" size={14} />
                  <span>Delete selected</span>
                </button>
              }
              count={deckSelectedCardIds.length}
              onSelectAll={selectAllVisibleDeckCards}
              onSelectNone={() => setDeckSelectedCardIds([])}
              selectAllLabel="Select all deck cards"
              selectNoneLabel="Select none deck cards"
            />
          ) : null}
        </div>

        <div
          className={`psl-deck-builder-surface ${isReadOnly ? "" : deckDropTargetClassName(activeDeckIdOrFallback)}`.trim()}
        >
          <VaultCardResultSurface
            beforeContent={
              <>
                {deckError ? <div className="notification is-warning is-light">{deckError}</div> : null}
                {activeDeckChange ? (
                  <div className="notification is-warning is-light">
                    <p role="status">
                      {activeDeckChange}. Reload it to see the change; reloading drops your unsaved edits.
                    </p>
                    <button
                      className="button psl-vault-action-button"
                      disabled={isSavingDeck}
                      onClick={reloadActiveDeck}
                      type="button"
                    >
                      Reload
                    </button>
                  </div>
                ) : null}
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
                {/* No "Matches with this deck": the owner's decision in #674. */}
              </>
            }
            className="psl-vault-card-scroll-area psl-deck-card-scroll-area"
            fallback={
              isLoadingActiveDeck ? (
                <div className="psl-vault-empty-state psl-deck-empty-state">Loading deck.</div>
              ) : isCollection && isLoadingProfileVault ? (
                // A Collection's cards come from the saved Vault, so it is empty only once the Vault has loaded.
                <div className="psl-vault-empty-state psl-deck-empty-state">Loading Vault.</div>
              ) : isCollection && profileVaultError ? (
                <div className="psl-vault-empty-state psl-deck-empty-state">
                  <p>{profileVaultError}</p>
                  <button className="button psl-vault-action-button" onClick={reloadProfileVault} type="button">
                    Try again
                  </button>
                </div>
              ) : activeDeckStacks.length > 0 ? (
                <div className="psl-vault-empty-state psl-deck-empty-state">
                  No deck cards match this filter.
                </div>
              ) : (
                <div className="psl-vault-empty-state psl-deck-empty-state">
                  {isCollection ? "No Vault cards from these sets" : "Empty deck"}
                </div>
              )
            }
            hasResults={
              !isLoadingActiveDeck &&
              activeDeckStacks.length > 0 &&
              paginatedDeckCardStacks.length > 0
            }
            items={paginatedDeckCardStacks}
            // The list groups the same filtered page the grid shows; there is no second filter pipeline.
            renderResults={
              deckCardView === "list"
                ? (stacks) => (
                    <ActiveDeckList
                      readOnly={isReadOnly}
                      isSelected={(stack) => deckSelectedCardIds.includes(stackSelectionId(stack))}
                      onDelete={(stack) =>
                        deleteDeckCardStack(activeDeckIdOrFallback, stack.stackKey, stackSelectionId(stack))
                      }
                      onDragEnd={(stack) => finishDeckCardDrag([stackSelectionId(stack)])}
                      onDragStart={(event, stack) => startDeckCardDrag(event, stackSelectionId(stack), stack.card)}
                      onMouseDown={(event, stack) => startDeckCardPointerDrag(event, stackSelectionId(stack))}
                      onSelect={inspectCard}
                      onSelectionChange={(stack, isSelected) =>
                        toggleDeckCardSelection(stackSelectionId(stack), isSelected)
                      }
                      selectedQuantity={(stack) =>
                        selectedSourceCardQuantity("Deck", stackSelectionId(stack), stack.quantity)
                      }
                      stacks={stacks}
                    />
                  )
                : undefined
            }
            renderItem={(deckCardStack: DeckCardStack) => {
              const selectionId = stackSelectionId(deckCardStack);
              if (isReadOnly) {
                const { card } = deckCardStack;
                return (
                  <VaultSearchCardTile
                    card={card}
                    finishLabel={isCollection && "finish" in card ? formatDisplayLabel(String(card.finish)) : undefined}
                    isSelected={false}
                    key={`${activeDeckIdOrFallback}-${deckCardStack.stackKey}`}
                    onSelect={inspectCard}
                    selectionMode={false}
                    stackCount={deckCardStack.quantity}
                  />
                );
              }
              return (
                <VaultSearchCardTile
                  card={deckCardStack.card}
                  isSelected={deckSelectedCardIds.includes(selectionId)}
                  key={`${activeDeckIdOrFallback}-${deckCardStack.stackKey}`}
                  isDraggable={true}
                  onDecreaseQuantity={() => adjustSourceCardQuantity("Deck", selectionId, -1, deckCardStack.quantity)}
                  onDelete={() => deleteDeckCardStack(activeDeckIdOrFallback, deckCardStack.stackKey, selectionId)}
                  onDragEnd={() => finishDeckCardDrag([selectionId])}
                  onDragStart={(event) => startDeckCardDrag(event, selectionId, deckCardStack.card)}
                  onIncreaseQuantity={() => adjustSourceCardQuantity("Deck", selectionId, 1, deckCardStack.quantity)}
                  onMouseDown={(event) => startDeckCardPointerDrag(event, selectionId)}
                  onSelect={inspectCard}
                  onSelectionChange={(isSelected) => toggleDeckCardSelection(selectionId, isSelected)}
                  // How many of the stack's copies a drag out removes; never the deck's count (AID-669).
                  selectedQuantity={
                    deckSelectedCardIds.includes(selectionId)
                      ? selectedSourceCardQuantity("Deck", selectionId, deckCardStack.quantity)
                      : undefined
                  }
                  selectionMode={deckSelectionMode}
                  showActions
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
  return { paneShowsHomeSurface, renderPaneBody };
}
