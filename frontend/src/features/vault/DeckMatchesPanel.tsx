import { useId } from "react";
import { Link } from "react-router-dom";

import type { SeasonDeckMatch, SeasonDeckStats } from "../../api/decks";

function roundLabel(match: SeasonDeckMatch): string {
  return match.isPlayoff ? `Playoff round ${match.weekNumber}` : `Week ${match.weekNumber}`;
}

// Match win rate is the main number, with the record and game win rate next to it (#253).
export function MatchRecordLine({ stats }: { stats: SeasonDeckStats }) {
  return (
    <p className="psl-deck-matches-record">
      <strong className="psl-deck-matches-main-rate">{stats.matchWinRate}</strong>
      <span>match win rate</span>
      <span>
        {stats.matchWins}-{stats.matchLosses} record
      </span>
      <span>{stats.gameWinRate ?? "—"} game win rate</span>
    </p>
  );
}

export function DeckMatchesPanel({
  matches,
  seasonId,
  stats
}: {
  matches: readonly SeasonDeckMatch[];
  seasonId: string;
  stats: SeasonDeckStats | null;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="psl-deck-matches">
      <h3 className="psl-deck-matches-title" id={headingId}>
        Matches with this deck
      </h3>
      {matches.length === 0 || !stats ? (
        <p className="psl-deck-matches-empty">This deck hasn't been played yet.</p>
      ) : (
        <>
          <MatchRecordLine stats={stats} />
          <ol className="psl-deck-matches-list" role="list">
            {matches.map((match) => {
              const result = match.won ? "Won" : "Lost";
              const score = `${match.gameWins}-${match.gameLosses}`;
              return (
                <li key={match.matchId}>
                  <Link
                    aria-label={`${roundLabel(match)} vs ${match.opponentDisplayName}: ${result.toLowerCase()} ${score}`}
                    className="psl-deck-matches-row"
                    to={`/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(match.matchId)}`}
                  >
                    <span className="psl-deck-matches-week">{roundLabel(match)}</span>
                    <span className="psl-deck-matches-opponent">vs {match.opponentDisplayName}</span>
                    <span className={`psl-deck-matches-result psl-deck-matches-result-${match.won ? "won" : "lost"}`}>
                      {result}
                    </span>
                    <span className="psl-deck-matches-score">{score}</span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
