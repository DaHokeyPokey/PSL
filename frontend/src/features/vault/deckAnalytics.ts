import { cardTypeTags } from "./VaultCardPresentation";
import { groupDeckCards } from "./deckCardGrouping";

const MANA_COLORS = ["W", "U", "B", "R", "G", "C"] as const;
export const MANA_VALUE_BUCKETS = ["0", "1", "2", "3", "4", "5", "6", "7+"] as const;

interface DeckAnalyticsStack {
  card: { colors: readonly string[]; manaValue: string; typeLine: string };
  quantity: number;
}

// Counts are draft quantities. Colors follow the Deck mana filter: a card adds to every color it has, and a card
// with none is colorless. Lands stay out of colors and curve so basics don't swamp them; they still count as a type.
export function deckAnalytics(stacks: readonly DeckAnalyticsStack[]) {
  const colors = MANA_COLORS.map((label) => ({ count: 0, label }));
  const manaValues = MANA_VALUE_BUCKETS.map((label) => ({ count: 0, label }));

  for (const { card, quantity } of stacks) {
    if (cardTypeTags(card.typeLine.split("//")[0] ?? null).includes("Land")) {
      continue;
    }
    for (const color of colors) {
      if (color.label === "C" ? card.colors.length === 0 : card.colors.includes(color.label)) {
        color.count += quantity;
      }
    }
    // A missing or non-numeric mana value indexes NaN and stays off the curve.
    const bucket = manaValues[Math.min(Math.floor(Number.parseFloat(card.manaValue)), 7)];
    if (bucket) {
      bucket.count += quantity;
    }
  }

  const types = groupDeckCards(stacks).map(({ items, name }) => ({
    count: items.reduce((total, item) => total + item.quantity, 0),
    label: name
  }));

  return { colors, manaValues, types };
}
