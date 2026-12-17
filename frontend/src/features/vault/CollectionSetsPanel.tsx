import type { ProfileDeckCollection } from "../../api/decks";
import { formatCount } from "../../app/formatCount";
import { formatLogTime } from "../../app/formatTime";
import { deckCardCountLabel } from "./VaultCardPresentation";

// A Collection's set completion and value (#283), in place of a deck's composition. The value is Scryfall's
// price for each copy's finish in the player's currency, with no conversion (D-170). Drawn as the mockup's two
// columns (#788): each set's "212 / 290" over a bar, then the value.
export function CollectionSetsPanel({ collection }: { collection: ProfileDeckCollection }) {
  const { pricesSyncedAt, unpricedCardCount } = collection;
  const value = new Intl.NumberFormat("en-US", {
    currency: collection.priceCurrency.toUpperCase(),
    style: "currency"
  }).format(Number(collection.value));
  return (
    <details className="psl-deck-analytics psl-collection-sets" open>
      <summary className="psl-deck-analytics-summary">Set completion</summary>
      <div className="psl-collection-sets-body">
        <ul aria-label="Set completion" className="psl-collection-sets-list" role="list">
          {collection.sets.map(({ cardCount, ownedPrintingCount, set }) => (
            // X different printings owned, out of Y in the set; X cards when Scryfall has no count.
            <li key={set.id}>
              <span className="psl-collection-sets-row">
                <span>{set.name}</span>
                <span className="is-sr-only">: </span>
                <b>
                  {cardCount === null
                    ? deckCardCountLabel(ownedPrintingCount)
                    : `${formatCount(ownedPrintingCount)} / ${formatCount(cardCount)}`}
                </b>
              </span>
              {cardCount === null ? null : (
                <span aria-hidden="true" className="psl-active-deck-meter">
                  <i style={{ width: `${Math.min(100, (ownedPrintingCount / Math.max(1, cardCount)) * 100)}%` }} />
                </span>
              )}
            </li>
          ))}
        </ul>
        <div className="psl-collection-sets-value">
          <p>
            <b>{`Value ${value}`}</b>
          </p>
          {unpricedCardCount > 0 ? (
            <p>{`${deckCardCountLabel(unpricedCardCount)} ${unpricedCardCount === 1 ? "has" : "have"} no price`}</p>
          ) : null}
          {/* The mockup's line (AID-699); the sync's time is its title. */}
          {pricesSyncedAt ? <p title={formatLogTime(pricesSyncedAt)}>Prices from the last Scryfall sync</p> : null}
        </div>
      </div>
    </details>
  );
}
