import { ArrowDownAZ, ArrowUpAZ, Plus, Search, X } from "lucide-react";
import type { DragEvent, MouseEvent, ReactNode } from "react";

import { MagicSymbol } from "../../components/MagicSymbol";
import { ToastNotification } from "../../components/ToastNotification";
import { COLOR_LABELS, COLOR_SYMBOLS, DeckBoxCard } from "./DeckBoxCard";
import { DeckActionButtons, DeckLibraryTable, type DeckActionHandlers } from "./DeckLibraryTable";
import {
  LibraryColumnChooser,
  LibraryDensityToggle,
  LibraryViewToggle,
  type LibraryDensity,
  type LibraryView
} from "./LibraryPrimitives";
import { vaultDeckTotalCardCount } from "./VaultCardPresentation";
import {
  DECK_COLOR_FILTER_SYMBOLS,
  DECK_LIBRARY_OPTIONAL_COLUMNS,
  type DeckLibrarySortField,
  useDeckLibraryHiddenColumns,
  useDeckLibraryView
} from "./useDeckLibraryView";
import type { VaultDeck } from "./vaultDeckBuilderTypes";

export interface DeckLibraryPanelProps extends DeckActionHandlers {
  deckDropTargetClassName: (deckId: string) => string;
  deckError: string | null;
  deckSuccess: string | null;
  decks: VaultDeck[];
  dropSourceCardsIntoDeck: (event: DragEvent<HTMLElement>, deckId: string) => void;
  enterDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  isLoadingDecks: boolean;
  isSeasonWorkspace: boolean;
  leaveDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  libraryDensity: LibraryDensity;
  libraryView: LibraryView;
  onLibraryDensityChange: (density: LibraryDensity) => void;
  onLibraryViewChange: (view: LibraryView) => void;
  openCreateDeckDialog: () => void;
  openDeck: (deckId: string) => void;
  // The pane's tabs, at the start of the row the view toggles end (#674).
  paneTabs: ReactNode;
  releaseSourceCardsIntoDeck: (event: MouseEvent<HTMLElement>, deckId: string) => void;
  setDeckSuccess: (message: string | null) => void;
}

// The deck library (#674): the tab row with the view and size toggles, one filter row (Search decks, the color pips,
// Sort with its direction), the results bar with the count and pager, then + New deck and the deck boxes.
export function DeckLibraryPanel({
  deckDropTargetClassName,
  deckError,
  deckSuccess,
  decks,
  dropSourceCardsIntoDeck,
  enterDeckDropTarget,
  isLoadingDecks,
  isSeasonWorkspace,
  leaveDeckDropTarget,
  libraryDensity,
  libraryView,
  onLibraryDensityChange,
  onLibraryViewChange,
  openCreateDeckDialog,
  openDeck,
  paneTabs,
  releaseSourceCardsIntoDeck,
  setDeckSuccess,
  ...actions
}: DeckLibraryPanelProps) {
  const view = useDeckLibraryView(decks);
  const [hiddenColumns, toggleColumn] = useDeckLibraryHiddenColumns();
  const { currentPage, rangeText, totalPages } = view.pagination;
  const sortDirectionLabel = `Sort direction: ${view.sortDirection === "asc" ? "ascending" : "descending"}`;
  const newDeckLabel = isSeasonWorkspace ? "New season deck" : "New deck";
  // An archived season, or one not read yet, takes no new deck and no dropped cards (#914); actions carries it to each deck's buttons.
  const canChangeDecks = !actions.isSeasonLocked;
  const noVisibleMatches = view.visibleDecks.length === 0 && decks.length > 0;
  // Name the active filters so the copy never blames search when the color filter removed the matches.
  let noMatchMessage: string | null = null;
  if (noVisibleMatches && view.isFiltering && view.hasColorFilter) {
    noMatchMessage = "No decks match your search and color filters.";
  } else if (noVisibleMatches && view.isFiltering) {
    noMatchMessage = "No decks match your search.";
  } else if (noVisibleMatches && view.hasColorFilter) {
    noMatchMessage = "No decks match the selected colors.";
  }
  // Always mounted so screen readers announce the message; screen-reader-only while empty so it takes no grid cell.
  const noMatchStatus = (
    <p className={noMatchMessage ? "psl-vault-empty-state psl-deck-home-empty-state" : "is-sr-only"} role="status">
      {noMatchMessage}
    </p>
  );

  return (
    <div className="psl-deck-home-surface">
      <div className="psl-vault-pane-head">
        {paneTabs}
        <div className="psl-vault-pane-head-tools">
          <LibraryViewToggle ariaLabel="Deck library view" onChange={onLibraryViewChange} value={libraryView} />
          {/* Density only sizes the boxes, so the table has Columns in its place and five tabs fit (AID-705). */}
          {libraryView === "table" ? (
            <LibraryColumnChooser
              columns={DECK_LIBRARY_OPTIONAL_COLUMNS}
              hiddenColumns={hiddenColumns}
              onToggleColumn={toggleColumn}
            />
          ) : (
            <LibraryDensityToggle
              ariaLabel="Deck library density"
              onChange={onLibraryDensityChange}
              value={libraryDensity}
            />
          )}
        </div>
      </div>
      <div aria-label="Deck library toolbar" className="psl-vault-filter-row psl-deck-library-filters" role="toolbar">
        <div className="field psl-vault-search-field psl-deck-library-search">
          <div className="control has-icons-left">
            <input
              aria-label="Search decks"
              className="input"
              id={isSeasonWorkspace ? "season-deck-library-search" : "deck-library-search"}
              onChange={(event) => view.setQuery(event.target.value)}
              placeholder="Search decks"
              type="search"
              value={view.query}
            />
            <span className="icon is-left">
              <Search aria-hidden="true" className="psl-vault-icon" size={16} />
            </span>
          </div>
          {view.hasQuery ? (
            <button
              aria-label="Clear deck search"
              className="button psl-button-icon psl-deck-library-clear-button"
              onClick={view.clearQuery}
              type="button"
            >
              <X aria-hidden="true" className="psl-vault-icon" size={14} />
            </button>
          ) : null}
        </div>
        <div className="psl-deck-library-color-group">
          <div
            aria-label="Filter decks by color identity"
            className="psl-library-toggle-group psl-deck-library-color-filter"
            role="group"
          >
            {DECK_COLOR_FILTER_SYMBOLS.map((symbol) => {
              const label = `Filter ${COLOR_LABELS[symbol].toLocaleLowerCase()} decks`;
              return (
                <button
                  aria-label={label}
                  aria-pressed={view.colorFilter.includes(symbol)}
                  className="psl-library-toggle-button psl-deck-library-color-pip"
                  key={symbol}
                  onClick={() => view.toggleColorFilter(symbol)}
                  title={label}
                  type="button"
                >
                  <MagicSymbol className="psl-deck-library-color-pip-symbol" symbolClass={COLOR_SYMBOLS[symbol]} />
                </button>
              );
            })}
          </div>
          {view.hasColorFilter ? (
            <button
              aria-label="Clear color filter"
              className="button psl-button-icon psl-deck-library-clear-colors-button"
              onClick={view.clearColorFilter}
              title="Clear color filter"
              type="button"
            >
              <X aria-hidden="true" className="psl-vault-icon" size={14} />
            </button>
          ) : null}
        </div>
        {/* The Sort field is the sort's summary: no "Sorted by…" line (#674). It wraps with its direction. */}
        <div className="psl-deck-library-sort-group">
          <label className="psl-vault-inline-select-label psl-deck-library-sort-control">
            <span>Sort</span>
            <select
              aria-label="Sort decks"
              className="select psl-vault-inline-select"
              onChange={(event) => view.setSortField(event.target.value as DeckLibrarySortField)}
              value={view.sortField}
            >
              {view.sortOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button
            aria-label={sortDirectionLabel}
            className="button psl-button-icon psl-deck-library-direction-button"
            disabled={view.sortField === "position"}
            onClick={view.toggleSortDirection}
            title={sortDirectionLabel}
            type="button"
          >
            {view.sortDirection === "asc" ? (
              <ArrowDownAZ aria-hidden="true" className="psl-vault-icon" size={15} />
            ) : (
              <ArrowUpAZ aria-hidden="true" className="psl-vault-icon" size={15} />
            )}
          </button>
        </div>
      </div>
      <div className="psl-vault-results-bar psl-deck-library-results">
        <div className="psl-vault-results-count">
          {isLoadingDecks ? null : (
            // Counts the decks the search and color filter leave, as the other results bars count (#788).
            <span>
              <b>{view.visibleDecks.length}</b> {view.visibleDecks.length === 1 ? "deck" : "decks"}
            </span>
          )}
        </div>
        {libraryView === "table" && canChangeDecks ? (
          <button className="button psl-deck-library-table-create" onClick={openCreateDeckDialog} type="button">
            <Plus aria-hidden="true" className="psl-vault-icon" size={15} />
            <span>{newDeckLabel}</span>
          </button>
        ) : null}
        {canChangeDecks ? <span className="psl-vault-results-hint">Drop cards on a deck to add them</span> : null}
        {totalPages > 1 ? (
          <nav aria-label="Deck pages" className="psl-vault-source-pagination psl-deck-library-pagination">
            <span className="psl-deck-library-range">{rangeText}</span>
            <button
              aria-label="Previous deck page"
              className="button is-small psl-button-icon"
              disabled={currentPage <= 1}
              onClick={() => view.setPage(currentPage - 1)}
              type="button"
            >
              &lt;
            </button>
            <span>
              Page {currentPage} of {totalPages}
            </span>
            <button
              aria-label="Next deck page"
              className="button is-small psl-button-icon"
              disabled={currentPage >= totalPages}
              onClick={() => view.setPage(currentPage + 1)}
              type="button"
            >
              &gt;
            </button>
          </nav>
        ) : null}
      </div>
      {deckError ? <div className="notification is-warning is-light">{deckError}</div> : null}
      {deckSuccess ? (
        <ToastNotification onDismiss={() => setDeckSuccess(null)} tone="success">
          {deckSuccess}
        </ToastNotification>
      ) : null}
      {libraryView === "table" ? (
        <div className="psl-deck-library-table-region">
          {view.visibleDecks.length > 0 ? (
            <div className="psl-deck-library-table-scroll">
              <DeckLibraryTable
                {...actions}
                columns={DECK_LIBRARY_OPTIONAL_COLUMNS.filter((column) => !hiddenColumns.includes(column.id))}
                deckDropTargetClassName={deckDropTargetClassName}
                decks={view.pageDecks}
                dropSourceCardsIntoDeck={dropSourceCardsIntoDeck}
                enterDeckDropTarget={enterDeckDropTarget}
                leaveDeckDropTarget={leaveDeckDropTarget}
                onSort={view.sortByColumn}
                openDeck={openDeck}
                releaseSourceCardsIntoDeck={releaseSourceCardsIntoDeck}
                sortDirection={view.sortDirection}
                sortField={view.sortField}
              />
            </div>
          ) : null}
          {noMatchStatus}
        </div>
      ) : (
        <div className={`psl-deck-home-grid psl-deck-home-grid-density-${libraryDensity}`}>
          {canChangeDecks ? (
            <button
              className="psl-deck-home-card psl-deck-home-create-card"
              onClick={openCreateDeckDialog}
              type="button"
            >
              <Plus aria-hidden="true" className="psl-vault-icon" size={24} />
              <span>{newDeckLabel}</span>
            </button>
          ) : null}
          {view.pageDecks.map((deck) => (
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
              <DeckActionButtons {...actions} className="psl-deck-home-card-actions" deck={deck} plain />
            </article>
          ))}
          {noMatchStatus}
        </div>
      )}
      {isLoadingDecks && decks.length === 0 ? <p className="psl-vault-empty-state">Loading decks.</p> : null}
    </div>
  );
}
