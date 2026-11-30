import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { flushSync } from "react-dom";

import { searchCards, type CardSearchItem, type CardSearchOrder, type CardSearchResponse } from "../../api/cards";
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
import { RowPager } from "../vault/ImportPreviewReview";
import { VaultCardResultSurface } from "../vault/VaultCardResultSurface";
import type { ImportedPrintingRow } from "../vault/importReconciliation";
import { useVaultCardFilters, type VaultCardFilterSnapshot } from "../vault/useVaultCardFilters";
import {
  VAULT_MANA_FILTERS,
  VAULT_MANA_VALUE_OPTIONS,
  VAULT_PAGE_SIZE_OPTIONS,
  VAULT_RARITY_OPTIONS,
  type VaultSetSearchItem
} from "../vault/vaultDeckBuilderTypes";

export type WeeklyAddDraftItem = {
  card: CardSearchItem;
  finish: CardFinish;
  quantity: number;
};

export type WeeklyAddDraft = Record<string, WeeklyAddDraftItem>;

const NO_FILTERS: VaultCardFilterSnapshot = { manaColors: [], manaValues: [], query: "", rarities: [], setCodes: [] };
// The import review's page size, so both tables page alike.
const PICKS_PAGE_SIZE = 100;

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
  // Weekly Add sends its order to the card search API, so it keeps the API's orders.
  const filters = useVaultCardFilters<CardSearchOrder>({
    initialOrder: "name_asc",
    initialPageSize: VAULT_PAGE_SIZE_OPTIONS[0]
  });
  const [submittedFilters, setSubmittedFilters] = useState<VaultCardFilterSnapshot>(NO_FILTERS);
  const [results, setResults] = useState<CardSearchResponse | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  // Not saved: the dialog unmounts this picker on close, so each opening starts expanded.
  const [showCards, setShowCards] = useState(true);
  const [picksPage, setPicksPage] = useState(0);
  const cardsToggleRef = useRef<HTMLButtonElement>(null);
  const picksBodyRef = useRef<HTMLTableSectionElement>(null);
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
  const picks = Object.values(draftItems);
  // Removing picks can shrink the list below the current page.
  const currentPicksPage = Math.min(picksPage, Math.max(Math.ceil(picks.length / PICKS_PAGE_SIZE) - 1, 0));
  const firstPick = currentPicksPage * PICKS_PAGE_SIZE;
  const pagePicks = picks.slice(firstPick, firstPick + PICKS_PAGE_SIZE);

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

  // Remove deletes the row holding the focused button, so focus the next row's Remove, else the previous row's.
  // A page left empty falls back to page 1 or the empty text, so focus the card toggle instead.
  function removePick(cardId: string, row: number) {
    const pageEmpties = pagePicks.length === 1;
    flushSync(() => removeCard(cardId));
    const buttons = pageEmpties ? [] : Array.from(picksBodyRef.current?.querySelectorAll("button") ?? []);
    (buttons[row] ?? buttons[row - 1] ?? cardsToggleRef.current)?.focus();
  }

  return (
    <div className="psl-weekly-add-vault">
      <div>
        <button
          aria-controls="weekly-add-cards"
          aria-expanded={showCards}
          className="button psl-vault-toolbar-button"
          onClick={() => setShowCards((shown) => !shown)}
          ref={cardsToggleRef}
          type="button"
        >
          {showCards ? "Hide cards" : "Show cards"}
        </button>
      </div>

      {showCards ? (
        <div className="psl-weekly-add-cards" id="weekly-add-cards">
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
                    filters.setOrder(event.target.value as CardSearchOrder);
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
        </div>
      ) : null}

      {picks.length === 0 ? (
        <p>No cards picked yet.</p>
      ) : (
        <>
          <div className="table-container">
            <table aria-label="Weekly Add picks" className="table is-fullwidth is-narrow psl-import-review-table">
              <thead>
                <tr>
                  {["Qty", "Card", "Set", "Finish", "Remove"].map((header) => (
                    <th key={header} scope="col">
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody ref={picksBodyRef}>
                {pagePicks.map((item, row) => (
                  <tr key={item.card.id}>
                    <td>
                      <input
                        aria-label={`${item.card.name} quantity`}
                        className="input is-small psl-weekly-add-quantity"
                        min="0"
                        onChange={(event) => updateQuantity(item.card, () => Number(event.target.value))}
                        type="number"
                        value={item.quantity}
                      />
                    </td>
                    <td>{item.card.name}</td>
                    <td>{item.card.set.code.toUpperCase()}</td>
                    <td>{item.finish}</td>
                    <td>
                      <button
                        aria-label={`Remove ${item.card.name} from Weekly Add`}
                        className="button is-small psl-vault-toolbar-button"
                        onClick={() => removePick(item.card.id, row)}
                        type="button"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <RowPager onPageChange={setPicksPage} page={currentPicksPage} pageSize={PICKS_PAGE_SIZE} total={picks.length} />
        </>
      )}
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
