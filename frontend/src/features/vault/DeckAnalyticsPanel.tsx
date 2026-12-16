import { deckAnalytics } from "./deckAnalytics";
import type { DeckCardStack } from "./vaultDeckBuilderTypes";

const COLOR_NAMES = { B: "Black", C: "Colorless", G: "Green", R: "Red", U: "Blue", W: "White" } as const;

interface ChartRow {
  count: number;
  label: string;
}

function AnalyticsChart({
  heading: Heading,
  rows,
  title
}: {
  heading: "h2" | "h3";
  rows: readonly ChartRow[];
  title: string;
}) {
  const largest = Math.max(1, ...rows.map((row) => row.count));
  return (
    <div className="psl-deck-analytics-chart">
      <Heading className="psl-deck-analytics-title">{title}</Heading>
      <ul aria-label={title} className="psl-deck-analytics-rows" role="list">
        {rows.map((row) => (
          <li className="psl-deck-analytics-row" key={row.label}>
            <span className="psl-deck-analytics-label">{row.label}</span>
            <span className="is-sr-only">: </span>
            <span aria-hidden="true" className="psl-deck-analytics-bar">
              <span style={{ width: `${(row.count / largest) * 100}%` }} />
            </span>
            <span className="psl-deck-analytics-count">{row.count}</span>
          </li>
        ))}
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
  if (stacks.length === 0) {
    return null;
  }
  const { colors, manaValues, types } = deckAnalytics(stacks);
  return (
    <details className="psl-deck-analytics" open>
      <summary className="psl-deck-analytics-summary">Deck composition</summary>
      <div className="psl-deck-analytics-charts">
        <AnalyticsChart
          heading={heading}
          rows={colors.map((row) => ({ ...row, label: COLOR_NAMES[row.label] }))}
          title="Colors"
        />
        <AnalyticsChart heading={heading} rows={manaValues} title="Mana value curve" />
        <AnalyticsChart heading={heading} rows={types} title="Card types" />
      </div>
    </details>
  );
}
