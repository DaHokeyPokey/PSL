import { cardTypeTags } from "./VaultCardPresentation";

// Display order; a card joins the first group whose type its front face has.
const DECK_CARD_TYPE_GROUPS = [
  ["Creature", "Creatures"],
  ["Planeswalker", "Planeswalkers"],
  ["Battle", "Battles"],
  ["Instant", "Instants"],
  ["Sorcery", "Sorceries"],
  ["Artifact", "Artifacts"],
  ["Enchantment", "Enchantments"],
  ["Land", "Lands"]
] as const;

export type DeckCardGroupName = (typeof DECK_CARD_TYPE_GROUPS)[number][1] | "Other";

const DECK_CARD_GROUP_ORDER: readonly DeckCardGroupName[] = [
  ...DECK_CARD_TYPE_GROUPS.map(([, groupName]) => groupName),
  "Other"
];

export function deckCardGroupName(typeLine: string | null): DeckCardGroupName {
  // The front face decides, so a "Sorcery // Land" modal card counts as a sorcery.
  const types = cardTypeTags(typeLine?.split("//")[0] ?? null);
  return DECK_CARD_TYPE_GROUPS.find(([type]) => types.includes(type))?.[1] ?? "Other";
}

export function groupDeckCards<TItem extends { card: { typeLine: string } }>(items: readonly TItem[]) {
  return DECK_CARD_GROUP_ORDER.map((name) => ({
    items: items.filter((item) => deckCardGroupName(item.card.typeLine) === name),
    name
  })).filter((group) => group.items.length > 0);
}
