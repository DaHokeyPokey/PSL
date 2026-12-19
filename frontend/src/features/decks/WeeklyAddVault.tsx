import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type DragEvent, type SetStateAction } from "react";
import { flushSync } from "react-dom";

import { searchCards, type CardSearchItem, type CardSearchOrder, type CardSearchResponse } from "../../api/cards";
import type { CardFinish } from "../../api/vault";
import { countLabel, formatCount } from "../../app/formatCount";
import type { ConfirmActionRequest } from "../../components/useConfirmAction";
import {
  boldCounts,
  filterSetsForQuery,
  formatDisplayLabel,
  groupSetFilterItems,
  setSourceCardDragImage,
  SourceResultControls,
  VaultCardFilterBar,
  vaultCardFromSearchItem,
  VaultCardStepper,
  vaultRangeOfTotal,
  VaultSearchCardTile,
  vaultSearchPagination
} from "../vault/VaultCardPresentation";
import { RowPager } from "../vault/ImportPreviewReview";
import { VaultCardResultSurface } from "../vault/VaultCardResultSurface";
import type { ImportedPrintingRow } from "../vault/importReconciliation";
import { useVaultCardFilters, type VaultCardFilterSnapshot } from "../vault/useVaultCardFilters";
import { preferredFinish } from "../vault/vaultDeckBuilderState";
import {
  VAULT_MANA_FILTERS,
  VAULT_MANA_VALUE_OPTIONS,
  VAULT_RARITY_OPTIONS,
  type VaultCardSummary,
  type VaultSetSearchItem
} from "../vault/vaultDeckBuilderTypes";

export type WeeklyAddDraftItem = {
  card: CardSearchItem;
  finish: CardFinish;
  quantity: number;
};

// Keyed by weeklyAddPickKey, so one card can be picked in more than one finish (#334).
export type WeeklyAddDraft = Record<string, WeeklyAddDraftItem>;

export function weeklyAddPickKey(cardId: string, finish: CardFinish): string {
  return `${cardId}:${finish}`;
}

const NO_FILTERS: VaultCardFilterSnapshot = { manaColors: [], manaValues: [], query: "", rarities: [], setCodes: [] };
// The import review's page size, so both lists page alike.
const PICKS_PAGE_SIZE = 100;

// A compact Vault of the season's own sets beside the list of picks (#702): browse, pick and set a quantity per card.
export function WeeklyAddVault({
  allowanceNote,
  cardsLeftThisWeek,
  confirmAction,
  draftItems,
  heading: Heading,
  onDraftItemsChange,
  onInspectCard,
  seasonSets
}: {
  // Why the week's allowance has a bye pack in it, when it has.
  allowanceNote: string | null;
  // How many more cards fit this week after these picks.
  cardsLeftThisWeek: number;
  // Removing a pick confirms first; the owner renders the step outside the Weekly Add dialog (#361).
  confirmAction: (request: ConfirmActionRequest) => void;
  draftItems: WeeklyAddDraft;
  // The level of the Your picks heading, one under the title's.
  heading: "h2" | "h3";
  onDraftItemsChange: Dispatch<SetStateAction<WeeklyAddDraft>>;
  // Opens the card's details; the owner renders them outside the Weekly Add dialog, as the confirm step.
  onInspectCard: (card: VaultCardSummary) => void;
  // Null until the season loads; empty when it has no sets or could not load.
  seasonSets: VaultSetSearchItem[] | null;
}) {
  // Weekly Add sends its order to the card search API, so it keeps the API's orders.
  const filters = useVaultCardFilters<CardSearchOrder>();
  const [submittedFilters, setSubmittedFilters] = useState<VaultCardFilterSnapshot>(NO_FILTERS);
  const [results, setResults] = useState<CardSearchResponse | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [picksPage, setPicksPage] = useState(0);
  // The card on its way to Your picks; anything else dragged over the list is not taken.
  const [draggedCard, setDraggedCard] = useState<CardSearchItem | null>(null);
  const [isOverPicks, setIsOverPicks] = useState(false);
  const picksRef = useRef<HTMLElement>(null);
  // The picks as they are now, for a confirm step, which keeps the render it opened in.
  const draftItemsRef = useRef(draftItems);
  useLayoutEffect(() => {
    draftItemsRef.current = draftItems;
  });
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

  // Removing a filter the last search used searches again right away, as Clear all does.
  function clearFilter(facet: Exclude<keyof VaultCardFilterSnapshot, "query">, clear: () => void) {
    clear();
    if (submittedFilters[facet].length > 0) {
      setSubmittedFilters((current) => ({ ...current, [facet]: [] }));
      filters.setPage(1);
    }
  }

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
  const picks = Object.entries(draftItems);
  const pickedCards = picks.reduce((total, [, item]) => total + item.quantity, 0);
  // Removing picks can shrink the list below the current page.
  const currentPicksPage = Math.min(picksPage, Math.max(Math.ceil(picks.length / PICKS_PAGE_SIZE) - 1, 0));
  const firstPick = currentPicksPage * PICKS_PAGE_SIZE;
  const pagePicks = picks.slice(firstPick, firstPick + PICKS_PAGE_SIZE);

  // The card's copies in every finish, as its tile shows them.
  function cardQuantity(cardId: string) {
    return picks.reduce((total, [, item]) => total + (item.card.id === cardId ? item.quantity : 0), 0);
  }

  function isSelected(cardId: string) {
    return cardQuantity(cardId) > 0;
  }

  function updatePick(card: CardSearchItem, finish: CardFinish, nextQuantity: (quantity: number) => number) {
    const key = weeklyAddPickKey(card.id, finish);
    onDraftItemsChange((current) => {
      const item = current[key];
      const quantity = Math.max(0, Math.trunc(nextQuantity(item?.quantity ?? 0)) || 0);
      return item || quantity > 0 ? { ...current, [key]: { card: item?.card ?? card, finish, quantity } } : current;
    });
  }

  // The tile adds copies in the card's preferred finish, so a card can be picked in two finishes,
  // and takes them from the card's first pick that has any.
  function increaseCard(card: CardSearchItem) {
    updatePick(card, preferredFinish(card.finishes), (quantity) => quantity + 1);
  }

  function decreaseCard(card: CardSearchItem) {
    const pick = picks.find(([, item]) => item.card.id === card.id && item.quantity > 0)?.[1];
    if (pick) {
      updatePick(pick.card, pick.finish, (quantity) => quantity - 1);
    }
  }

  function selectCard(card: CardSearchItem) {
    if (!isSelected(card.id)) {
      updatePick(card, preferredFinish(card.finishes), (quantity) => Math.max(quantity, 1));
    }
  }

  function startCardDrag(event: DragEvent<HTMLElement>, card: CardSearchItem) {
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData("text/plain", "psl-weekly-add-card");
    setSourceCardDragImage(event, vaultCardFromSearchItem(card));
    setDraggedCard(card);
  }

  function endCardDrag() {
    setDraggedCard(null);
    setIsOverPicks(false);
  }

  function dragOverPicks(event: DragEvent<HTMLElement>) {
    if (draggedCard) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setIsOverPicks(true);
    }
  }

  function dragLeavePicks(event: DragEvent<HTMLElement>) {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
      setIsOverPicks(false);
    }
  }

  function dropOnPicks(event: DragEvent<HTMLElement>) {
    if (draggedCard) {
      event.preventDefault();
      increaseCard(draggedCard);
      endCardDrag();
    }
  }

  // A refresh can replace the picks while the step is open, so it removes only the copies it asked about (#809).
  function confirmRemovePick(name: string, isRemoved: (item: WeeklyAddDraftItem) => boolean, remove: () => void) {
    const removedCopies = (draft: WeeklyAddDraft) =>
      Object.values(draft)
        .filter((item) => item.quantity > 0 && isRemoved(item))
        .map((item) => `${item.finish} ${item.quantity}`)
        .sort()
        .join();
    const askedCopies = removedCopies(draftItems);
    confirmAction({
      confirmLabel: "Remove pick",
      danger: true,
      message: `Remove ${name} from this Weekly Add?`,
      run: () => {
        if (removedCopies(draftItemsRef.current) !== askedCopies) {
          throw new Error(
            "This pick changed while you were deciding, so nothing was removed. Cancel and check your picks."
          );
        }
        remove();
      },
      success: "Pick removed from Weekly Add. Save Weekly Add to keep this.",
      title: "Remove pick"
    });
  }

  function removeCard(card: CardSearchItem) {
    const isCard = (item: WeeklyAddDraftItem) => item.card.id === card.id;
    confirmRemovePick(card.name, isCard, () =>
      onDraftItemsChange((current) =>
        Object.fromEntries(Object.entries(current).filter(([, item]) => !isCard(item)))
      )
    );
  }

  // Remove deletes the row holding the focused button, so focus the next row's Remove, else the previous row's.
  // A page left empty falls back to page 1 or the empty text, so focus the list itself instead.
  function removePick(key: string, row: number, item: WeeklyAddDraftItem) {
    const isPick = (pick: WeeklyAddDraftItem) => weeklyAddPickKey(pick.card.id, pick.finish) === key;
    confirmRemovePick(pickLabel(item), isPick, () => {
      const pageEmpties = pagePicks.length === 1;
      flushSync(() =>
        onDraftItemsChange((current) => Object.fromEntries(Object.entries(current).filter(([pickKey]) => pickKey !== key)))
      );
      const buttons = pageEmpties
        ? []
        : Array.from(picksRef.current?.querySelectorAll<HTMLElement>(".psl-weekly-add-pick > .psl-icon-action") ?? []);
      (buttons[row] ?? buttons[row - 1] ?? picksRef.current)?.focus();
    });
  }

  // A pick keeps its place and copies in its new finish, joining a pick already in that finish; the count stays.
  // The row's key changes with its finish, so focus goes back to its Finish select.
  function changePickFinish(key: string, cardId: string, finish: CardFinish) {
    const nextKey = weeklyAddPickKey(cardId, finish);
    flushSync(() =>
      onDraftItemsChange((current) =>
        Object.fromEntries(
          Object.entries(current).flatMap(([pickKey, item]): [string, WeeklyAddDraftItem][] =>
            pickKey === key
              ? [[nextKey, { ...item, finish, quantity: item.quantity + (current[nextKey]?.quantity ?? 0) }]]
              : pickKey === nextKey
                ? []
                : [[pickKey, item]]
          )
        )
      )
    );
    picksRef.current?.querySelector<HTMLSelectElement>(`select[data-pick-key="${nextKey}"]`)?.focus();
  }

  // Names the pick's finish when the card has another pick, so each row's controls have their own name.
  function pickLabel(item: WeeklyAddDraftItem) {
    return picks.filter(([, pick]) => pick.card.id === item.card.id).length > 1
      ? `${item.card.name} (${item.finish})`
      : item.card.name;
  }

  return (
    <div className="psl-weekly-add-vault">
      <div className="psl-weekly-add-cards">
        <div className="psl-vault-search-panel psl-vault-pane-rows psl-source-search-panel">
          <VaultCardFilterBar
            expandedSetGroups={filters.expandedSetGroups}
            filterState={filters.openFilter}
            manaOptions={VAULT_MANA_FILTERS}
            manaValueOptions={VAULT_MANA_VALUE_OPTIONS}
            onClearManaColors={() => clearFilter("manaColors", filters.clearManaColors)}
            onClearManaValues={() => clearFilter("manaValues", filters.clearManaValues)}
            onClearRarities={() => clearFilter("rarities", filters.clearRarities)}
            onClearSetCodes={() => clearFilter("setCodes", filters.clearSetCodes)}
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
            paneLayout
            rarityOptions={VAULT_RARITY_OPTIONS}
            resetAction={{
              disabled: !filters.filtersAreActive() && !submittedIsFiltered,
              label: "Clear all",
              onClick: () => {
                filters.resetFilters();
                setSubmittedFilters(NO_FILTERS);
              }
            }}
            resultControls={
              <SourceResultControls
                // All and None (#334): a card already picked keeps its copies, and clearing takes every pick out.
                actions={
                  <>
                    <button
                      className="psl-vault-selection-link"
                      disabled={pageCards.every((card) => isSelected(card.id))}
                      onClick={() => pageCards.forEach(selectCard)}
                      type="button"
                    >
                      Add 1 of each on this page
                    </button>
                    <button className="psl-vault-selection-link" onClick={() => onDraftItemsChange({})} type="button">
                      Clear all picks
                    </button>
                  </>
                }
                currentPage={pagination.currentPage}
                layout="bar"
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
                rangeText={boldCounts(vaultRangeOfTotal(pagination))}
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
            setCatalog={seasonSets ?? []}
            setFilterItems={groupSetFilterItems(filterSetsForQuery(seasonSets ?? [], filters.setFilterQuery))}
            setFilterQuery={filters.setFilterQuery}
          />
        </div>

        <VaultCardResultSurface
          className="psl-vault-card-scroll-area psl-vault-card-density-large"
          fallback={<p className="psl-vault-empty-state">{fallbackMessage}</p>}
          hasResults={searchError === null && pageCards.length > 0}
          items={pageCards}
          renderItem={(card) => (
            <VaultSearchCardTile
              card={vaultCardFromSearchItem(card)}
              isDraggable
              isSelected={isSelected(card.id)}
              key={card.id}
              onAdd={() => selectCard(card)}
              onDecreaseQuantity={() => decreaseCard(card)}
              onDragEnd={endCardDrag}
              onDragStart={(event) => startCardDrag(event, card)}
              onIncreaseQuantity={() => increaseCard(card)}
              onSelect={onInspectCard}
              onSelectionChange={(checked) => (checked ? selectCard(card) : removeCard(card))}
              selectedQuantity={cardQuantity(card.id)}
              selectionMode={true}
              showActions
            />
          )}
        />
      </div>

      {/* Focusable from code only: it takes the focus when the last pick on a page goes. */}
      <aside
        aria-labelledby="weekly-add-picks-title"
        className={[
          "psl-weekly-add-picks",
          draggedCard ? "psl-deck-drop-target" : null,
          isOverPicks ? "psl-deck-drop-target-active" : null
        ]
          .filter(Boolean)
          .join(" ")}
        onDragLeave={dragLeavePicks}
        onDragOver={dragOverPicks}
        onDrop={dropOnPicks}
        ref={picksRef}
        tabIndex={-1}
      >
        <Heading id="weekly-add-picks-title">Your picks</Heading>
        <div className="psl-weekly-add-picks-count">
          <p>{`${countLabel(pickedCards, "card")} · ${formatCount(cardsLeftThisWeek)} left this week`}</p>
          {allowanceNote ? <p>{allowanceNote}</p> : null}
        </div>
        {picks.length === 0 ? (
          <p className="psl-weekly-add-no-picks">No cards picked yet.</p>
        ) : (
          <>
            {/* Explicit role: Safari drops list semantics from an unstyled list. */}
            <ul aria-label="Weekly Add picks" role="list">
              {pagePicks.map(([key, item], row) => (
                <li className="psl-weekly-add-pick" key={key}>
                  <VaultCardStepper
                    cardName={pickLabel(item)}
                    onDecrease={() => updatePick(item.card, item.finish, (quantity) => quantity - 1)}
                    onIncrease={() => updatePick(item.card, item.finish, (quantity) => quantity + 1)}
                    quantity={item.quantity}
                  />
                  <div>
                    <span>{item.card.name}</span>
                    <small>{item.card.set.code.toUpperCase()}</small>
                  </div>
                  <div className="select is-small">
                    <select
                      aria-label={`${pickLabel(item)} finish`}
                      data-pick-key={key}
                      onChange={(event) => changePickFinish(key, item.card.id, event.target.value as CardFinish)}
                      value={item.finish}
                    >
                      {printingFinishes(item).map((finish) => (
                        <option key={finish} value={finish}>
                          {formatDisplayLabel(finish)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    aria-label={`Remove ${pickLabel(item)} from Weekly Add`}
                    className="psl-icon-action"
                    onClick={() => removePick(key, row, item)}
                    type="button"
                  >
                    <X aria-hidden="true" className="psl-vault-icon" size={14} />
                  </button>
                </li>
              ))}
            </ul>
            <RowPager
              noun="pick"
              onPageChange={setPicksPage}
              page={currentPicksPage}
              pageSize={PICKS_PAGE_SIZE}
              total={picks.length}
            />
          </>
        )}
      </aside>
    </div>
  );
}

// Imported rows (#248) add to the picks already there. A row with a finish hint its printing has adds to
// the pick in that finish (#334); one without joins the card's first pick, else its preferred finish.
export function addImportedRows(draft: WeeklyAddDraft, rows: ImportedPrintingRow[]): WeeklyAddDraft {
  const next = { ...draft };
  for (const { finishHint, printing, quantity } of rows) {
    const finish =
      printing.finishes.find((printed): printed is CardFinish => printed === finishHint) ??
      Object.values(next).find((pick) => pick.card.id === printing.id)?.finish ??
      preferredFinish(printing.finishes);
    const key = weeklyAddPickKey(printing.id, finish);
    const item = next[key];
    next[key] = {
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
      finish,
      quantity: (item?.quantity ?? 0) + quantity
    };
  }
  return next;
}

// The pick's printing's finishes for its Finish select, never leaving out the pick's own.
function printingFinishes(item: WeeklyAddDraftItem): CardFinish[] {
  const finishes = item.card.finishes.filter(
    (finish): finish is CardFinish => finish === "nonfoil" || finish === "foil" || finish === "etched"
  );
  return finishes.includes(item.finish) ? finishes : [item.finish, ...finishes];
}
