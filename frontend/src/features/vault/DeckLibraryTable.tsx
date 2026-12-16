import { ArrowDown, ArrowUp, Copy, Pencil, Trash2 } from "lucide-react";
import type { DragEvent, MouseEvent, ReactNode } from "react";

import { formatCount } from "../../app/formatCount";
import { formatLocalDate } from "../../app/formatTime";
import { MagicSymbol } from "../../components/MagicSymbol";
import { COLOR_LABELS, COLOR_SYMBOLS, deckBoxIdentitySymbols, type ColorIdentitySymbol } from "./DeckBoxCard";
import { MANA_VALUE_BUCKETS } from "./deckAnalytics";
import type { DeckLibraryColumn, DeckLibraryColumnId, DeckLibrarySortDirection, DeckLibrarySortField } from "./useDeckLibraryView";
import { CardImage, vaultCardImageUri, vaultDeckTotalCardCount } from "./VaultCardPresentation";
import type { VaultDeck } from "./vaultDeckBuilderTypes";

export interface DeckLibraryTableProps {
  // Visible optional columns, in display order; Deck and Actions always show.
  columns: readonly DeckLibraryColumn[];
  deckDropTargetClassName: (deckId: string) => string;
  decks: VaultDeck[];
  dropSourceCardsIntoDeck: (event: DragEvent<HTMLElement>, deckId: string) => void;
  enterDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  handleCopyDeck: (deckToCopy: VaultDeck) => void;
  isCopyingDeck: boolean;
  isDeletingDeck: boolean;
  leaveDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  onSort: (field: DeckLibrarySortField) => void;
  openDeck: (deckId: string) => void;
  openDeleteDeckDialog: (deckToDelete: VaultDeck) => void;
  openRenameDeckDialog: (deckToRename: VaultDeck) => void;
  releaseSourceCardsIntoDeck: (event: MouseEvent<HTMLElement>, deckId: string) => void;
  sortDirection: DeckLibrarySortDirection;
  sortField: DeckLibrarySortField;
}

// Same wording as the deck-box pips' screen-reader label, so both views announce identity identically.
function identityLabel(symbols: ColorIdentitySymbol[]): string {
  if (symbols.length === 1 && symbols[0] === "C") {
    return "Colorless identity";
  }

  return `${symbols.map((symbol) => COLOR_LABELS[symbol]).join(" and ")} color identity`;
}

// A small bar per mana value, drawn like the deck analytics chart, with the counts in its label.
function ManaCurve({ curve }: { curve: number[] }) {
  const largest = Math.max(1, ...curve);
  const label = `Mana curve: ${MANA_VALUE_BUCKETS.map((bucket, index) => `${bucket}: ${curve[index] ?? 0}`).join(", ")}`;
  return (
    <span aria-label={label} className="psl-deck-library-curve" role="img" title={label}>
      {MANA_VALUE_BUCKETS.map((bucket, index) => (
        <span key={bucket} style={{ height: `${((curve[index] ?? 0) / largest) * 100}%` }} />
      ))}
    </span>
  );
}

function deckCell(columnId: DeckLibraryColumnId, deck: VaultDeck): ReactNode {
  const stats = deck.stats;
  switch (columnId) {
    case "colors": {
      const symbols = deckBoxIdentitySymbols(deck.colorIdentity);
      return (
        <span className="psl-deck-library-table-pips">
          {symbols.map((symbol) => (
            <MagicSymbol className="psl-deck-library-table-pip" key={symbol} symbolClass={COLOR_SYMBOLS[symbol]} />
          ))}
          <span className="is-sr-only">{identityLabel(symbols)}</span>
        </span>
      );
    }
    case "keyCards":
      return (
        <span className="psl-deck-library-table-key-cards">
          {deck.keyCards.map((card) => {
            const imageUrl = vaultCardImageUri(card.imageUris);
            return imageUrl ? (
              <CardImage
                alt={card.name}
                className="psl-deck-library-table-art psl-vault-card-table-art"
                draggable={false}
                key={card.id}
                loading="lazy"
                manaCost={card.manaCost}
                name={card.name}
                src={imageUrl}
                title={card.name}
              />
            ) : (
              <span
                aria-label={card.name}
                className="psl-deck-library-table-art psl-vault-card-table-art psl-deck-library-table-art-empty"
                key={card.id}
                role="img"
                title={card.name}
              />
            );
          })}
        </span>
      );
    case "curve":
      return <ManaCurve curve={deck.manaCurve} />;
    case "cards":
      return formatCount(vaultDeckTotalCardCount(deck));
    case "minimum":
      return deck.deckSize ?? "Collection";
    case "updated":
      return <time dateTime={deck.updatedAt}>{formatLocalDate(deck.updatedAt)}</time>;
    case "matches":
      return stats ? stats.matchesPlayed : "—";
    case "record":
      return stats ? `${stats.matchWins}-${stats.matchLosses}` : "—";
    case "winRate":
      // Match win rate is the main number, with the game win rate beside it (#253).
      return (
        <>
          {stats?.matchWinRate ?? "—"}
          {stats?.matchWinRate && stats.gameWinRate ? (
            <span className="psl-deck-library-table-subtext"> {stats.gameWinRate} games</span>
          ) : null}
        </>
      );
    case "lastPlayed":
      return stats?.lastPlayedAt ? (
        <time dateTime={stats.lastPlayedAt}>{formatLocalDate(stats.lastPlayedAt)}</time>
      ) : (
        "—"
      );
  }
}

const NUMBER_COLUMNS: ReadonlySet<DeckLibraryColumnId> = new Set(["cards", "minimum", "matches", "record"]);

export function DeckLibraryTable({
  columns,
  deckDropTargetClassName,
  decks,
  dropSourceCardsIntoDeck,
  enterDeckDropTarget,
  handleCopyDeck,
  isCopyingDeck,
  isDeletingDeck,
  leaveDeckDropTarget,
  onSort,
  openDeck,
  openDeleteDeckDialog,
  openRenameDeckDialog,
  releaseSourceCardsIntoDeck,
  sortDirection,
  sortField
}: DeckLibraryTableProps) {
  const sortableHeader = (label: string, field: DeckLibrarySortField | undefined, key?: string) => {
    if (!field) {
      return (
        <th key={key} scope="col">
          {label}
        </th>
      );
    }
    const isSorted = field === sortField;
    const Arrow = sortDirection === "asc" ? ArrowUp : ArrowDown;
    return (
      <th aria-sort={isSorted ? (sortDirection === "asc" ? "ascending" : "descending") : undefined} key={key} scope="col">
        <button className="psl-deck-library-table-sort" onClick={() => onSort(field)} type="button">
          {label}
          {isSorted ? <Arrow aria-hidden="true" size={12} /> : null}
        </button>
      </th>
    );
  };

  return (
    <table aria-label="Decks table" className="psl-deck-library-table">
      <thead>
        <tr>
          {sortableHeader("Deck", "name")}
          {columns.map((column) => sortableHeader(column.label, column.sortField, column.id))}
          <th scope="col">Actions</th>
        </tr>
      </thead>
      <tbody>
        {decks.map((deck) => {
          const coverCard = deck.representativeCard;
          const imageUrl = coverCard ? vaultCardImageUri(coverCard.imageUris) : null;

          return (
            // Each row stays a deck drop target, mirroring the grid's deck-box articles.
            <tr
              className={["psl-deck-library-table-row", deckDropTargetClassName(deck.deckId)].filter(Boolean).join(" ")}
              key={deck.deckId}
              onClick={() => openDeck(deck.deckId)}
              onDragEnter={(event) => enterDeckDropTarget(event, deck.deckId)}
              onDragLeave={(event) => leaveDeckDropTarget(event, deck.deckId)}
              onDragOver={(event) => enterDeckDropTarget(event, deck.deckId)}
              onDrop={(event) => dropSourceCardsIntoDeck(event, deck.deckId)}
              onMouseUp={(event) => releaseSourceCardsIntoDeck(event, deck.deckId)}
            >
              <td className="psl-deck-library-table-deck">
                <button
                  aria-label={`Open ${deck.name}`}
                  className="psl-deck-library-table-open"
                  onClick={(event) => {
                    event.stopPropagation();
                    openDeck(deck.deckId);
                  }}
                  type="button"
                >
                  {coverCard && imageUrl ? (
                    <CardImage
                      alt=""
                      className="psl-deck-library-table-art"
                      draggable={false}
                      loading="lazy"
                      manaCost={coverCard.manaCost}
                      name={coverCard.name}
                      src={imageUrl}
                    />
                  ) : (
                    <span aria-hidden="true" className="psl-deck-library-table-art psl-deck-library-table-art-empty" />
                  )}
                  <span className="psl-deck-library-table-name">{deck.name}</span>
                </button>
              </td>
              {columns.map((column) => (
                <td className={NUMBER_COLUMNS.has(column.id) ? "psl-deck-library-table-number" : undefined} key={column.id}>
                  {deckCell(column.id, deck)}
                </td>
              ))}
              <td>
                <div className="psl-deck-library-table-actions">
                  <button
                    aria-label={`Rename ${deck.name}`}
                    className="button psl-vault-toolbar-button psl-deck-home-action-button"
                    onClick={(event) => {
                      event.stopPropagation();
                      openRenameDeckDialog(deck);
                    }}
                    type="button"
                  >
                    <Pencil aria-hidden="true" size={14} />
                    <span>Rename</span>
                  </button>
                  <button
                    aria-label={`Copy ${deck.name}`}
                    className="button psl-vault-toolbar-button psl-deck-home-action-button"
                    disabled={isCopyingDeck}
                    onClick={(event) => {
                      event.stopPropagation();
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
                    onClick={(event) => {
                      event.stopPropagation();
                      openDeleteDeckDialog(deck);
                    }}
                    type="button"
                  >
                    <Trash2 aria-hidden="true" size={14} />
                    <span>{isDeletingDeck ? "Deleting…" : "Delete"}</span>
                  </button>
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
