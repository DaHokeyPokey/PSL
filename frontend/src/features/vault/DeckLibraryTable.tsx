import { ArrowDown, ArrowUp, Copy, Download, ImageIcon, Pencil, Trash2 } from "lucide-react";
import type { DragEvent, MouseEvent, ReactNode } from "react";

import { formatCount } from "../../app/formatCount";
import { formatLocalDate } from "../../app/formatTime";
import { MagicSymbol } from "../../components/MagicSymbol";
import { COLOR_LABELS, COLOR_SYMBOLS, deckBoxIdentitySymbols, type ColorIdentitySymbol } from "./DeckBoxCard";
import { MANA_VALUE_BUCKETS } from "./deckAnalytics";
import type { DeckLibraryColumn, DeckLibraryColumnId, DeckLibrarySortDirection, DeckLibrarySortField } from "./useDeckLibraryView";
import { CardImage, vaultCardImageUri, vaultDeckTotalCardCount } from "./VaultCardPresentation";
import type { VaultDeck } from "./vaultDeckBuilderTypes";

// What each deck box and table row offers (#674): rename, change cover (not on a Collection), export, copy, delete.
export interface DeckActionHandlers {
  handleCopyDeck: (deckToCopy: VaultDeck) => void;
  isCopyingDeck: boolean;
  isDeletingDeck: boolean;
  // An archived season's decks only export (#914), as do those of a season not read yet.
  isSeasonLocked?: boolean;
  openDeckCoverDialog: (deckToCover: VaultDeck) => void;
  openDeckExport: (deckToExport: VaultDeck) => void;
  openDeleteDeckDialog: (deckToDelete: VaultDeck) => void;
  openRenameDeckDialog: (deckToRename: VaultDeck) => void;
}

export function DeckActionButtons({
  className,
  deck,
  handleCopyDeck,
  isCopyingDeck,
  isDeletingDeck,
  isSeasonLocked = false,
  openDeckCoverDialog,
  openDeckExport,
  openDeleteDeckDialog,
  openRenameDeckDialog,
  plain = false
}: DeckActionHandlers & {
  className: string;
  deck: VaultDeck;
  // A deck box's actions are small plain icons inside the box (#788); a table row's are icon buttons.
  plain?: boolean;
}) {
  const action = (label: string, title: string, icon: ReactNode, onClick: () => void, disabled = false, danger = false) => (
    <button
      aria-label={label}
      className={plain ? (danger ? "psl-icon-action is-danger" : "psl-icon-action") : "button psl-button-icon"}
      disabled={disabled}
      onClick={(event) => {
        // A row or deck box opens its deck on click; its actions don't.
        event.stopPropagation();
        onClick();
      }}
      title={title}
      type="button"
    >
      {icon}
    </button>
  );
  const exportAction = action(
    `Export ${deck.name}`,
    "Export",
    <Download aria-hidden="true" className="psl-vault-icon" size={14} />,
    () => openDeckExport(deck)
  );
  if (isSeasonLocked) {
    return <div className={className}>{exportAction}</div>;
  }
  return (
    <div className={className}>
      {action(`Rename ${deck.name}`, "Rename", <Pencil aria-hidden="true" className="psl-vault-icon" size={14} />, () =>
        openRenameDeckDialog(deck)
      )}
      {/* A Collection keeps the default cover (#283). */}
      {deck.isCollection
        ? null
        : action(
            `Change cover of ${deck.name}`,
            "Change cover",
            <ImageIcon aria-hidden="true" className="psl-vault-icon" size={14} />,
            () => openDeckCoverDialog(deck)
          )}
      {exportAction}
      {action(
        `Copy ${deck.name}`,
        isCopyingDeck ? "Copying…" : "Copy",
        <Copy aria-hidden="true" className="psl-vault-icon" size={14} />,
        () => void handleCopyDeck(deck),
        isCopyingDeck
      )}
      {action(
        `Delete ${deck.name}`,
        isDeletingDeck ? "Deleting…" : "Delete",
        <Trash2 aria-hidden="true" className="psl-vault-icon" size={14} />,
        () => openDeleteDeckDialog(deck),
        isDeletingDeck,
        true
      )}
    </div>
  );
}

export interface DeckLibraryTableProps extends DeckActionHandlers {
  // Visible optional columns, in display order; Deck and Actions always show.
  columns: readonly DeckLibraryColumn[];
  deckDropTargetClassName: (deckId: string) => string;
  decks: VaultDeck[];
  dropSourceCardsIntoDeck: (event: DragEvent<HTMLElement>, deckId: string) => void;
  enterDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  leaveDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  onSort: (field: DeckLibrarySortField) => void;
  openDeck: (deckId: string) => void;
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
  }
}

const NUMBER_COLUMNS: ReadonlySet<DeckLibraryColumnId> = new Set(["cards", "minimum"]);

export function DeckLibraryTable({
  columns,
  deckDropTargetClassName,
  decks,
  dropSourceCardsIntoDeck,
  enterDeckDropTarget,
  leaveDeckDropTarget,
  onSort,
  openDeck,
  releaseSourceCardsIntoDeck,
  sortDirection,
  sortField,
  ...actions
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
                <DeckActionButtons {...actions} className="psl-deck-library-table-actions" deck={deck} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
