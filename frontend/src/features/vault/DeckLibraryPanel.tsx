import { ArrowDownAZ, ArrowUpAZ, Copy, ImageIcon, Pencil, Search, Trash2, WalletCards, X } from "lucide-react";
import type { DragEvent, MouseEvent, ReactNode } from "react";

import { MagicSymbol } from "../../components/MagicSymbol";
import { ToastNotification } from "../../components/ToastNotification";
import { COLOR_LABELS, COLOR_SYMBOLS, DeckBoxCard } from "./DeckBoxCard";
import { DeckLibraryTable } from "./DeckLibraryTable";
import {
  LibraryColumnChooser,
  LibraryDensityToggle,
  LibraryToolbar,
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

export interface DeckLibraryPanelProps {
  deckDropTargetClassName: (deckId: string) => string;
  deckError: string | null;
  deckSuccess: string | null;
  decks: VaultDeck[];
  dropSourceCardsIntoDeck: (event: DragEvent<HTMLElement>, deckId: string) => void;
  enterDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  handleCopyDeck: (deckToCopy: VaultDeck) => void;
  headerActions: ReactNode;
  isCopyingDeck: boolean;
  isDeletingDeck: boolean;
  isLoadingDecks: boolean;
  isSeasonWorkspace: boolean;
  leaveDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  libraryDensity: LibraryDensity;
  libraryView: LibraryView;
  onLibraryDensityChange: (density: LibraryDensity) => void;
  onLibraryViewChange: (view: LibraryView) => void;
  openCreateDeckDialog: () => void;
  openDeck: (deckId: string) => void;
  openDeckCoverDialog: (deckToCover: VaultDeck) => void;
  openDeleteDeckDialog: (deckToDelete: VaultDeck) => void;
  openRenameDeckDialog: (deckToRename: VaultDeck) => void;
  releaseSourceCardsIntoDeck: (event: MouseEvent<HTMLElement>, deckId: string) => void;
  setDeckSuccess: (message: string | null) => void;
}

export function DeckLibraryPanel({
  deckDropTargetClassName,
  deckError,
  deckSuccess,
  decks,
  dropSourceCardsIntoDeck,
  enterDeckDropTarget,
  handleCopyDeck,
  headerActions,
  isCopyingDeck,
  isDeletingDeck,
  isLoadingDecks,
  isSeasonWorkspace,
  leaveDeckDropTarget,
  libraryDensity,
  libraryView,
  onLibraryDensityChange,
  onLibraryViewChange,
  openCreateDeckDialog,
  openDeck,
  openDeckCoverDialog,
  openDeleteDeckDialog,
  openRenameDeckDialog,
  releaseSourceCardsIntoDeck,
  setDeckSuccess
}: DeckLibraryPanelProps) {
  const view = useDeckLibraryView(decks, isSeasonWorkspace);
  const [hiddenColumns, toggleColumn] = useDeckLibraryHiddenColumns();
  // Stats columns exist for season decks only.
  const chooserColumns = DECK_LIBRARY_OPTIONAL_COLUMNS.filter((column) => isSeasonWorkspace || !column.seasonOnly);
  const { currentPage, rangeText, totalPages } = view.pagination;
  const sortDirectionLabel = `Sort direction: ${view.sortDirection === "asc" ? "ascending" : "descending"}`;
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
    <section className="psl-deck-home-surface" aria-label="Decks">
      <div className="psl-deck-builder-header">
        <div className="psl-deck-builder-title-block">
          <p className="psl-eyebrow psl-deck-builder-heading-label">Decks</p>
          {isLoadingDecks ? null : (
            // Counts the decks the search and color filter leave.
            <span className="psl-deck-builder-subheading">
              {view.visibleDecks.length} {view.visibleDecks.length === 1 ? "deck" : "decks"}
            </span>
          )}
        </div>
        <div className="psl-vault-card-header-actions">{headerActions}</div>
      </div>
      <div className="psl-deck-library-controls">
        <LibraryToolbar ariaLabel="Deck library toolbar">
          <div className="field psl-vault-search-field psl-deck-library-search">
            <div className="control has-icons-left">
              <input
                aria-label="Search decks"
                className="input"
                id="deck-library-search"
                onChange={(event) => view.setQuery(event.target.value)}
                placeholder="Search decks"
                type="search"
                value={view.query}
              />
              <span className="icon is-left">
                <Search aria-hidden="true" size={16} />
              </span>
            </div>
            {view.hasQuery ? (
              <button
                aria-label="Clear deck search"
                className="button psl-vault-toolbar-button psl-deck-library-clear-button"
                onClick={view.clearQuery}
                type="button"
              >
                <X aria-hidden="true" size={14} />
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
                className="button psl-vault-toolbar-button psl-deck-library-clear-colors-button"
                onClick={view.clearColorFilter}
                title="Clear color filter"
                type="button"
              >
                <X aria-hidden="true" size={14} />
              </button>
            ) : null}
          </div>
          <div className="psl-deck-library-sort-group">
            <label className="psl-vault-inline-select-label psl-deck-library-sort-control">
              <span>Sort by</span>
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
              className="button psl-vault-toolbar-button psl-deck-library-direction-button"
              disabled={view.sortField === "position"}
              onClick={view.toggleSortDirection}
              title={sortDirectionLabel}
              type="button"
            >
              {view.sortDirection === "asc" ? (
                <ArrowDownAZ aria-hidden="true" size={15} />
              ) : (
                <ArrowUpAZ aria-hidden="true" size={15} />
              )}
            </button>
          </div>
          <LibraryViewToggle ariaLabel="Deck library view" onChange={onLibraryViewChange} value={libraryView} />
          <LibraryDensityToggle
            ariaLabel="Deck library density"
            disabled={libraryView === "table"}
            onChange={onLibraryDensityChange}
            value={libraryDensity}
          />
          <span className="psl-deck-library-sort-summary">{view.sortSummary}</span>
        </LibraryToolbar>
      </div>
      {deckError ? <div className="notification is-warning is-light">{deckError}</div> : null}
      {deckSuccess ? (
        <ToastNotification onDismiss={() => setDeckSuccess(null)} tone="success">
          {deckSuccess}
        </ToastNotification>
      ) : null}
      {libraryView === "table" ? (
        <div className="psl-deck-library-table-region">
          <div className="psl-deck-library-table-toolbar">
            <button
              className="button psl-vault-toolbar-button psl-deck-library-table-create"
              onClick={openCreateDeckDialog}
              type="button"
            >
              <WalletCards aria-hidden="true" size={15} />
              <span>{isSeasonWorkspace ? "Create season deck" : "Create deck"}</span>
            </button>
            <LibraryColumnChooser
              columns={chooserColumns}
              hiddenColumns={hiddenColumns}
              onToggleColumn={toggleColumn}
            />
          </div>
          {view.visibleDecks.length > 0 ? (
            <div className="psl-deck-library-table-scroll">
              <DeckLibraryTable
                columns={chooserColumns.filter((column) => !hiddenColumns.includes(column.id))}
                deckDropTargetClassName={deckDropTargetClassName}
                decks={view.pageDecks}
                dropSourceCardsIntoDeck={dropSourceCardsIntoDeck}
                enterDeckDropTarget={enterDeckDropTarget}
                handleCopyDeck={handleCopyDeck}
                isCopyingDeck={isCopyingDeck}
                isDeletingDeck={isDeletingDeck}
                leaveDeckDropTarget={leaveDeckDropTarget}
                onSort={view.sortByColumn}
                openDeck={openDeck}
                openDeleteDeckDialog={openDeleteDeckDialog}
                openRenameDeckDialog={openRenameDeckDialog}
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
          <button
            aria-label="Create deck"
            className="psl-deck-home-card psl-deck-home-create-card"
            onClick={openCreateDeckDialog}
            type="button"
          >
            <WalletCards aria-hidden="true" size={24} />
            <span>{isSeasonWorkspace ? "Season deck" : "Deck"}</span>
          </button>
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
                  representativeCard: deck.representativeCard,
                  stats: deck.stats
                }}
                onOpen={openDeck}
              />
              <div className="psl-deck-home-card-actions">
                <button
                  aria-label={`Rename ${deck.name}`}
                  className="button psl-vault-toolbar-button psl-deck-home-action-button"
                  onClick={() => {
                    openRenameDeckDialog(deck);
                  }}
                  type="button"
                >
                  <Pencil aria-hidden="true" size={14} />
                  <span>Rename</span>
                </button>
                {/* A Collection keeps the default cover (#283). */}
                {deck.isCollection ? null : (
                  <button
                    aria-label={`Change cover of ${deck.name}`}
                    className="button psl-vault-toolbar-button psl-deck-home-action-button"
                    onClick={() => {
                      openDeckCoverDialog(deck);
                    }}
                    type="button"
                  >
                    <ImageIcon aria-hidden="true" size={14} />
                    <span>Cover</span>
                  </button>
                )}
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
                  <span>{isCopyingDeck ? "Copying…" : "Copy"}</span>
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
                  <span>{isDeletingDeck ? "Deleting…" : "Delete"}</span>
                </button>
              </div>
            </article>
          ))}
          {noMatchStatus}
        </div>
      )}
      {totalPages > 1 ? (
        <nav aria-label="Deck pages" className="psl-deck-library-pagination">
          <span className="psl-deck-library-range">{rangeText}</span>
          <button
            aria-label="Previous deck page"
            className="button psl-vault-page-button"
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
            className="button psl-vault-page-button"
            disabled={currentPage >= totalPages}
            onClick={() => view.setPage(currentPage + 1)}
            type="button"
          >
            &gt;
          </button>
        </nav>
      ) : null}
      {isLoadingDecks && decks.length === 0 ? <p className="psl-vault-empty-state">Loading decks.</p> : null}
    </section>
  );
}
