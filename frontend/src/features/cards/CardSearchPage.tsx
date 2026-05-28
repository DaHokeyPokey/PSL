import { Search, X } from "lucide-react";
import { FormEvent, useState } from "react";

import { ApiClientError } from "../../api/client";
import {
  CardSearchItem,
  CardSearchResponse,
  searchCards
} from "../../api/cards";

const COLOR_FILTERS = [
  { label: "White", symbol: "W" },
  { label: "Blue", symbol: "U" },
  { label: "Black", symbol: "B" },
  { label: "Red", symbol: "R" },
  { label: "Green", symbol: "G" }
] as const;

const RARITY_OPTIONS = [
  { label: "Any rarity", value: "" },
  { label: "Common", value: "common" },
  { label: "Uncommon", value: "uncommon" },
  { label: "Rare", value: "rare" },
  { label: "Mythic", value: "mythic" }
];

export function CardSearchPage() {
  const [query, setQuery] = useState("");
  const [setQueryFilter, setSetQueryFilter] = useState("");
  const [selectedColors, setSelectedColors] = useState<string[]>([]);
  const [rarity, setRarity] = useState("");
  const [manaValue, setManaValue] = useState("");
  const [cardResults, setCardResults] = useState<CardSearchResponse | null>(null);
  const [selectedCard, setSelectedCard] = useState<CardSearchItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedQuery = query.trim();
    const normalizedSet = setQueryFilter.trim();
    const normalizedManaValue = manaValue.trim();
    if (!normalizedQuery && !normalizedSet && selectedColors.length === 0 && !rarity && !normalizedManaValue) {
      setError("Enter a card name or at least one filter.");
      return;
    }

    setError(null);
    setSelectedCard(null);
    setIsSearching(true);
    try {
      setCardResults(
        await searchCards({
          colors: selectedColors,
          manaValue: normalizedManaValue,
          query: normalizedQuery,
          rarity,
          setQuery: normalizedSet
        })
      );
    } catch (caught) {
      setError(safeSearchError(caught));
    } finally {
      setIsSearching(false);
    }
  }

  function toggleColor(symbol: string) {
    setSelectedColors((current) =>
      current.includes(symbol)
        ? current.filter((color) => color !== symbol)
        : [...current, symbol]
    );
  }

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Cards</p>
        <h1>Card search</h1>
      </div>

      <form className="box psl-tool-panel psl-card-search-form" onSubmit={handleSubmit}>
        <div className="field psl-card-query-field">
          <label className="label" htmlFor="card-search-query">
            Card name
          </label>
          <div className="control has-icons-left">
            <input
              className="input"
              id="card-search-query"
              maxLength={120}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Lightning Bolt"
              type="search"
              value={query}
            />
            <span className="icon is-left">
              <Search aria-hidden="true" size={18} />
            </span>
          </div>
        </div>

        <div className="field">
          <label className="label" htmlFor="card-search-set">
            Set
          </label>
          <div className="control">
            <input
              className="input"
              id="card-search-set"
              maxLength={120}
              onChange={(event) => setSetQueryFilter(event.target.value)}
              placeholder="Code or name"
              type="search"
              value={setQueryFilter}
            />
          </div>
        </div>

        <div className="field">
          <label className="label" htmlFor="card-search-rarity">
            Rarity
          </label>
          <div className="control">
            <div className="select is-fullwidth">
              <select
                id="card-search-rarity"
                onChange={(event) => setRarity(event.target.value)}
                value={rarity}
              >
                {RARITY_OPTIONS.map((option) => (
                  <option key={option.value || "any"} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="field">
          <label className="label" htmlFor="card-search-mana-value">
            Total mana value
          </label>
          <div className="control">
            <input
              className="input"
              id="card-search-mana-value"
              min="0"
              max="30"
              onChange={(event) => setManaValue(event.target.value)}
              step="1"
              type="number"
              value={manaValue}
            />
          </div>
        </div>

        <fieldset className="field psl-color-field">
          <legend className="label">Color</legend>
          <div className="psl-color-filter-list">
            {COLOR_FILTERS.map((color) => (
              <label
                className={`psl-color-filter ${
                  selectedColors.includes(color.symbol) ? "is-selected" : ""
                }`}
                key={color.symbol}
              >
                <input
                  checked={selectedColors.includes(color.symbol)}
                  onChange={() => toggleColor(color.symbol)}
                  type="checkbox"
                />
                <span className={`psl-color-swatch psl-color-${color.symbol}`} aria-hidden="true" />
                <span>{color.label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="field psl-card-search-actions">
          <button className="button is-primary" disabled={isSearching} type="submit">
            <Search aria-hidden="true" size={18} />
            <span>{isSearching ? "Searching" : "Search cards"}</span>
          </button>
        </div>
      </form>

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      <CardResults results={cardResults} onSelect={setSelectedCard} />
      {selectedCard ? (
        <CardDetailModal card={selectedCard} onClose={() => setSelectedCard(null)} />
      ) : null}
    </section>
  );
}

function CardResults({
  onSelect,
  results
}: {
  onSelect: (card: CardSearchItem) => void;
  results: CardSearchResponse | null;
}) {
  if (results === null) {
    return <p className="has-text-grey">Search locally stored cards by name, set, or collector number.</p>;
  }

  if (results.items.length === 0) {
    return <div className="notification is-light">No cards found.</div>;
  }

  return (
    <div className="psl-card-image-grid">
      {results.items.map((card) => (
        <article className="psl-card-image-result" key={card.id}>
          <button
            aria-label={`View details for ${card.name}`}
            className="psl-card-tile"
            onClick={() => onSelect(card)}
            type="button"
          >
            <CardImage card={card} className="psl-card-tile-image" />
            <span className="psl-card-tile-copy">
              <span className="psl-card-tile-name">{card.name}</span>
              <span className="psl-card-tile-meta">
                {card.set.code.toUpperCase()} #{card.collectorNumber}
              </span>
              <span className="psl-card-tile-tags">
                {card.manaCost ? <span>{card.manaCost}</span> : null}
                {card.rarity ? <span>{formatRarity(card.rarity)}</span> : null}
              </span>
            </span>
          </button>
        </article>
      ))}
    </div>
  );
}

function CardDetailModal({
  card,
  onClose
}: {
  card: CardSearchItem;
  onClose: () => void;
}) {
  return (
    <div className="modal is-active">
      <button
        aria-label="Close card details"
        className="modal-background psl-modal-background-button"
        onClick={onClose}
        type="button"
      />
      <section
        aria-label={`${card.name} details`}
        aria-modal="true"
        className="modal-card psl-card-modal"
        role="dialog"
      >
        <header className="modal-card-head">
          <div>
            <h2 className="modal-card-title">{card.name}</h2>
            <p className="subtitle is-6">
              {card.set.name} ({card.set.code.toUpperCase()}) #{card.collectorNumber}
            </p>
          </div>
          <button aria-label="Close card details" className="delete" onClick={onClose} type="button" />
        </header>
        <div className="modal-card-body psl-card-modal-body">
          <CardImage card={card} className="psl-card-modal-image" />
          <div className="content psl-card-modal-details">
            <p className="has-text-weight-semibold">{card.typeLine ?? "Card"}</p>
            {card.oracleText ? <p>{card.oracleText}</p> : null}
            {card.power || card.toughness ? (
              <p>
                {card.power ?? "-"} / {card.toughness ?? "-"}
              </p>
            ) : null}
            <div className="tags">
              {card.manaCost ? <span className="tag is-light">{card.manaCost}</span> : null}
              {card.rarity ? <span className="tag is-info is-light">{formatRarity(card.rarity)}</span> : null}
              {card.colors.map((color) => (
                <span className="tag is-light" key={color}>
                  {color}
                </span>
              ))}
              {card.finishes.map((finish) => (
                <span className="tag is-success is-light" key={finish}>
                  {finish}
                </span>
              ))}
            </div>
            {card.keywords.length > 0 ? (
              <p className="is-size-7">Keywords: {card.keywords.join(", ")}</p>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}

function CardImage({ card, className }: { card: CardSearchItem; className: string }) {
  const imageUrl =
    imageUri(card, "normal") ?? imageUri(card, "large") ?? imageUri(card, "small") ?? imageUri(card, "png");
  if (!imageUrl) {
    return (
      <span className={`${className} psl-card-image-empty`} role="img" aria-label={card.name}>
        No image
      </span>
    );
  }

  return <img alt={card.name} className={className} loading="lazy" src={imageUrl} />;
}

function imageUri(card: CardSearchItem, key: string): string | null {
  const value = card.imageUris[key];
  return typeof value === "string" ? value : null;
}

function formatRarity(rarity: string): string {
  return rarity.charAt(0).toUpperCase() + rarity.slice(1);
}

function safeSearchError(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return "We could not search cards right now.";
}
