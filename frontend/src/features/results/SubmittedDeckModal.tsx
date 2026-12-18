import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useParams, useSearchParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import { loadMatchResult, loadSeason, type ResultSubmission, type SubmittedDeck } from "../../api/seasons";
import { useAnnouncements, ViewerWindowFrame, WindowBlockedNote } from "../../app/viewerWindows";
import { safeSeasonWindowError } from "../seasons/seasonErrors";
import { useSeasonPlayerName } from "../seasons/useSeasonPlayerName";
import { resultDeckTitle } from "./ResultDeckName";
import { DeckAnalyticsPanel } from "../vault/DeckAnalyticsPanel";
import { LibraryViewToggle, type LibraryView } from "../vault/LibraryPrimitives";
import {
  cardMatchesManaColor,
  cardMatchesManaValue,
  cardMatchesVaultFilters,
  compareCollectorNumbers,
  facetDeckCards,
  filterSetsForQuery,
  groupSetFilterItems,
  normalizeCardName,
  orderDeckCardStacks,
  paginateDeckCardStacks,
  setsForCards,
  SourceResultControls,
  totalCardCountLabel,
  VaultCardFilterBar,
  VaultCardImage,
  vaultCardFromSearchItem,
  vaultPagination
} from "../vault/VaultCardPresentation";
import { VaultCardInspector } from "../vault/VaultCardInspector";
import { VaultCardResultSurface } from "../vault/VaultCardResultSurface";
import { useVaultCardFilters } from "../vault/useVaultCardFilters";
import {
  VAULT_MANA_FILTERS,
  VAULT_MANA_VALUE_OPTIONS,
  VAULT_RARITY_OPTIONS,
  type DeckCardStack,
  type VaultCardOrder,
  type VaultCardSummary
} from "../vault/vaultDeckBuilderTypes";

// One stack per card name, as in the deck builder: the highest collector number stands for the stack.
function submittedDeckStacks(deck: SubmittedDeck): DeckCardStack[] {
  const stacks = new Map<string, DeckCardStack>();
  for (const { card } of deck.cards) {
    const printing = vaultCardFromSearchItem(card);
    const stackKey = normalizeCardName(printing.name);
    const stack = stacks.get(stackKey);
    if (!stack) {
      stacks.set(stackKey, {
        card: printing,
        excessQuantity: 0,
        hasCopyLimitWarning: false,
        hasOwnershipWarning: false,
        quantity: 1,
        stackKey,
        uncoveredQuantity: 0
      });
      continue;
    }
    stack.quantity += 1;
    if (compareCollectorNumbers(printing, stack.card) > 0) {
      stack.card = printing;
    }
  }
  return [...stacks.values()];
}

// A read-only deck view of a match's submitted deck snapshot (#468), built like the pool pop-up
// (SeasonPlayerPoolModal) with the deck view's info panel, stacks, filters and sort. The page unmounts
// it on close, so each opening starts with no filters on page 1.
export function SubmittedDeckModal({
  deck,
  inWindow = false,
  minimumCardCount = null,
  onClose,
  playerName,
  windowBlocked = false
}: {
  deck: SubmittedDeck;
  // In its own window (#475): the deck alone, without the pop-up around it.
  inWindow?: boolean;
  // The season's deck minimum: a deck entered with fewer cards says so (#756). Null while unknown.
  minimumCardCount?: number | null;
  onClose: () => void;
  playerName: string;
  // The pop-up stands in for a window the browser blocked.
  windowBlocked?: boolean;
}) {
  const title = `${playerName}'s deck: ${resultDeckTitle(deck.seasonDeckName, deck.currentDeckName)}`;
  const filters = useVaultCardFilters();
  const { manaColors, manaValues, order, pageSize, query, rarities, selectedSetCodes, setPage } = filters;
  const stacks = submittedDeckStacks(deck);
  const [view, setView] = useState<LibraryView>("grid");
  const [inspectedCard, setInspectedCard] = useState<VaultCardSummary | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  // Same focus contract as VaultCardInspector: focus moves in on open and back to the opener on close.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    return () => opener?.focus();
  }, []);

  // On the document, so Escape still closes after focus falls out of the dialog (a control turning disabled).
  // The card pop-up on top marks its own Escape handled, so that Escape closes only the card pop-up.
  useEffect(() => {
    if (inWindow) {
      return;
    }
    function closeOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        onClose();
      }
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [inWindow, onClose]);

  // As in the deck view, a changed filter or order starts again on page 1.
  useEffect(() => {
    setPage(1);
  }, [manaColors, manaValues, order, pageSize, query, rarities, selectedSetCodes, setPage]);

  // The deck view's pipeline: filters apply as they are chosen and offer only what the deck holds.
  const currentFilters = filters.snapshot;
  const filteredStacks = stacks.filter((stack) => cardMatchesVaultFilters(stack.card, currentFilters));
  const filteredCardTotal = filteredStacks.reduce((total, stack) => total + stack.quantity, 0);
  const deckCards = stacks.map((stack) => stack.card);
  const manaOptions = VAULT_MANA_FILTERS.filter((manaColor) =>
    facetDeckCards(deckCards, "mana", currentFilters).some((card) => cardMatchesManaColor(card, manaColor.symbol))
  );
  const rarityOptions = VAULT_RARITY_OPTIONS.filter((rarityOption) =>
    facetDeckCards(deckCards, "rarity", currentFilters).some((card) => card.rarity.toLowerCase() === rarityOption.value)
  );
  const manaValueOptions = VAULT_MANA_VALUE_OPTIONS.filter((manaValue) =>
    facetDeckCards(deckCards, "totalMana", currentFilters).some((card) => cardMatchesManaValue(card, manaValue))
  );
  const setFilterItems = groupSetFilterItems(
    filterSetsForQuery(setsForCards(facetDeckCards(deckCards, "set", currentFilters)), filters.setFilterQuery)
  );
  const sortedStacks = orderDeckCardStacks(filteredStacks, order);
  const pagination = vaultPagination(sortedStacks.length, pageSize, filters.page);
  const pageStacks = paginateDeckCardStacks(sortedStacks, pagination);
  const cardCount = deck.cards.length;

  // A click anywhere on a card's tile or row, or Enter on its button. The button takes focus first:
  // Safari does not focus a clicked button, and the card pop-up returns focus to the focused element.
  function inspectCard(event: MouseEvent<HTMLElement>, card: VaultCardSummary) {
    event.currentTarget.querySelector("button")?.focus();
    setInspectedCard(card);
  }

  function trapTab(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab") {
      return;
    }

    const focusable = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input, select, summary") ?? []
    );
    const first = focusable[0];
    const last = focusable.at(-1);
    // The dialog itself takes focus on a click inside it, and its backdrop button comes before it.
    const atStart = document.activeElement === first || document.activeElement === dialogRef.current;
    if (event.shiftKey && atStart) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  const cardCountLine = (
    <p className="psl-card-modal-set-line">
      {`${cardCount} card${cardCount === 1 ? "" : "s"}`}
      {minimumCardCount !== null && cardCount < minimumCardCount ? (
        <span className="psl-deck-short-note">{`Entered with ${cardCount} of ${minimumCardCount} cards.`}</span>
      ) : null}
    </p>
  );
  // Beside the deck, not in it, so each keeps its own Tab trap. No usage: the signed-in player's copies,
  // decks and record do not belong next to a played deck (#328).
  const cardPopUp = inspectedCard ? (
    <VaultCardInspector card={inspectedCard} onClose={() => setInspectedCard(null)} />
  ) : null;
  const body = (
    <section className="modal-card-body psl-season-player-pool-body">
      {windowBlocked ? <WindowBlockedNote /> : null}
      <div className="psl-vault-search-panel psl-deck-search-panel">
        <VaultCardFilterBar
          emptyManaMessage="No mana colors in this deck."
          emptyManaValueMessage="No mana values in this deck."
          emptyRarityMessage="No rarities in this deck."
          expandedSetGroups={filters.expandedSetGroups}
          filterState={filters.openFilter}
          manaFilterAriaLabel="Deck mana"
          manaOptions={manaOptions}
          manaValueFilterAriaLabel="Deck total mana"
          manaValueOptions={manaValueOptions}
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
          rarityFilterAriaLabel="Deck rarity"
          rarityOptions={rarityOptions}
          resetAction={{
            ariaLabel: "Reset deck filters",
            className: "psl-deck-reset-action-field",
            disabled: !filters.filtersAreActive(),
            label: "Reset",
            onClick: filters.resetFilters
          }}
          resultControls={
            <SourceResultControls
              currentPage={pagination.currentPage}
              firstPageLabel="First deck page"
              lastPageLabel="Last deck page"
              nextPageLabel="Next deck page"
              onOrderChange={(event) => filters.setOrder(event.target.value as VaultCardOrder)}
              onPageChange={setPage}
              onPageSizeChange={(event) => filters.setPageSize(Number(event.target.value))}
              order={order}
              orderAriaLabel="Order deck cards"
              pageNavLabel="Deck pages"
              pageSelectAriaLabel="Deck page"
              pageSize={pageSize}
              pageSizeAriaLabel="Deck cards per page"
              previousPageLabel="Previous deck page"
              rangeText={pagination.rangeText}
              totalCardCountText={totalCardCountLabel(filteredCardTotal)}
              totalPages={pagination.totalPages}
            />
          }
          searchAriaLabel="Deck search"
          searchInputId="submitted-deck-card-search"
          searchPlaceholder="Search deck"
          searchQuery={query}
          selectedManaColors={manaColors}
          selectedManaValues={manaValues}
          selectedRarities={rarities}
          selectedSetCodes={selectedSetCodes}
          setFilterAriaLabel="Deck set"
          setFilterItems={setFilterItems}
          setFilterQuery={filters.setFilterQuery}
          setSearchAriaLabel="Search deck sets"
        />
      </div>

      <LibraryViewToggle ariaLabel="Deck card view" onChange={setView} value={view} />

      <VaultCardResultSurface
        // The whole deck, not the filtered page the cards below show.
        beforeContent={<DeckAnalyticsPanel heading={inWindow ? "h2" : "h3"} stacks={stacks} />}
        className="psl-vault-card-scroll-area psl-vault-card-density-small"
        fallback={
          <p className="psl-vault-empty-state">
            {stacks.length > 0 ? "No deck cards match this filter." : "Empty deck"}
          </p>
        }
        hasResults={pageStacks.length > 0}
        items={pageStacks}
        renderItem={(stack) => (
          <article
            aria-label={stack.card.name}
            className="psl-vault-search-card-tile"
            key={stack.stackKey}
            onClick={(event) => inspectCard(event, stack.card)}
          >
            <div className="psl-vault-search-card-frame">
              <button
                aria-label={`View details for ${stack.card.name}`}
                className="psl-vault-search-card-button"
                type="button"
              >
                <VaultCardImage card={stack.card} className="psl-vault-search-card-image" />
              </button>
              <span className="psl-deck-card-stack-count">×{stack.quantity}</span>
            </div>
          </article>
        )}
        renderResults={
          view === "table"
            ? (tableStacks) => (
                <div className="psl-deck-library-table-scroll">
                  <table aria-label={`${deck.seasonDeckName} cards`} className="psl-deck-library-table psl-vault-card-table">
                    <thead>
                      <tr>
                        {["Name", "Mana value", "Type", "Set", "Rarity", "Quantity"].map((header) => (
                          <th key={header} scope="col">
                            {header}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {tableStacks.map((stack) => (
                        <tr
                          className="psl-deck-library-table-row"
                          key={stack.stackKey}
                          onClick={(event) => inspectCard(event, stack.card)}
                        >
                          <td>
                            <button
                              aria-label={`View details for ${stack.card.name}`}
                              className="psl-deck-library-table-open"
                              type="button"
                            >
                              {stack.card.name}
                            </button>
                          </td>
                          <td className="psl-deck-library-table-number">{stack.card.manaValue}</td>
                          <td>{stack.card.typeLine}</td>
                          <td title={stack.card.setCode}>{stack.card.setName}</td>
                          <td>{stack.card.rarity}</td>
                          <td className="psl-deck-library-table-number">{stack.quantity}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            : undefined
        }
      />
    </section>
  );

  if (inWindow) {
    return (
      <div className="psl-viewer-window-panel">
        {cardCountLine}
        {body}
        {cardPopUp}
      </div>
    );
  }

  return (
    <div className="modal is-active">
      <button
        aria-label={`Close ${title}`}
        className="modal-background psl-modal-background-button"
        onClick={onClose}
        type="button"
      />
      <section
        aria-label={title}
        aria-modal="true"
        className="modal-card psl-season-player-pool-modal"
        onKeyDown={trapTab}
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
      >
        <header className="modal-card-head psl-card-modal-head">
          <div className="psl-card-modal-title-row">
            <h2 className="modal-card-title">{title}</h2>
            {cardCountLine}
          </div>
          <button
            aria-label="Close"
            className="delete psl-card-modal-close"
            onClick={onClose}
            ref={closeButtonRef}
            type="button"
          />
        </header>
        {body}
      </section>
      {cardPopUp}
    </div>
  );
}

interface HeardRename {
  name: string;
  // The last read sent when the rename was heard: only reads up to it can carry the older name.
  read: number;
}

// The played deck, read by `read`, under the name a rename heard while that read was out gave it, by its season
// deck id. A read sent after the rename has the server's name, which wins (#755).
function withRename(played: ResultSubmission, renames: Map<string, HeardRename>, read: number): ResultSubmission {
  const deck = played.submittedDeck;
  const rename = deck?.seasonDeckId ? renames.get(deck.seasonDeckId) : undefined;
  return deck && rename && rename.read >= read
    ? { ...played, submittedDeck: { ...deck, currentDeckName: rename.name } }
    : played;
}

// A match's played deck in its own window (#475). The server decides which decks this viewer may see (#452),
// and a forfeit or cancelled match has no deck played, as in Deck used.
export function SubmittedDeckWindow() {
  const { matchId, seasonId, submissionId } = useParams();
  const [searchParams] = useSearchParams();
  // The deck shown, or why there is none; never both.
  const [{ error, submission }, setView] = useState<{ error: string | null; submission: ResultSubmission | null }>({
    error: null,
    submission: null
  });
  // Bumped when this match's result changes in another page (#755); a reload that finds no deck closes the window.
  const [resultChanges, setResultChanges] = useState(0);
  // The latest rename heard for each deck of this season: a read already on its way carries the older name (#755).
  const renamesRef = useRef(new Map<string, HeardRename>());
  // Bumped by each read of the match's result.
  const readRef = useRef(0);
  const [minimumCardCount, setMinimumCardCount] = useState<number | null>(null);
  // The League Table names the deck's owner; the opener's ?player= name (#755) is only the first paint, and the name
  // for an owner the table doesn't list, since an address can name anyone (#797).
  const openerName = searchParams.get("player")?.trim() || null;
  const standingsName = useSeasonPlayerName(seasonId, submission?.userId);
  const playerName = standingsName || openerName;
  const deck = submission?.submittedDeck ?? null;

  // The window follows its deck's rename and its match's result, as the in-page viewer does (#755).
  useAnnouncements((message) => {
    if (message.type === "match-result-changed" && message.seasonId === seasonId && message.matchId === matchId) {
      setResultChanges((count) => count + 1);
    } else if (message.type === "deck-renamed" && message.seasonId === seasonId) {
      renamesRef.current.set(message.deckId, { name: message.name, read: readRef.current });
      // The shown deck takes the name at once.
      setView((current) => ({
        ...current,
        submission: current.submission && withRename(current.submission, renamesRef.current, readRef.current)
      }));
    }
  });

  useEffect(() => {
    if (!seasonId || !matchId) {
      return;
    }
    let isMounted = true;
    const read = ++readRef.current;
    // No deck to show any more: a reset, cancel, forfeit or denial. The window closes, as the in-page viewer does
    // after a change, and shows why in case the browser keeps it open.
    const showNoDeck = (message: string) => {
      setView({ error: message, submission: null });
      if (resultChanges > 0) {
        window.close();
      }
    };
    loadMatchResult(seasonId, matchId).then(
      (result) => {
        // A match with no result has no deck played (#740).
        const played =
          result === null || result.status === "forfeit" || result.status === "cancelled"
            ? undefined
            : result.submissions.find((item) => item.id === submissionId && item.submittedDeck);
        if (!isMounted) {
          return;
        }
        if (played) {
          setView({ error: null, submission: withRename(played, renamesRef.current, read) });
        } else {
          showNoDeck("This deck is not available.");
        }
      },
      (caught: unknown) => {
        if (!isMounted) {
          return;
        }
        const message = safeSeasonWindowError(caught, "This deck is not available.", "We could not load this deck.");
        if (caught instanceof ApiClientError && (caught.status === 403 || caught.status === 404)) {
          showNoDeck(message);
          return;
        }
        // Any other failed reload keeps a shown deck; with none yet, the window says it couldn't load.
        setView((current) => (current.submission ? current : { error: message, submission: null }));
      }
    );
    // The deck shows without the minimum note if the season doesn't load.
    loadSeason(seasonId).then(
      (season) => {
        if (isMounted) {
          setMinimumCardCount(season.deckMinimumSize);
        }
      },
      () => undefined
    );
    return () => {
      isMounted = false;
    };
  }, [matchId, resultChanges, seasonId, submissionId]);

  return (
    <ViewerWindowFrame
      isLoading={deck === null}
      loadError={error}
      title={
        deck ? `${playerName ?? "Player"}'s deck: ${resultDeckTitle(deck.seasonDeckName, deck.currentDeckName)}` : "Deck"
      }
    >
      {deck ? (
        <SubmittedDeckModal
          deck={deck}
          inWindow
          minimumCardCount={minimumCardCount}
          onClose={() => window.close()}
          playerName={playerName ?? "Player"}
        />
      ) : null}
    </ViewerWindowFrame>
  );
}
