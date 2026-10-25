import { ArrowDownAZ, ArrowUpAZ, Copy, Search, Trash2, WalletCards, X } from "lucide-react";
import type { DragEvent, MouseEvent, ReactNode } from "react";

import { ToastNotification } from "../../components/ToastNotification";
import { DeckBoxCard } from "./DeckBoxCard";
import { LibraryToolbar } from "./LibraryPrimitives";
import { vaultDeckTotalCardCount } from "./VaultCardPresentation";
import { DECK_LIBRARY_SORT_OPTIONS, type DeckLibrarySortField, useDeckLibraryView } from "./useDeckLibraryView";
import type { VaultDeck } from "./vaultDeckBuilderTypes";

export interface DeckLibraryPanelProps {
  deckDropTargetClassName: (deckId: string) => string;
  deckError: string | null;
  deckSuccess: string | null;
  decks: VaultDeck[];
  dropSourceCardsIntoDeck: (event: DragEvent<HTMLElement>, deckId: string) => void;
  enterDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  handleCopyDeck: (deckToCopy: VaultDeck) => Promise<void>;
  headerActions: ReactNode;
  isCopyingDeck: boolean;
  isDeletingDeck: boolean;
  isLoadingDecks: boolean;
  isSeasonWorkspace: boolean;
  leaveDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  openCreateDeckDialog: () => void;
  openDeck: (deckId: string) => void;
  openDeleteDeckDialog: (deckToDelete: VaultDeck) => void;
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
  openCreateDeckDialog,
  openDeck,
  openDeleteDeckDialog,
  releaseSourceCardsIntoDeck,
  setDeckSuccess
}: DeckLibraryPanelProps) {
  const view = useDeckLibraryView(decks);
  const sortDirectionLabel = `Sort direction: ${view.sortDirection === "asc" ? "ascending" : "descending"}`;
  const noDecksMatchSearch = view.isFiltering && view.visibleDecks.length === 0 && decks.length > 0;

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
          <div className="psl-deck-library-sort-group">
            <label className="psl-vault-inline-select-label psl-deck-library-sort-control">
              <span>Sort by</span>
              <select
                aria-label="Sort decks"
                className="select psl-vault-inline-select"
                onChange={(event) => view.setSortField(event.target.value as DeckLibrarySortField)}
                value={view.sortField}
              >
                {DECK_LIBRARY_SORT_OPTIONS.map((option) => (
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
          <span className="psl-deck-library-sort-summary">{view.sortSummary}</span>
        </LibraryToolbar>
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
        {view.visibleDecks.map((deck) => (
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
        {noDecksMatchSearch ? (
          <p className="psl-vault-empty-state psl-deck-home-empty-state">No decks match your search.</p>
        ) : null}
      </div>
      {isLoadingDecks && decks.length === 0 ? <p className="psl-vault-empty-state">Loading decks.</p> : null}
    </section>
  );
}
