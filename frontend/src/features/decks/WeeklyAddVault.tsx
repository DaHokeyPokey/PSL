import { useEffect, useState, type Dispatch, type SetStateAction } from "react";

import { searchCards, type CardSearchItem, type CardSearchResponse } from "../../api/cards";
import type { CardFinish } from "../../api/vault";
import {
  filterSetsForQuery,
  groupSetFilterItems,
  SourceResultControls,
  VaultCardFilterBar,
  vaultCardFromSearchItem,
  VaultSearchCardTile,
  vaultSearchPagination,
  VaultSelectionActions
} from "../vault/VaultCardPresentation";
import { VaultCardResultSurface } from "../vault/VaultCardResultSurface";
import type { ImportedPrintingRow } from "../vault/importReconciliation";
import { useVaultCardFilters, type VaultCardFilterSnapshot } from "../vault/useVaultCardFilters";
import {
  VAULT_MANA_FILTERS,
  VAULT_MANA_VALUE_OPTIONS,
  VAULT_PAGE_SIZE_OPTIONS,
  VAULT_RARITY_OPTIONS,
  type VaultCardOrder,
  type VaultSetSearchItem
} from "../vault/vaultDeckBuilderTypes";

export type WeeklyAddDraftItem = {
  card: CardSearchItem;
  finish: CardFinish;
  quantity: number;
};

export type WeeklyAddDraft = Record<string, WeeklyAddDraftItem>;

const NO_FILTERS: VaultCardFilterSnapshot = { manaColors: [], manaValues: [], query: "", rarities: [], setCodes: [] };

// A compact Vault of the season's own sets: browse, multiselect and set a quantity per card.
export function WeeklyAddVault({
  draftItems,
  onDraftItemsChange,
  seasonSets
}: {
  draftItems: WeeklyAddDraft;
  onDraftItemsChange: Dispatch<SetStateAction<WeeklyAddDraft>>;
  // Null until the season loads; empty when it has no sets or could not load.
  seasonSets: VaultSetSearchItem[] | null;
}) {
  const filters = useVaultCardFilters<VaultCardOrder>({
    initialOrder: "name_asc",
    initialPageSize: VAULT_PAGE_SIZE_OPTIONS[0]
  });
  const [submittedFilters, setSubmittedFilters] = useState<VaultCardFilterSnapshot>(NO_FILTERS);
  const [results, setResults] = useState<CardSearchResponse | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const { order, page, pageSize } = filters;

  useEffect(() => {
    if (!seasonSets?.length) {
      return;
    }

    let isMounted = true;
    setSearchError(null);
    void searchCards({
      colors: submittedFilters.manaColors,
      limit: pageSize,
      manaValues: submittedFilters.manaValues,
      offset: (page - 1) * pageSize,
      order: order === "name_asc" ? undefined : order,
      query: submittedFilters.query,
      rarities: submittedFilters.rarities,
      // No Set filter means every season set, never the whole card catalogue.
      setCodes: submittedFilters.setCodes.length > 0 ? submittedFilters.setCodes : seasonSets.map((set) => set.code)
    })
      .then((response) => {
        if (isMounted) {
          setResults(response);
        }
      })
      .catch(() => {
        if (isMounted) {
          setResults(null);
          setSearchError("Card search is unavailable.");
        }
      });

    return () => {
      isMounted = false;
    };
  }, [order, page, pageSize, seasonSets, submittedFilters]);

  const pageCards = results?.items ?? [];
  const pagination = vaultSearchPagination(
    results && { items: pageCards.map(vaultCardFromSearchItem), pagination: results.pagination },
    pageSize,
    page
  );
  const submittedIsFiltered = Object.values(submittedFilters).some((value) => value.length > 0);
  const fallbackMessage =
    seasonSets?.length === 0
      ? "Season sets are unavailable."
      : (searchError ?? (results ? "No cards match this search." : "Loading cards."));

  function isSelected(cardId: string) {
    return (draftItems[cardId]?.quantity ?? 0) > 0;
  }

  function updateQuantity(card: CardSearchItem, nextQuantity: (quantity: number) => number) {
    onDraftItemsChange((current) => {
      const item = current[card.id];
      return {
        ...current,
        [card.id]: {
          card: item?.card ?? card,
          finish: item?.finish ?? preferredFinish(card.finishes),
          quantity: Math.max(0, Math.trunc(nextQuantity(item?.quantity ?? 0)) || 0)
        }
      };
    });
  }

  function selectCard(card: CardSearchItem) {
    updateQuantity(card, (quantity) => Math.max(quantity, 1));
  }

  function removeCard(cardId: string) {
    onDraftItemsChange((current) => {
      const next = { ...current };
      delete next[cardId];
      return next;
    });
  }

  return (
    <div className="psl-weekly-add-vault">
      <div className="psl-vault-search-panel psl-source-search-panel">
        <VaultCardFilterBar
          expandedSetGroups={filters.expandedSetGroups}
          filterState={filters.openFilter}
          manaOptions={VAULT_MANA_FILTERS}
          manaValueOptions={VAULT_MANA_VALUE_OPTIONS}
          onClearManaColors={filters.clearManaColors}
          onClearManaValues={filters.clearManaValues}
          onClearRarities={filters.clearRarities}
          onClearSetCodes={filters.clearSetCodes}
          onCloseFilter={filters.closeFilter}
          onSearchQueryChange={filters.setQuery}
          onSetFilterQueryChange={filters.setSetFilterQuery}
          onToggleExpandedSetGroup={filters.toggleExpandedSetGroup}
          onToggleFilter={filters.toggleFilter}
          onToggleManaColor={filters.toggleManaColor}
          onToggleManaValue={filters.toggleManaValue}
          onToggleRarity={filters.toggleRarity}
          onToggleSetCode={filters.toggleSetCode}
          onToggleSetGroup={filters.toggleSetGroup}
          rarityOptions={VAULT_RARITY_OPTIONS}
          resetAction={{
            disabled: !filters.filtersAreActive() && !submittedIsFiltered,
            label: "Reset",
            onClick: () => {
              filters.resetFilters();
              setSubmittedFilters(NO_FILTERS);
            }
          }}
          resultControls={
            <SourceResultControls
              currentPage={pagination.currentPage}
              onOrderChange={(event) => {
                filters.setOrder(event.target.value as VaultCardOrder);
                filters.setPage(1);
              }}
              onPageChange={filters.setPage}
              onPageSizeChange={(event) => {
                filters.setPageSize(Number(event.target.value));
                filters.setPage(1);
              }}
              order={order}
              pageNavLabel="Weekly Add source pages"
              pageSelectAriaLabel="Weekly Add source page"
              pageSize={pageSize}
              rangeText={pagination.rangeText}
              totalPages={pagination.totalPages}
            />
          }
          searchAction={{
            disabled: false,
            label: "Search",
            onClick: () => {
              setSubmittedFilters(filters.snapshot);
              filters.setPage(1);
            }
          }}
          searchAriaLabel="Card search"
          searchInputId="weekly-add-card-search"
          searchPlaceholder="Search season cards"
          searchQuery={filters.query}
          selectedManaColors={filters.manaColors}
          selectedManaValues={filters.manaValues}
          selectedRarities={filters.rarities}
          selectedSetCodes={filters.selectedSetCodes}
          setFilterItems={groupSetFilterItems(filterSetsForQuery(seasonSets ?? [], filters.setFilterQuery))}
          setFilterQuery={filters.setFilterQuery}
        />
      </div>

      <VaultSelectionActions
        allSelected={pageCards.every((card) => isSelected(card.id))}
        onSelectAll={() => pageCards.forEach(selectCard)}
        onSelectNone={() => onDraftItemsChange({})}
        selectAllLabel="Select all Weekly Add cards"
        selectNoneLabel="Select none Weekly Add cards"
      />

      <VaultCardResultSurface
        className="psl-vault-card-scroll-area psl-vault-card-density-small"
        fallback={<p className="psl-vault-empty-state">{fallbackMessage}</p>}
        hasResults={searchError === null && pageCards.length > 0}
        items={pageCards}
        renderItem={(card) => (
          <VaultSearchCardTile
            card={vaultCardFromSearchItem(card)}
            imageButtonLabel={`${isSelected(card.id) ? "Remove" : "Add"} ${card.name}`}
            isSelected={isSelected(card.id)}
            key={card.id}
            onDecreaseQuantity={() => updateQuantity(card, (quantity) => quantity - 1)}
            onDelete={() => removeCard(card.id)}
            onIncreaseQuantity={() => updateQuantity(card, (quantity) => quantity + 1)}
            onSelect={() => (isSelected(card.id) ? removeCard(card.id) : selectCard(card))}
            onSelectionChange={(checked) => (checked ? selectCard(card) : removeCard(card.id))}
            selectedQuantity={draftItems[card.id]?.quantity}
            selectionMode={true}
          />
        )}
      />

      {Object.keys(draftItems).length > 0 ? (
        <div className="psl-weekly-add-selected">
          {Object.values(draftItems).map((item) => (
            <label className="field" key={item.card.id}>
              <span className="label">{item.card.name} quantity</span>
              <input
                className="input"
                min="0"
                onChange={(event) => updateQuantity(item.card, () => Number(event.target.value))}
                type="number"
                value={item.quantity}
              />
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// Imported rows (#248) add to the picks already there; a new pick takes the row's finish hint when its printing has it.
export function addImportedRows(draft: WeeklyAddDraft, rows: ImportedPrintingRow[]): WeeklyAddDraft {
  const next = { ...draft };
  for (const { finishHint, printing, quantity } of rows) {
    const item = next[printing.id];
    const hinted = printing.finishes.find((finish): finish is CardFinish => finish === finishHint);
    next[printing.id] = {
      // The preview has only the printing summary, as a saved submission has (see draftItemsFromSubmission).
      card: item?.card ?? {
        ...printing,
        cmc: null,
        colorIdentity: [],
        colors: [],
        imageUris: {},
        keywords: [],
        layout: null,
        manaCost: null,
        oracleText: null,
        power: null,
        toughness: null,
        typeLine: null
      },
      finish: item?.finish ?? hinted ?? preferredFinish(printing.finishes),
      quantity: (item?.quantity ?? 0) + quantity
    };
  }
  return next;
}

function preferredFinish(finishes: string[]): CardFinish {
  if (finishes.includes("nonfoil")) {
    return "nonfoil";
  }
  if (finishes.includes("foil")) {
    return "foil";
  }
  return "etched";
}
