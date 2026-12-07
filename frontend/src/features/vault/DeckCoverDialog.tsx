import { useId } from "react";

import { vaultCardArtUri } from "./VaultCardPresentation";
import type { VaultCardSummary, VaultDeck } from "./vaultDeckBuilderTypes";

export type DeckCoverDialogDeck = Pick<
  VaultDeck,
  "coverCardPrintingId" | "isLoaded" | "keyCards" | "name" | "representativeCard" | "savedCards"
>;

export interface DeckCoverDialogProps {
  deck: DeckCoverDialogDeck;
  /** Why the deck's cards did not load; null while they load or once they have. */
  loadError: string | null;
  /** A card in the deck, or null for the default cover. */
  onChoose: (card: VaultCardSummary | null) => void;
  onClose: () => void;
  /** Loads the deck's cards again after a failure. */
  onRetry: () => void;
}

// The deck's saved printings once each, each with its own art: key cards first, then by name (#467).
function deckCoverChoices(deck: DeckCoverDialogDeck): VaultCardSummary[] {
  const printings = [...new Map(deck.savedCards.map(({ card }) => [card.cardId, card])).values()];
  const keyRank = (card: VaultCardSummary) => {
    const rank = deck.keyCards.findIndex((keyCard) => keyCard.name === card.name);
    return rank === -1 ? deck.keyCards.length : rank;
  };
  return printings.sort(
    (first, second) =>
      keyRank(first) - keyRank(second) ||
      first.name.localeCompare(second.name) ||
      first.collectorNumber.localeCompare(second.collectorNumber, undefined, { numeric: true })
  );
}

// The gallery a deck's cover is chosen from (#467); the caller confirms the choice (#361).
export function DeckCoverDialog({ deck, loadError, onChoose, onClose, onRetry }: DeckCoverDialogProps) {
  const headingId = useId();
  const hintId = useId();
  const choices = deckCoverChoices(deck);
  let status: string | null = null;
  if (!deck.isLoaded) {
    status = "Loading the deck's cards.";
  } else if (choices.length === 0) {
    status = "This deck has no cards to choose from.";
  }

  return (
    <div className="psl-vault-modal-backdrop">
      <section
        aria-describedby={hintId}
        aria-labelledby={headingId}
        aria-modal="true"
        className="psl-vault-modal psl-deck-cover-dialog"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            onClose();
          }
        }}
        role="dialog"
      >
        <div className="psl-vault-modal-header">
          <h2 id={headingId}>Change cover</h2>
          <button aria-label="Close cover chooser" className="psl-vault-modal-close" onClick={onClose} type="button">
            X
          </button>
        </div>
        <p className="help" id={hintId}>
          Choose a card from {deck.name} for its deck box.
        </p>
        {!deck.isLoaded && loadError !== null ? (
          <div className="psl-deck-cover-load-error">
            <p className="help is-danger" role="alert">
              {loadError}
            </p>
            <button className="button psl-vault-action-button" onClick={onRetry} type="button">
              Try again
            </button>
          </div>
        ) : status ? (
          <p className="psl-vault-empty-state" role="status">
            {status}
          </p>
        ) : (
          <ul className="psl-deck-cover-gallery" role="list">
            {choices.map((card) => {
              const artUrl = vaultCardArtUri(card.imageUris);
              return (
                <li key={card.cardId}>
                  <button
                    aria-label={`Use ${card.name} (${card.setCode.toUpperCase()} ${card.collectorNumber}) as the cover`}
                    aria-pressed={card.cardId === deck.representativeCard?.id}
                    className="psl-deck-cover-option"
                    onClick={() => onChoose(card)}
                    type="button"
                  >
                    {artUrl ? <img alt="" draggable={false} loading="lazy" src={artUrl} /> : null}
                    <span className="psl-deck-cover-option-name">{card.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="psl-deck-cover-actions">
          <button
            className="button psl-vault-action-button"
            disabled={deck.coverCardPrintingId === null}
            onClick={() => onChoose(null)}
            type="button"
          >
            Use default
          </button>
        </div>
      </section>
    </div>
  );
}
