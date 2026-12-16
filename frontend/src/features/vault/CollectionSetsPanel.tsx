import type { ProfileDeckCollection } from "../../api/decks";
import { formatCount } from "../../app/formatCount";
import { formatLogTime } from "../../app/formatTime";
import { deckCardCountLabel } from "./VaultCardPresentation";

// A Collection's set completion and value (#283), in place of a deck's composition. The value is Scryfall's
// price for each copy's finish in the player's currency, with no conversion (D-170).
export function CollectionSetsPanel({ collection }: { collection: ProfileDeckCollection }) {
  const { pricesSyncedAt, unpricedCardCount } = collection;
  const value = new Intl.NumberFormat("en-US", {
    currency: collection.priceCurrency.toUpperCase(),
    style: "currency"
  }).format(Number(collection.value));
  return (
    <details className="psl-deck-analytics psl-collection-sets" open>
      <summary className="psl-deck-analytics-summary">Set completion</summary>
      <ul aria-label="Set completion" role="list">
        {collection.sets.map(({ cardCount, ownedPrintingCount, set }) => (
          // X different printings owned, out of Y in the set; X cards when Scryfall has no count.
          <li key={set.id}>
            {cardCount === null
              ? `${set.name}: ${deckCardCountLabel(ownedPrintingCount)}`
              : `${set.name}: ${formatCount(ownedPrintingCount)} out of ${formatCount(cardCount)}`}
          </li>
        ))}
      </ul>
      <p>{`Value: ${value}`}</p>
      {unpricedCardCount > 0 ? (
        <p>{`${deckCardCountLabel(unpricedCardCount)} ${unpricedCardCount === 1 ? "has" : "have"} no price`}</p>
      ) : null}
      {pricesSyncedAt ? (
        <p className="help">{`Prices from Scryfall as of the last card sync, ${formatLogTime(pricesSyncedAt)}.`}</p>
      ) : null}
    </details>
  );
}
