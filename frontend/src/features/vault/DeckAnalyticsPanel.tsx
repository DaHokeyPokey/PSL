import { deckAnalytics } from "./deckAnalytics";
import type { DeckCardStack } from "./vaultDeckBuilderTypes";

const COLOR_NAMES = { B: "Black", C: "Colorless", G: "Green", R: "Red", U: "Blue", W: "White" } as const;

interface ChartRow {
  count: number;
  label: string;
}

function AnalyticsChart({ rows, title }: { rows: readonly ChartRow[]; title: string }) {
  const largest = Math.max(1, ...rows.map((row) => row.count));
  return (
    <div className="psl-deck-analytics-chart">
      <h3 className="psl-deck-analytics-title">{title}</h3>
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

export function DeckAnalyticsPanel({ stacks }: { stacks: readonly DeckCardStack[] }) {
  if (stacks.length === 0) {
    return null;
  }
  const { colors, manaValues, types } = deckAnalytics(stacks);
  return (
    <details className="psl-deck-analytics" open>
      <summary className="psl-deck-analytics-summary">Deck composition</summary>
      <div className="psl-deck-analytics-charts">
        <AnalyticsChart rows={colors.map((row) => ({ ...row, label: COLOR_NAMES[row.label] }))} title="Colors" />
        <AnalyticsChart rows={manaValues} title="Mana value curve" />
        <AnalyticsChart rows={types} title="Card types" />
      </div>
    </details>
  );
}
