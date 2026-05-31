import { Search, Trophy, UserRoundPlus } from "lucide-react";
import { FormEvent, useState } from "react";
import { Link } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  SeasonSearchItem,
  SeasonSearchResponse,
  requestSeasonParticipation,
  searchSeasons
} from "../../api/seasons";

export function SeasonSearchPage() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SeasonSearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [joiningSeasonId, setJoiningSeasonId] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedQuery = query.trim();
    if (!normalizedQuery) {
      setError("Enter a season name to search.");
      return;
    }

    setError(null);
    setSuccess(null);
    setIsSearching(true);
    try {
      setResults(await searchSeasons({ query: normalizedQuery }));
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not search seasons right now."));
    } finally {
      setIsSearching(false);
    }
  }

  async function handleRequestJoin(season: SeasonSearchItem) {
    setError(null);
    setSuccess(null);
    setJoiningSeasonId(season.id);
    try {
      await requestSeasonParticipation(season.id);
      setResults((current) =>
        current
          ? {
              ...current,
              items: current.items.map((item) =>
                item.id === season.id
                  ? {
                      ...item,
                      availableActions: item.availableActions.filter(
                        (action) => action !== "request_join"
                      ),
                      userHasPendingJoinRequest: true
                    }
                  : item
              )
            }
          : current
      );
      setSuccess("Join request sent.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not request to join this season."));
    } finally {
      setJoiningSeasonId(null);
    }
  }

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Seasons</p>
        <h1>Season search</h1>
      </div>

      <form className="box psl-tool-panel" onSubmit={handleSubmit}>
        <div className="field">
          <label className="label" htmlFor="season-search-query">
            Search seasons
          </label>
          <div className="control has-icons-left">
            <input
              className="input"
              id="season-search-query"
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
          <span>{isSearching ? "Searching seasons" : "Search seasons"}</span>
        </button>
      </form>

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      {success ? (
        <div className="notification is-success is-light" role="status">
          {success}
        </div>
      ) : null}
      <SeasonSearchResults
        joiningSeasonId={joiningSeasonId}
        onRequestJoin={handleRequestJoin}
        results={results}
      />
    </section>
  );
}

function SeasonSearchResults({
  joiningSeasonId,
  onRequestJoin,
  results
}: {
  joiningSeasonId: string | null;
  onRequestJoin: (season: SeasonSearchItem) => void;
  results: SeasonSearchResponse | null;
}) {
  if (results === null) {
    return <p className="has-text-grey">Search for beta seasons by name.</p>;
  }

  if (results.items.length === 0) {
    return <div className="notification is-light">No seasons found.</div>;
  }

  return (
    <div className="psl-result-list">
      {results.items.map((season) => (
        <article className="box psl-result-item" key={season.id}>
          <div>
            <h2 className="title is-5">{season.name}</h2>
            <p className="subtitle is-6">{season.selectedSet.name}</p>
            <p>
              Starts {formatDate(season.seasonStartDate)}.{" "}
              {season.activeParticipantCount}/{season.participantLimit} participants.
            </p>
            <p>
              Commissioner:{" "}
              {season.commissioner.displayName ?? season.commissioner.username}
            </p>
          </div>
          <div className="psl-action-column">
            <span className="tag is-light">
              <Trophy aria-hidden="true" size={14} />
              {season.status}
            </span>
            {season.userHasPendingInvite ? (
              <span className="tag is-warning is-light">Invite pending</span>
            ) : null}
            {season.userHasPendingJoinRequest ? (
              <span className="tag is-info is-light">Join request pending</span>
            ) : null}
            {season.userIsParticipant ? (
              <Link
                className="button is-small is-primary"
                to={`/seasons/${encodeURIComponent(season.id)}`}
              >
                View {season.name}
              </Link>
            ) : null}
            {season.availableActions.includes("request_join") ? (
              <button
                className="button is-small is-primary"
                disabled={joiningSeasonId === season.id}
                onClick={() => onRequestJoin(season)}
                type="button"
              >
                <UserRoundPlus aria-hidden="true" size={16} />
                <span>
                  {joiningSeasonId === season.id ? "Requesting" : `Request to join ${season.name}`}
                </span>
              </button>
            ) : null}
          </div>
        </article>
      ))}
    </div>
  );
}

export function safeSeasonError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}

function formatDate(value: string): string {
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleDateString();
}
