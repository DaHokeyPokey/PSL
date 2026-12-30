import { useId } from "react";

import type { SeasonDeckMatch } from "../../api/decks";
import { CardGoLink } from "../../components/CardGoLink";

function roundLabel(match: SeasonDeckMatch): string {
  return match.isPlayoff ? `Playoff round ${match.weekNumber}` : `Week ${match.weekNumber}`;
}

// A season deck's matches under its row on the Decks tab (#707; moved here from the Vault's deck library, which
// left them out in #700): the round, the opponent, the result and the match's page.
export function DeckMatchesPanel({ matches, seasonId }: { matches: readonly SeasonDeckMatch[]; seasonId: string }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="psl-deck-matches">
      <h3 className="psl-deck-matches-title" id={headingId}>
        Matches with this deck
      </h3>
      {matches.length === 0 ? (
        <p className="psl-deck-matches-empty">This deck hasn't been played yet.</p>
      ) : (
        <ol className="psl-deck-matches-list" role="list">
          {matches.map((match) => (
            <li className="psl-deck-matches-row" key={match.matchId}>
              <span>{roundLabel(match)}</span>
              <span>vs {match.opponentDisplayName}</span>
              {/* The mockup's .sub-rows b: the letter tells the result, in the text color. */}
              <b>
                {match.won ? "W" : "L"} {match.gameWins}-{match.gameLosses}
              </b>
              <CardGoLink
                aria-label={`Match details: ${roundLabel(match)} vs ${match.opponentDisplayName}`}
                to={`/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(match.matchId)}`}
              >
                Match details
              </CardGoLink>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
