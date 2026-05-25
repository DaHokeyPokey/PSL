import { Search } from "lucide-react";
import { FormEvent, useState } from "react";

import { ApiClientError } from "../../api/client";
import {
  CardSearchItem,
  CardSearchResponse,
  SetSearchItem,
  SetSearchResponse,
  searchCards,
  searchSets
} from "../../api/cards";

type SearchMode = "cards" | "sets";

export function CardSearchPage() {
  const [mode, setMode] = useState<SearchMode>("cards");
  const [query, setQuery] = useState("");
  const [cardResults, setCardResults] = useState<CardSearchResponse | null>(null);
  const [setResults, setSetResults] = useState<SetSearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedQuery = query.trim();
    if (!normalizedQuery) {
      setError("Enter a card or set name to search.");
      return;
    }

    setError(null);
    setIsSearching(true);
    try {
      if (mode === "cards") {
        setCardResults(await searchCards({ query: normalizedQuery }));
      } else {
        setSetResults(await searchSets({ query: normalizedQuery }));
      }
    } catch (caught) {
      setError(safeSearchError(caught));
    } finally {
      setIsSearching(false);
    }
  }

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Cards</p>
        <h1>Card search</h1>
      </div>

      <div className="buttons has-addons" role="group" aria-label="Search mode">
        <button
          className={`button is-small ${mode === "cards" ? "is-primary" : "is-light"}`}
          onClick={() => setMode("cards")}
          type="button"
        >
          Cards
        </button>
        <button
          className={`button is-small ${mode === "sets" ? "is-primary" : "is-light"}`}
          onClick={() => setMode("sets")}
          type="button"
        >
          Sets
        </button>
      </div>

      <form className="box psl-tool-panel" onSubmit={handleSubmit}>
        <div className="field">
          <label className="label" htmlFor="card-search-query">
            Search cards and sets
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
          <button className="button is-primary" disabled={isSearching} type="submit">
            <Search aria-hidden="true" size={18} />
            <span>{isSearching ? "Searching" : mode === "cards" ? "Search cards" : "Search sets"}</span>
          </button>
        </div>
      </form>

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      {mode === "cards" ? <CardResults results={cardResults} /> : <SetResults results={setResults} />}
    </section>
  );
}

function CardResults({ results }: { results: CardSearchResponse | null }) {
  if (results === null) {
    return <p className="has-text-grey">Search locally stored cards by name, set, or collector number.</p>;
  }

  if (results.items.length === 0) {
    return <div className="notification is-light">No cards found.</div>;
  }

  return (
    <div className="psl-result-list">
      {results.items.map((card) => (
        <article className="box psl-result-item" key={card.id}>
          <div>
            <h2 className="title is-5">{card.name}</h2>
            <p className="subtitle is-6">
              <span>{card.set.name}</span> ({card.set.code.toUpperCase()}) #{card.collectorNumber}
            </p>
            <p>{card.typeLine}</p>
            {card.oracleText ? <p className="is-size-7">{card.oracleText}</p> : null}
          </div>
          <CardBadges card={card} />
        </article>
      ))}
    </div>
  );
}

function CardBadges({ card }: { card: CardSearchItem }) {
  return (
    <div className="tags">
      {card.manaCost ? <span className="tag is-light">{card.manaCost}</span> : null}
      {card.rarity ? <span className="tag is-info is-light">{card.rarity}</span> : null}
      {card.finishes.map((finish) => (
        <span className="tag is-success is-light" key={finish}>
          {finish}
        </span>
      ))}
    </div>
  );
}

function SetResults({ results }: { results: SetSearchResponse | null }) {
  if (results === null) {
    return <p className="has-text-grey">Search locally stored Scryfall sets.</p>;
  }

  if (results.items.length === 0) {
    return <div className="notification is-light">No sets found.</div>;
  }

  return (
    <div className="psl-result-list">
      {results.items.map((set) => (
        <article className="box psl-result-item" key={set.id}>
          <div>
            <h2 className="title is-5">{set.name}</h2>
            <p className="subtitle is-6">
              {set.code.toUpperCase()} · {set.setType}
            </p>
            <p>{set.cardCount === null ? "Card count unavailable" : `${set.cardCount} cards`}</p>
          </div>
        </article>
      ))}
    </div>
  );
}

function safeSearchError(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return "We could not search cards right now.";
}
