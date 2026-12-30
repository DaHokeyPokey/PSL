import { ArrowDownAZ, ArrowUpAZ, ChevronDown, ChevronRight } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import { loadProfileSeasonDecks, type ProfileDeckRecord } from "../../api/profile";
import { formatMatchMoment } from "../../app/formatTime";
import { DeckMatchesPanel } from "./DeckMatchesPanel";
import { DeckCover, NO_VALUE, ProfileEmpty } from "./ProfileDashboardPanels";

type DeckSort = "lastPlayed" | "matches" | "record" | "winRate";
const SORT_OPTIONS: readonly { label: string; value: DeckSort }[] = [
  { label: "Last played", value: "lastPlayed" },
  { label: "Matches", value: "matches" },
  { label: "Record", value: "record" },
  { label: "Win rate", value: "winRate" }
];

// Larger first; the direction button turns it around. Ties keep the server's order.
const SORT_VALUES: Record<DeckSort, (deck: ProfileDeckRecord) => number[]> = {
  lastPlayed: (deck) => [deck.stats.lastPlayedAt ? Date.parse(deck.stats.lastPlayedAt) : 0],
  matches: (deck) => [deck.stats.matchesPlayed],
  record: (deck) => [deck.stats.matchWins, -deck.stats.matchLosses],
  winRate: (deck) => [deck.stats.matchesPlayed === 0 ? 0 : deck.stats.matchWins / deck.stats.matchesPlayed]
};

function compareDecks(sort: DeckSort, left: ProfileDeckRecord, right: ProfileDeckRecord): number {
  const [a, b] = [SORT_VALUES[sort](left), SORT_VALUES[sort](right)];
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) {
      return a[index] - b[index];
    }
  }
  return 0;
}

type DecksLoad = { status: "loading" } | { status: "unavailable" } | { message: string; status: "error" } | { decks: ProfileDeckRecord[]; status: "ready" };

// The Decks tab (#707, AID-911): every season deck with counted matches, its record and its matches. It needs the
// season deck read (D-268); without it the tab says so and asks for nothing.
export function ProfileDecksTab({
  canReadSeasonDecks,
  currentDeckId,
  onSeasonFilter,
  seasonFilter,
  seasons
}: {
  canReadSeasonDecks: boolean;
  // The current season's deck: marked and open.
  currentDeckId: string | null;
  onSeasonFilter: (seasonId: string | null) => void;
  seasonFilter: string | null;
  seasons: readonly { id: string; name: string }[];
}) {
  const [load, setLoad] = useState<DecksLoad>(canReadSeasonDecks ? { status: "loading" } : { status: "unavailable" });
  const [sort, setSort] = useState<DeckSort>("lastPlayed");
  const [isAscending, setIsAscending] = useState(false);
  // Opened and closed rows; the current deck starts open.
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (!canReadSeasonDecks) {
      return undefined;
    }
    let isCurrent = true;
    void loadProfileSeasonDecks()
      .then((decks) => {
        if (isCurrent) {
          setLoad({ decks, status: "ready" });
        }
      })
      .catch((caught: unknown) => {
        if (!isCurrent) {
          return;
        }
        // A permission revoked since sign-in answers 403, the same as having none.
        if (caught instanceof ApiClientError && caught.status === 403) {
          setLoad({ status: "unavailable" });
        } else {
          setLoad({
            message: caught instanceof ApiClientError ? caught.userMessage : "We could not load your season decks.",
            status: "error"
          });
        }
      });
    return () => {
      isCurrent = false;
    };
  }, [canReadSeasonDecks]);

  if (load.status === "unavailable") {
    return (
      <div className="box psl-season-panel">
        <ProfileEmpty>Season decks aren't available to your account.</ProfileEmpty>
      </div>
    );
  }
  if (load.status === "error") {
    return (
      <div className="box psl-season-panel">
        <p className="psl-profile-empty" role="alert">
          {load.message}
        </p>
      </div>
    );
  }

  const decks = load.status === "ready" ? load.decks : [];
  const filter = seasons.some((season) => season.id === seasonFilter) ? seasonFilter : null;
  const shown = decks
    .filter((deck) => filter === null || deck.seasonId === filter)
    .map((deck, index) => ({ deck, index }))
    .sort((left, right) => {
      const order = compareDecks(sort, left.deck, right.deck);
      return (order === 0 ? left.index - right.index : isAscending ? order : -order);
    })
    .map(({ deck }) => deck);
  const directionLabel = `Sort direction: ${isAscending ? "ascending" : "descending"}`;
  const rowKey = (deck: ProfileDeckRecord) => deck.deckId ?? `${deck.seasonId}:${deck.name}`;
  const isOpen = (deck: ProfileDeckRecord) => (deck.deckId !== null && deck.deckId === currentDeckId) !== toggled.has(rowKey(deck));

  return (
    <div className="box psl-season-panel">
      {/* The mockup's fields, the name and value inside; the native select over them opens the list (#707). */}
      <div className="psl-profile-deck-filters">
        <label className="psl-profile-field">
          <small aria-hidden="true">Season</small>
          <span aria-hidden="true">{seasons.find((season) => season.id === filter)?.name ?? "All seasons"}</span>
          <select
            aria-label="Season"
            onChange={(event) => onSeasonFilter(event.target.value || null)}
            value={filter ?? ""}
          >
            <option value="">All seasons</option>
            {seasons.map((season) => (
              <option key={season.id} value={season.id}>
                {season.name}
              </option>
            ))}
          </select>
        </label>
        <div className="psl-deck-library-sort-group">
          <label className="psl-profile-field">
            <small aria-hidden="true">Sort</small>
            <span aria-hidden="true">{SORT_OPTIONS.find((option) => option.value === sort)?.label}</span>
            <select
              aria-label="Sort"
              onChange={(event) => setSort(event.target.value as DeckSort)}
              value={sort}
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button
            aria-label={directionLabel}
            className="button psl-button-icon psl-deck-library-direction-button"
            onClick={() => setIsAscending((current) => !current)}
            title={directionLabel}
            type="button"
          >
            {isAscending ? (
              <ArrowDownAZ aria-hidden="true" className="psl-vault-icon" size={15} />
            ) : (
              <ArrowUpAZ aria-hidden="true" className="psl-vault-icon" size={15} />
            )}
          </button>
        </div>
        {load.status === "ready" ? (
          <span className="psl-profile-muted psl-profile-deck-count">
            {shown.length === 1 ? "1 season deck with matches" : `${shown.length} season decks with matches`}
          </span>
        ) : null}
      </div>
      {load.status === "loading" ? (
        <div aria-busy="true" className="psl-profile-loading" />
      ) : shown.length === 0 ? (
        <ProfileEmpty>No season deck has a counted match yet.</ProfileEmpty>
      ) : (
        <div className="psl-season-table-wrap">
          <div className="table-container">
            <table aria-label="Season decks" className="psl-deck-library-table psl-profile-deck-table">
              <thead>
                <tr>
                  <th scope="col">Deck</th>
                  <th scope="col">Season</th>
                  <th className="psl-deck-library-table-number" scope="col">
                    Matches
                  </th>
                  <th className="psl-deck-library-table-number" scope="col">
                    Record
                  </th>
                  <th className="psl-deck-library-table-number psl-profile-hide-phone" scope="col">
                    Match win rate
                  </th>
                  <th className="psl-deck-library-table-number psl-profile-hide-phone" scope="col">
                    Game win rate
                  </th>
                  <th className="psl-deck-library-table-number psl-profile-hide-phone" scope="col">
                    Last played
                  </th>
                  <th scope="col">
                    <span className="is-sr-only">Matches with this deck</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((deck) => {
                  const key = rowKey(deck);
                  const open = isOpen(deck);
                  const isCurrentDeck = deck.deckId !== null && deck.deckId === currentDeckId;
                  return (
                    <Fragment key={key}>
                      <tr className={isCurrentDeck ? "is-viewer" : undefined}>
                        <td>
                          <span className="psl-profile-deck-mini">
                            <DeckCover card={deck.representativeCard} className="psl-profile-deck-cover is-small" />
                            <span>
                              {/* The season's deck library; a deleted deck keeps only its record. */}
                              {deck.deckId ? (
                                <Link
                                  className="psl-profile-deck-name"
                                  to={`/seasons/${encodeURIComponent(deck.seasonId)}/season-vault-deck-builder?open=decks`}
                                >
                                  {deck.name}
                                </Link>
                              ) : (
                                <b className="psl-profile-deck-name">{deck.name}</b>
                              )}
                              {deck.playedAs && deck.playedAs !== deck.name ? (
                                <small>{`renamed from "${deck.playedAs}"`}</small>
                              ) : null}
                            </span>
                          </span>
                        </td>
                        <td>{deck.seasonName}</td>
                        <td className="psl-deck-library-table-number">{deck.stats.matchesPlayed}</td>
                        <td className="psl-deck-library-table-number">{`${deck.stats.matchWins}-${deck.stats.matchLosses}`}</td>
                        <td className="psl-deck-library-table-number psl-profile-hide-phone">
                          {deck.stats.matchWinRate ?? NO_VALUE}
                        </td>
                        <td className="psl-deck-library-table-number psl-profile-hide-phone">
                          {deck.stats.gameWinRate ?? NO_VALUE}
                        </td>
                        <td className="psl-deck-library-table-number psl-profile-hide-phone">
                          {deck.stats.lastPlayedAt ? formatMatchMoment(deck.stats.lastPlayedAt, "date") : NO_VALUE}
                        </td>
                        <td className="psl-profile-go-cell">
                          <button
                            aria-expanded={open}
                            aria-label={`Matches with ${deck.name}`}
                            className="psl-profile-deck-toggle"
                            onClick={() =>
                              setToggled((current) => {
                                const next = new Set(current);
                                if (!next.delete(key)) {
                                  next.add(key);
                                }
                                return next;
                              })
                            }
                            type="button"
                          >
                            {/* The mockup's ▾ and ▸ glyphs, about 11px. */}
                            {open ? <ChevronDown aria-hidden="true" size={11} /> : <ChevronRight aria-hidden="true" size={11} />}
                          </button>
                        </td>
                      </tr>
                      {open ? (
                        <tr className="psl-profile-deck-expand">
                          <td colSpan={8}>
                            <DeckMatchesPanel matches={deck.matches} seasonId={deck.seasonId} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
