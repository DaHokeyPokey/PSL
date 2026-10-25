import { Copy, Trash2 } from "lucide-react";
import type { DragEvent, MouseEvent } from "react";

import { MagicSymbol } from "../../components/MagicSymbol";
import { COLOR_LABELS, COLOR_SYMBOLS, deckBoxIdentitySymbols, type ColorIdentitySymbol } from "./DeckBoxCard";
import { vaultCardImageUri, vaultDeckTotalCardCount } from "./VaultCardPresentation";
import type { VaultDeck } from "./vaultDeckBuilderTypes";

export interface DeckLibraryTableProps {
  deckDropTargetClassName: (deckId: string) => string;
  decks: VaultDeck[];
  dropSourceCardsIntoDeck: (event: DragEvent<HTMLElement>, deckId: string) => void;
  enterDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  handleCopyDeck: (deckToCopy: VaultDeck) => Promise<void>;
  isCopyingDeck: boolean;
  isDeletingDeck: boolean;
  leaveDeckDropTarget: (event: DragEvent<HTMLElement>, deckId: string) => void;
  openDeck: (deckId: string) => void;
  openDeleteDeckDialog: (deckToDelete: VaultDeck) => void;
  releaseSourceCardsIntoDeck: (event: MouseEvent<HTMLElement>, deckId: string) => void;
}

const UPDATED_AT_FORMAT = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
  year: "numeric"
});

export function formatDeckUpdatedAt(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? "Unknown" : UPDATED_AT_FORMAT.format(timestamp);
}

// Same wording as the deck-box pips' screen-reader label, so both views announce identity identically.
function identityLabel(symbols: ColorIdentitySymbol[]): string {
  if (symbols.length === 1 && symbols[0] === "C") {
    return "Colorless identity";
  }

  return `${symbols.map((symbol) => COLOR_LABELS[symbol]).join(" and ")} color identity`;
}

export function DeckLibraryTable({
  deckDropTargetClassName,
  decks,
  dropSourceCardsIntoDeck,
  enterDeckDropTarget,
  handleCopyDeck,
  isCopyingDeck,
  isDeletingDeck,
  leaveDeckDropTarget,
  openDeck,
  openDeleteDeckDialog,
  releaseSourceCardsIntoDeck
}: DeckLibraryTableProps) {
  return (
    <table aria-label="Decks table" className="psl-deck-library-table">
      <thead>
        <tr>
          <th scope="col">Deck</th>
          <th scope="col">Colors</th>
          <th scope="col">Cards</th>
          <th scope="col">Minimum</th>
          <th scope="col">Updated</th>
          <th scope="col">Actions</th>
        </tr>
      </thead>
      <tbody>
        {decks.map((deck) => {
          const imageUrl = deck.representativeCard ? vaultCardImageUri(deck.representativeCard.imageUris) : null;
          const symbols = deckBoxIdentitySymbols(deck.colorIdentity);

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
                  {imageUrl ? (
                    <img
                      alt=""
                      className="psl-deck-library-table-art"
                      draggable={false}
                      loading="lazy"
                      src={imageUrl}
                    />
                  ) : (
                    <span aria-hidden="true" className="psl-deck-library-table-art psl-deck-library-table-art-empty" />
                  )}
                  <span className="psl-deck-library-table-name">{deck.name}</span>
                </button>
              </td>
              <td>
                <span className="psl-deck-library-table-pips">
                  {symbols.map((symbol) => (
                    <MagicSymbol className="psl-deck-library-table-pip" key={symbol} symbolClass={COLOR_SYMBOLS[symbol]} />
                  ))}
                  <span className="is-sr-only">{identityLabel(symbols)}</span>
                </span>
              </td>
              <td className="psl-deck-library-table-number">{vaultDeckTotalCardCount(deck)}</td>
              <td className="psl-deck-library-table-number">{deck.deckSize}</td>
              <td>
                <time dateTime={deck.updatedAt}>{formatDeckUpdatedAt(deck.updatedAt)}</time>
              </td>
              <td>
                <div className="psl-deck-library-table-actions">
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
                    <span>{isCopyingDeck ? "Copying Deck" : "Copy Deck"}</span>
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
                    <span>{isDeletingDeck ? "Deleting Deck" : "Delete Deck"}</span>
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
