import type { CSSProperties } from "react";

import type { ProfileDeckSummary, SeasonDeckStats } from "../../api/decks";
import { MagicSymbol, type MagicSymbolClass } from "../../components/MagicSymbol";
import { CardImage, deckCardCountLabel, vaultCardArtUri } from "./VaultCardPresentation";

export type DeckBoxContext = "profile" | "season";

export type DeckBoxCardDeck = Pick<
  ProfileDeckSummary,
  "id" | "name" | "cardCount" | "minimumLegalCardCount" | "representativeCard" | "colorIdentity"
> & {
  // Season decks only; profile decks have no match stats.
  stats?: SeasonDeckStats | null;
};

export interface DeckBoxCardProps {
  context: DeckBoxContext;
  deck: DeckBoxCardDeck;
  onOpen: (deckId: string) => void;
}

export type ColorIdentitySymbol = keyof typeof COLOR_SYMBOLS;

export const COLOR_SYMBOLS = {
  B: "ms-b",
  C: "ms-c",
  G: "ms-g",
  R: "ms-r",
  U: "ms-u",
  W: "ms-w"
} as const satisfies Record<string, MagicSymbolClass>;

export const COLOR_LABELS: Record<ColorIdentitySymbol, string> = {
  B: "Black",
  C: "Colorless",
  G: "Green",
  R: "Red",
  U: "Blue",
  W: "White"
};

function isColorIdentitySymbol(value: string): value is ColorIdentitySymbol {
  return Object.prototype.hasOwnProperty.call(COLOR_SYMBOLS, value);
}

// Shared with the Deck Library color filter so filtering matches the pips shown on each deck box.
export function deckBoxIdentitySymbols(colorIdentity: string[]): ColorIdentitySymbol[] {
  const symbols = [
    ...new Set(colorIdentity.map((symbol) => symbol.trim().toUpperCase()).filter(isColorIdentitySymbol))
  ];

  return symbols.length > 0 ? symbols : ["C"];
}

function deckBoxIdentityLabel(symbols: ColorIdentitySymbol[]): string {
  if (symbols.length === 1 && symbols[0] === "C") {
    return "Colorless identity";
  }

  return `${symbols.map((symbol) => COLOR_LABELS[symbol]).join(" and ")} color identity`;
}

// An empty box's tint per identity color (#467); a colorless deck's box is neutral.
const EMPTY_BOX_TINTS: Record<ColorIdentitySymbol, string> = {
  B: "#5c5360",
  C: "#8d9299",
  G: "#4f8a55",
  R: "#b8513d",
  U: "#4d7fb8",
  W: "#d9cfa6"
};

function emptyBoxStyle(symbols: ColorIdentitySymbol[]): CSSProperties {
  const tints = symbols.map((symbol) => EMPTY_BOX_TINTS[symbol]);
  // A gradient needs two stops: one color fades into itself.
  const stops = tints.length > 1 ? tints : [tints[0], tints[0]];
  return { "--psl-deck-box-tint": `linear-gradient(145deg, ${stops.join(", ")})` } as CSSProperties;
}

export function DeckBoxCard({ context, deck, onOpen }: DeckBoxCardProps) {
  const coverCard = deck.representativeCard;
  const imageUrl = coverCard ? vaultCardArtUri(coverCard.imageUris) : null;
  const identitySymbols = deckBoxIdentitySymbols(deck.colorIdentity);
  const identityLabel = deckBoxIdentityLabel(identitySymbols);
  const contextLabel = context === "season" ? "Season" : "Profile";

  return (
    <button
      className={`psl-deck-box-card psl-deck-box-card-${context}`}
      onClick={() => onOpen(deck.id)}
      type="button"
    >
      <span aria-hidden="true" className="psl-deck-box-card-visual">
        <span className="psl-deck-box-card-interior">
          {coverCard && imageUrl ? (
            <CardImage
              alt=""
              className="psl-deck-box-card-art"
              draggable={false}
              loading="lazy"
              manaCost={coverCard.manaCost}
              name={coverCard.name}
              src={imageUrl}
            />
          ) : (
            // An empty or all-land deck has no cover card: an empty box in the deck's colors.
            <span
              className="psl-deck-box-card-empty-box"
              data-identity={identitySymbols.join("")}
              style={emptyBoxStyle(identitySymbols)}
            />
          )}
        </span>
      </span>
      <span className="psl-deck-box-card-content">
        <span className="psl-deck-box-card-name">{deck.name}</span>
        <span className="psl-deck-box-card-count">
          {/* A Collection has no size target (#283). */}
          {deck.minimumLegalCardCount === null
            ? deckCardCountLabel(deck.cardCount)
            : `${deck.cardCount} / ${deck.minimumLegalCardCount} cards`}
        </span>
        {deck.stats?.matchesPlayed ? (
          // The same rounded rate the deck table shows.
          <span className="psl-deck-box-card-record">
            {deck.stats.matchWins}-{deck.stats.matchLosses} · {deck.stats.matchWinRate}
          </span>
        ) : null}
        <span className="psl-deck-box-card-context">{contextLabel}</span>
        <span className="psl-deck-box-card-identity">
          {identitySymbols.map((symbol) => (
            <MagicSymbol
              className="psl-deck-box-card-identity-pip"
              key={symbol}
              symbolClass={COLOR_SYMBOLS[symbol]}
            />
          ))}
          <span className="is-sr-only">{identityLabel}</span>
        </span>
      </span>
    </button>
  );
}
