import { useMemo, type ReactNode } from "react";

import { MagicSymbol } from "../../components/MagicSymbol";
import { COLOR_SYMBOLS } from "./DeckBoxCard";
import { deckAnalytics } from "./deckAnalytics";
import type { DeckCardStack } from "./vaultDeckBuilderTypes";

const COLOR_NAMES = { B: "Black", C: "Colorless", G: "Green", R: "Red", U: "Blue", W: "White" } as const;

// The mockup's composition box (#788): the deck's colors as pips with counts, a vertical mana curve and a plain
// type list. Each row reads "Name: count", so the numbers stay in the text when the bars and pips are decoration.
function AnalyticsChart({
  children,
  heading: Heading,
  listClassName,
  title
}: {
  children: ReactNode;
  heading: "h2" | "h3";
  listClassName: string;
  title: string;
}) {
  return (
    <div className="psl-deck-analytics-chart">
      <Heading className="psl-deck-analytics-title">{title}</Heading>
      <ul aria-label={title} className={`psl-deck-analytics-rows ${listClassName}`} role="list">
        {children}
      </ul>
    </div>
  );
}

// The chart names are h3s under a deck's or pop-up's h2; h2s in a deck's own window, under its h1 (#684).
export function DeckAnalyticsPanel({
  heading = "h3",
  stacks
}: {
  heading?: "h2" | "h3";
  stacks: readonly DeckCardStack[];
}) {
  const { colors, manaValues, types } = useMemo(() => deckAnalytics(stacks), [stacks]);
  if (stacks.length === 0) {
    return null;
  }
  const tallest = Math.max(1, ...manaValues.map((row) => row.count));
  return (
    <details className="psl-deck-analytics" open>
      <summary className="psl-deck-analytics-summary">Deck composition</summary>
      <div className="psl-deck-analytics-charts">
        <AnalyticsChart heading={heading} listClassName="psl-deck-analytics-colors" title="Colors">
          {colors
            .filter((row) => row.count > 0)
            .map((row) => (
              <li key={row.label}>
                <MagicSymbol className="psl-deck-analytics-pip" symbolClass={COLOR_SYMBOLS[row.label]} />
                <span className="is-sr-only">{`${COLOR_NAMES[row.label]}: `}</span>
                <span>{row.count}</span>
              </li>
            ))}
        </AnalyticsChart>
        <AnalyticsChart heading={heading} listClassName="psl-deck-analytics-curve" title="Mana value curve">
          {manaValues.map((row) => (
            <li key={row.label}>
              <span
                aria-hidden="true"
                className="psl-deck-analytics-bar"
                data-count={row.count || undefined}
                style={{ height: `${(row.count / tallest) * 100}%` }}
              />
              <span>{row.label}</span>
              <span className="is-sr-only">{`: ${row.count}`}</span>
            </li>
          ))}
        </AnalyticsChart>
        <AnalyticsChart heading={heading} listClassName="psl-deck-analytics-types" title="Card types">
          {types.map((row) => (
            <li key={row.label}>
              <span>{row.label}</span>
              <span className="is-sr-only">: </span>
              <b>{row.count}</b>
            </li>
          ))}
        </AnalyticsChart>
      </div>
    </details>
  );
}
