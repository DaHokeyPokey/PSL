import { Search, Trophy, UserRoundPlus } from "lucide-react";
import { FormEvent, useState } from "react";
import { Link } from "react-router-dom";

import { LeagueSearchResponse, searchLeagues } from "../../api/leagues";
import { safeLeagueError } from "./LeagueCreatePage";

export function LeagueSearchPage() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LeagueSearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedQuery = query.trim();
    if (!normalizedQuery) {
      setError("Enter a league name to search.");
      return;
    }

    setError(null);
    setIsSearching(true);
    try {
      setResults(await searchLeagues({ query: normalizedQuery }));
    } catch (caught) {
      setError(safeLeagueError(caught, "We could not search leagues right now."));
    } finally {
      setIsSearching(false);
    }
  }

  return (
    <section className="section psl-page-section">
      <div className="level">
        <div className="level-left">
          <div className="content">
            <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Leagues</p>
            <h1>League search</h1>
          </div>
        </div>
        <div className="level-right">
          <Link className="button is-primary" to="/leagues/new">
            <UserRoundPlus aria-hidden="true" size={18} />
            <span>Create league</span>
          </Link>
        </div>
      </div>

      <form className="box psl-tool-panel" onSubmit={handleSubmit}>
        <div className="field">
          <label className="label" htmlFor="league-search-query">
            Search leagues
          </label>
          <div className="control has-icons-left">
            <input
              className="input"
              id="league-search-query"
              maxLength={120}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Friday Sealed"
              type="search"
              value={query}
            />
            <span className="icon is-left">
              <Search aria-hidden="true" size={18} />
            </span>
          </div>
        </div>
        <button className="button is-primary" disabled={isSearching} type="submit">
          <Search aria-hidden="true" size={18} />
          <span>{isSearching ? "Searching leagues" : "Search leagues"}</span>
        </button>
      </form>

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      <LeagueSearchResults results={results} />
    </section>
  );
}

function LeagueSearchResults({ results }: { results: LeagueSearchResponse | null }) {
  if (results === null) {
    return <p className="has-text-grey">Search for beta leagues by name.</p>;
  }

  if (results.items.length === 0) {
    return <div className="notification is-light">No leagues found.</div>;
  }

  return (
    <div className="psl-result-list">
      {results.items.map((league) => (
        <article className="box psl-result-item" key={league.id}>
          <div>
            <h2 className="title is-5">{league.name}</h2>
            <p className="subtitle is-6">{league.selectedSet.name}</p>
            <p>
              Starts {formatDate(league.seasonStartDate)}. {league.activeMemberCount}/
              {league.leagueSizeLimit} members.
            </p>
            <p>
              Commissioner:{" "}
              {league.commissioner.displayName ?? league.commissioner.username}
            </p>
          </div>
          <div className="psl-action-column">
            <span className="tag is-light">
              <Trophy aria-hidden="true" size={14} />
              {league.status}
            </span>
            {league.userHasPendingInvite ? (
              <span className="tag is-warning is-light">Invite pending</span>
            ) : null}
            {league.userIsMember ? (
              <Link
                className="button is-small is-primary"
                to={`/leagues/${encodeURIComponent(league.id)}`}
              >
                View {league.name}
              </Link>
            ) : null}
          </div>
        </article>
      ))}
    </div>
  );
}

function formatDate(value: string): string {
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleDateString();
}
