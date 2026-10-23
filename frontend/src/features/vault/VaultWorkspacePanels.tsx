import {
  Archive,
      Copy,
  Home,
  Save,
  Search,
  RotateCcw,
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

import { ToastNotification } from "../../components/ToastNotification";
import { DeckBoxCard } from "./DeckBoxCard";
import { LibraryDensityToggle, LibraryHeadingRow, LibraryToolbar, type LibraryDensity } from "./LibraryPrimitives";
import {
      SourceResultControls,
  totalCardCountLabel,
  vaultDeckTotalCardCount,
  sourceCardSelectionKey,
  vaultCardSelectionKey,
  vaultPagination,
  vaultSearchPagination,
  VaultCardFilterBar,
  VaultModuleSwitchButtons,
  VaultSearchCardTile,
  VaultSelectionActions
} from "./VaultCardPresentation";
import { VaultCardResultSurface } from "./VaultCardResultSurface";
import type { DeckDraftSummary } from "../decks/deckDrafts";
import type { VaultCardFilterState } from "./useVaultCardFilters";
import {
  VAULT_MANA_FILTERS,
  VAULT_MANA_VALUE_OPTIONS,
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
  type VaultPane,
  type VaultSetFilterItem,
  type VaultSetSearchItem
} from "./vaultDeckBuilderTypes";

function vaultModuleLabel(module: VaultModule, isSeasonWorkspace = false): string {
  switch (module) {
    case "Search":
      return "Card Search";
    case "Vault":
      return isSeasonWorkspace ? "Season Pool" : "Vault";
    case "Deck":
      return "Decks";
  }
}

function vaultPaneHomeLabel(pane: VaultPane): string {
  return pane === "left" ? "Left home" : "Right home";
}

type StateSetter<T> = Dispatch<SetStateAction<T>>;
type SourceModule = Extract<VaultModule, "Search" | "Vault">;
type VaultPagination = ReturnType<typeof vaultPagination>;
type SearchPaginationState = ReturnType<typeof vaultSearchPagination>;

export interface VaultWorkspaceRendererModel {
  activeDeck: VaultDeck | null;
  activeDeckIdOrFallback: string;
  activeDeckStacks: DeckCardStack[];
  activeDeckSummary: DeckDraftSummary | null;
  activeDeckTotalCardCount: number;
  adjustSourceCardQuantity: (
    module: SourceModule,
    selectionId: string,
    delta: number,
    maxQuantity?: number
  ) => void;
  allVisibleDeckCardsSelected: boolean;
  allVisibleVaultCardsSelected: boolean;
  availableModulesForPaneHome: (pane: VaultPane) => VaultModule[];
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
  deckRarityOptions: (typeof VAULT_RARITY_OPTIONS)[number][];
  deckSearchQuery: string;
  deckSelectedCardIds: string[];
  deckSelectedManaColors: string[];
  deckSelectedManaValues: string[];
  deckSelectedRarities: string[];
  deckSelectedSetCodes: string[];
  deckSelectionMode: boolean;
  deckSetFilterItems: VaultSetFilterItem[];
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
  filteredOwnedCardTotal: number;
  finishDeckCardDrag: (fallbackSelectionIds?: string[]) => void;
  finishSourceCardDrag: (fallbackModule?: SourceModule | null, fallbackSelectionIds?: string[]) => void;
  handleCopyDeck: (deckToCopy: VaultDeck) => Promise<void>;
  handleExportDeck: () => Promise<void>;
  handleSaveDeck: () => Promise<void>;
  handleSaveVault: () => Promise<void>;
  isCopyingDeck: boolean;
  isDeletingDeck: boolean;
  isExportingDeck: boolean;
  isLoadingActiveDeck: boolean;
  isLoadingDecks: boolean;
  isLoadingProfileVault: boolean;
  isSavingDeck: boolean;
  isSavingProfileVault: boolean;
  isSearchingSourceCards: boolean;
  isSeasonWorkspace: boolean;
  libraryDensity: LibraryDensity;
  setLibraryDensity: (density: LibraryDensity) => void;
  leaveDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  leaveVaultDropTarget: (event: DragEvent<HTMLElement>, pane: VaultPane) => void;
  openCreateDeckDialog: () => void;
  openDeck: (deckId: string) => void;
  openDeckFilter: VaultFilterName;
  openDeleteDeckDialog: (deckToDelete: VaultDeck) => void;
  openDeleteSelectedDeckCardsDialog: () => void;
  openPaneModule: (pane: VaultPane, module: VaultModule) => void;
  ownedCards: OwnedVaultCard[];
  paginatedDeckCardStacks: DeckCardStack[];
  paginatedOwnedCards: OwnedVaultCard[];
  paginatedSearchCards: VaultCardSummary[];
  paneModule: (pane: VaultPane) => VaultModule | null;
  profileVaultError: string | null;
  releaseSourceCardsIntoDeck: (event: MouseEvent<HTMLElement>, deckId: string) => void;
  releaseSourceCardsIntoVault: (event: MouseEvent<HTMLElement>, pane: VaultPane) => void;
  resetDeckFilters: () => void;
  resetModuleFilters: (module: SourceModule) => void;
  searchModuleCards: (module: SourceModule) => void;
  searchQuery: string;
  selectAllVisibleDeckCards: () => void;
  setPaneHome: (pane: VaultPane) => void;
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
  switchableModules: (pane: VaultPane, currentModule: VaultModule) => VaultModule[];
  toggleDeckCardSelection: (selectionId: string, isSelected: boolean) => void;
  toggleDeckExpandedSetGroup: (groupName: string) => void;
  toggleDeckFilter: (filter: VaultFilterFacet) => void;
  toggleDeckManaColor: (symbol: string) => void;
  toggleDeckManaValue: (manaValue: string) => void;
  toggleDeckRarity: (rarity: string) => void;
  toggleDeckSetCode: (setCode: string) => void;
  toggleDeckSetGroup: (sets: VaultSetSearchItem[]) => void;
  toggleModuleExpandedSetGroup: (module: SourceModule, groupName: string) => void;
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
  updateModuleOrder: (module: SourceModule, event: ChangeEvent<HTMLSelectElement>) => void;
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
  setDeckPaneView: StateSetter<DeckPaneView>;
  setDeckSelectedCardIds: StateSetter<string[]>;
  setDeckSuccess: StateSetter<string | null>;
  setListError: string | null;
  setSearchSelectedCardIds: StateSetter<string[]>;
  setSelectedCard: StateSetter<VaultCardSummary | null>;
  setVaultSelectedCardIds: StateSetter<string[]>;
  selectedSourceCardQuantity: (
    module: SourceModule,
    selectionId: string,
    maxQuantity?: number
  ) => number;
  sourceSearchError: string | null;
  submittedSearchFilters: VaultCardFilters | null;
  submittedVaultFilters: VaultCardFilters | null;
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
}

export function createVaultWorkspaceRenderers(model: VaultWorkspaceRendererModel) {
  const { activeDeck, activeDeckIdOrFallback, activeDeckStacks, activeDeckSummary, activeDeckTotalCardCount, adjustSourceCardQuantity, allVisibleDeckCardsSelected, allVisibleVaultCardsSelected, availableModulesForPaneHome, clearModuleManaColors, clearModuleManaValues, clearModuleRarities, clearModuleSetCodes, closeDeckFilter, closeModuleFilter, deckCardSelectionKey, deckDropTargetClassName, deckError, deckExpandedSetGroups, deckFilters, deckFiltersAreActive, deckIsDirty, deckManaFilterOptions, deckManaValueOptions, deckOrder, deckPageSize, deckPagination, deckPaneView, deckRarityOptions, deckSearchQuery, deckSelectedCardIds, deckSelectedManaColors, deckSelectedManaValues, deckSelectedRarities, deckSelectedSetCodes, deckSelectionMode, deckSetFilterItems, deckSetFilterQuery, deckSuccess, decks, deleteDeckCardStack, deleteSelectedVaultCards, deleteVaultCard, discardDeckDraft, dropSourceCardsIntoDeck, dropSourceCardsIntoVault, enterDeckDropTarget, enterVaultDropTarget, filteredDeckCardTotal, filteredOwnedCardTotal, finishDeckCardDrag, finishSourceCardDrag, handleCopyDeck, handleExportDeck, handleSaveDeck, handleSaveVault, isCopyingDeck, isDeletingDeck, isExportingDeck, isLoadingActiveDeck, isLoadingDecks, isLoadingProfileVault, isSavingDeck, isSavingProfileVault, isSearchingSourceCards, isSeasonWorkspace, libraryDensity, setLibraryDensity, leaveDeckDropTarget, leaveVaultDropTarget, openCreateDeckDialog, openDeck, openDeckFilter, openDeleteDeckDialog, openDeleteSelectedDeckCardsDialog, openPaneModule, ownedCards, paginatedDeckCardStacks, paginatedOwnedCards, paginatedSearchCards, paneModule, profileVaultError, releaseSourceCardsIntoDeck, releaseSourceCardsIntoVault, resetDeckFilters, resetModuleFilters, searchModuleCards, searchQuery, selectAllVisibleDeckCards, setPaneHome, startDeckCardDrag, startDeckCardPointerDrag, startSourceCardDrag, startSourceCardPointerDrag, switchableModules, toggleDeckCardSelection, toggleDeckExpandedSetGroup, toggleDeckFilter, toggleDeckManaColor, toggleDeckManaValue, toggleDeckRarity, toggleDeckSetCode, toggleDeckSetGroup, toggleModuleExpandedSetGroup, toggleModuleFilter, toggleModuleManaColor, toggleModuleManaValue, toggleModuleRarity, toggleModuleSetCode, toggleModuleSetGroup, toggleSearchCardSelection, toggleVaultCardSelection, updateDeckOrder, updateDeckPage, updateDeckPageSize, updateDeckSearchQuery, updateModuleOrder, updateModulePage, updateModulePageSize, updateModuleSearchQuery, updateModuleSetFilterQuery, vaultFiltersAreActive, vaultIsDirty, vaultPaginationState, vaultSelectionMode, vaultSetFilterItems,
    searchExpandedSetGroups, searchOpenFilter, searchOrder, searchPageSize, searchPagination,
    searchSelectedCardIds, searchSelectedManaColors, searchSelectedManaValues, searchSelectedRarities,
    searchSelectedSetCodes, searchSetFilterItems, searchSetFilterQuery, searchFiltersAreActive,
    searchSelectionMode,
    allVisibleSearchCardsSelected, selectAllVisibleSearchCards, selectAllVisibleVaultCards,
    setDeckPaneView, setDeckSelectedCardIds, setDeckSuccess, setListError, setSearchSelectedCardIds,
    setSelectedCard, setVaultSelectedCardIds, selectedSourceCardQuantity, sourceSearchError,
    submittedSearchFilters, submittedVaultFilters, vaultSearchQuery,
    vaultExpandedSetGroups, vaultOpenFilter, vaultOrder, vaultPageSize, vaultSelectedCardIds,
    vaultSelectedManaColors, vaultSelectedManaValues, vaultSelectedRarities, vaultSelectedSetCodes,
    vaultSetFilterQuery, vaultDropTargetClassName } = model;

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
              aria-label={`Open ${pane} ${vaultModuleLabel(module, isSeasonWorkspace)}`}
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
              <span>{vaultModuleLabel(module, isSeasonWorkspace)}</span>
            </button>
          ))}
        </div>
      </section>
    );
  }

  function renderSearchVaultModule(pane: VaultPane, module: Extract<VaultModule, "Search" | "Vault">): ReactNode {
    const isSearchModule = module === "Search";
    const regionLabel = vaultModuleLabel(module, isSeasonWorkspace);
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
    const cardScrollAreaClassName = [
      `psl-vault-card-scroll-area psl-vault-card-scroll-area-${module.toLowerCase()}`,
      `psl-vault-card-density-${libraryDensity}`
    ].join(" ");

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
            <LibraryHeadingRow
              actions={
                <LibraryToolbar>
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
              <LibraryDensityToggle onChange={setLibraryDensity} value={libraryDensity} />
              <VaultModuleSwitchButtons
                isSeasonWorkspace={isSeasonWorkspace}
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
                </LibraryToolbar>
              }
              title={<span className="psl-vault-pane-heading-label">{regionLabel}</span>}
            />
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
                pageNavLabel={isSeasonWorkspace ? "Season Pool source pages" : undefined}
                pageSelectAriaLabel={isSeasonWorkspace ? "Season Pool source page" : undefined}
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
            searchPlaceholder={isSearchModule ? "Search all cards" : `Search ${regionLabel}`}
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
              className={cardScrollAreaClassName}
              fallback={
                submittedVaultFilters === null ? (
                  <p className="psl-vault-empty-state">{`Search to show ${regionLabel} cards.`}</p>
                ) : isLoadingProfileVault ? (
                  <p className="psl-vault-empty-state">{`Loading ${regionLabel}.`}</p>
                ) : profileVaultError ? (
                  <p className="psl-vault-empty-state">{profileVaultError}</p>
                ) : ownedCards.length > 0 ? (
                  <p className="psl-vault-empty-state">{`No ${regionLabel} cards match this search.`}</p>
                ) : (
                  <p className="psl-vault-empty-state">{`Your ${regionLabel} is empty.`}</p>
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
              renderItem={(ownedCard: OwnedVaultCard) => {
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
            <div className="psl-deck-builder-title-block">
              <p className="psl-eyebrow psl-deck-builder-heading-label">Decks</p>
              {isLoadingDecks ? null : (
                <span className="psl-deck-builder-subheading">
                  {decks.length} {decks.length === 1 ? "deck" : "decks"}
                </span>
              )}
            </div>
            <div className="psl-vault-card-header-actions">
              <VaultModuleSwitchButtons
                isSeasonWorkspace={isSeasonWorkspace}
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
                <DeckBoxCard
                  context={isSeasonWorkspace ? "season" : "profile"}
                  deck={{
                    cardCount: vaultDeckTotalCardCount(deck),
                    colorIdentity: deck.colorIdentity,
                    id: deck.deckId,
                    minimumLegalCardCount: deck.deckSize,
                    name: deck.name,
                    representativeCard: deck.representativeCard
                  }}
                  onOpen={openDeck}
                />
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
                isSeasonWorkspace={isSeasonWorkspace}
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
            renderItem={(deckCardStack: DeckCardStack) => {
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
  return { paneShowsHomeSurface, renderPaneBody };
}
