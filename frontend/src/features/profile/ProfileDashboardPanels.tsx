import { Link } from "react-router-dom";

import type {
  ProfileDeckSpotlight,
  ProfileLeagueInsights,
  ProfileRecentMatch,
  ProfileSeasonHistoryRow,
  ProfileStreak,
  ProfileVaultSummary
} from "../../api/profile";
import { COLOR_LABELS } from "../vault/DeckBoxCard";
import { vaultCardImageUri } from "../vault/VaultCardPresentation";

const NO_VALUE = "—";
const VAULT_VALUE_NOT_AVAILABLE = "Not available";

export function DashboardMetricSectionHeader({ id, title }: { id: string; title: string }) {
  return (
    <div className="psl-profile-section-header">
      <div className="psl-profile-section-title-group">
        <h2 id={id}>{title}</h2>
      </div>
    </div>
  );
}

export function LeagueStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="psl-profile-league-stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function DashboardEmpty({ children }: { children: string }) {
  return <p className="psl-profile-league-insights-empty">{children}</p>;
}

export function DashboardVaultSummaryPanel({ summary }: { summary: ProfileVaultSummary }) {
  return (
    <div className="psl-profile-panel-section">
      <DashboardMetricSectionHeader id="dashboard-vault-summary-heading" title="Vault Summary" />
      {summary.cardsAvailable === 0 && summary.decksCreated === 0 ? (
        <DashboardEmpty>Your Vault has no cards or decks yet.</DashboardEmpty>
      ) : (
        <dl className="psl-profile-league-stat-list psl-profile-dashboard-tile-list">
          <LeagueStat label="Cards Available" value={String(summary.cardsAvailable)} />
          <LeagueStat label="Unique Printings" value={String(summary.uniquePrintings)} />
          <LeagueStat label="Decks Created" value={String(summary.decksCreated)} />
          {/* The backend does not price cards yet. */}
          {summary.totalVaultValueDisplay !== VAULT_VALUE_NOT_AVAILABLE ? (
            <LeagueStat label="Total Vault Value" value={summary.totalVaultValueDisplay} />
          ) : null}
        </dl>
      )}
    </div>
  );
}

export function DashboardStreakPanel({ streak }: { streak: ProfileStreak }) {
  return (
    <div className="psl-profile-panel-section">
      <DashboardMetricSectionHeader id="dashboard-streak-heading" title="Recent Form" />
      {streak.recentResults.length === 0 ? (
        <DashboardEmpty>No counted matches yet.</DashboardEmpty>
      ) : (
        <>
          <ol aria-label="Last 10 results, oldest to newest" className="psl-profile-streak-strip">
            {streak.recentResults.map((result, index) => (
              <li
                className={`psl-profile-streak-chip ${result === "W" ? "is-win" : "is-loss"}`}
                key={index}
                title={result === "W" ? "Win" : "Loss"}
              >
                {result}
              </li>
            ))}
          </ol>
          <dl className="psl-profile-league-stat-list psl-profile-dashboard-tile-list">
            <LeagueStat
              label="Current Streak"
              value={
                streak.currentStreakResult
                  ? `${streak.currentStreakResult}${streak.currentStreak}`
                  : NO_VALUE
              }
            />
            <LeagueStat label="Best Win Streak" value={String(streak.bestWinStreak)} />
            <LeagueStat label="Worst Losing Streak" value={String(streak.worstLosingStreak)} />
          </dl>
          <p className="psl-profile-dashboard-note">All seasons, playoffs included.</p>
        </>
      )}
    </div>
  );
}

export function DashboardRecentMatchesPanel({ matches }: { matches: ProfileRecentMatch[] }) {
  return (
    <div className="psl-profile-panel-section">
      <DashboardMetricSectionHeader id="dashboard-recent-matches-heading" title="Recent Matches" />
      {matches.length === 0 ? (
        <DashboardEmpty>No counted matches yet.</DashboardEmpty>
      ) : (
        <ol className="psl-profile-recent-matches">
          {matches.map((match) => (
            <li key={match.matchId}>
              <Link
                className="psl-profile-recent-match"
                to={`/seasons/${match.seasonId}/matches/${match.matchId}`}
              >
                <span className="psl-profile-recent-match-round">
                  {match.seasonName} · {match.roundLabel}
                </span>
                <span className="psl-profile-recent-match-opponent">
                  vs {match.opponentDisplayName}
                </span>
                <span
                  className={`psl-profile-recent-match-result ${match.won ? "is-win" : "is-loss"}`}
                >
                  {match.won ? "W" : "L"}{" "}
                  {/* A forfeit plays no games. */}
                  {match.isForfeit ? "Forfeit" : `${match.gameWins}-${match.gameLosses}`}
                </span>
                <span className="psl-profile-recent-match-deck">{match.deckName ?? "No deck"}</span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function matchCount(count: number): string {
  return count === 1 ? "1 match" : `${count} matches`;
}

function colorLabel(code: string): string {
  return code in COLOR_LABELS ? COLOR_LABELS[code as keyof typeof COLOR_LABELS] : code;
}

export function DashboardLeagueInsights({
  insights,
  spotlight
}: {
  insights: ProfileLeagueInsights;
  // The spotlight deck is the most-played deck.
  spotlight: ProfileDeckSpotlight | null;
}) {
  if (
    !spotlight &&
    !insights.mostPlayedColor &&
    !insights.toughestOpponent &&
    !insights.sweepRate
  ) {
    return (
      <div className="psl-profile-league-insights-panel">
        <DashboardEmpty>Insights appear after your first counted matches.</DashboardEmpty>
      </div>
    );
  }

  const opponent = insights.toughestOpponent;
  return (
    <dl className="psl-profile-league-stat-list psl-profile-league-insights-panel">
      <LeagueStat
        label="Most-Played Deck"
        value={
          spotlight
            ? `${spotlight.name ?? "Unnamed deck"} · ${matchCount(spotlight.stats.matchesPlayed)}`
            : NO_VALUE
        }
      />
      <LeagueStat
        label="Most-Played Color"
        value={
          insights.mostPlayedColor
            ? `${colorLabel(insights.mostPlayedColor)} · ${matchCount(insights.mostPlayedColorMatches)}`
            : NO_VALUE
        }
      />
      <LeagueStat
        label="Toughest Opponent"
        value={opponent ? `${opponent.displayName} · ${opponent.wins}-${opponent.losses}` : NO_VALUE}
      />
      <LeagueStat
        label="2-0 Sweep Rate"
        value={
          insights.sweepRate
            ? `${insights.sweepRate} · ${insights.sweeps} of ${insights.sweepMatches}`
            : NO_VALUE
        }
      />
    </dl>
  );
}

export function DashboardDeckSpotlightPanel({ spotlight }: { spotlight: ProfileDeckSpotlight | null }) {
  const imageUrl = spotlight?.representativeCard
    ? vaultCardImageUri(spotlight.representativeCard.imageUris)
    : null;

  return (
    <div className="psl-profile-panel-section">
      <DashboardMetricSectionHeader id="dashboard-deck-spotlight-heading" title="Deck Spotlight" />
      {spotlight ? (
        <div className="psl-profile-deck-spotlight">
          {imageUrl ? (
            <img
              alt={spotlight.representativeCard?.name ?? ""}
              className="psl-profile-deck-spotlight-art"
              loading="lazy"
              src={imageUrl}
            />
          ) : (
            <span className="psl-profile-deck-spotlight-art is-empty">No representative art</span>
          )}
          <div className="psl-profile-current-season-details">
            <div className="psl-profile-current-season-heading">
              <h3>{spotlight.name ?? "Unnamed deck"}</h3>
              {spotlight.seasonName ? <span>{spotlight.seasonName}</span> : null}
            </div>
            <dl className="psl-profile-league-stat-list psl-profile-dashboard-tile-list">
              <LeagueStat
                label="Record"
                value={`${spotlight.stats.matchWins}W - ${spotlight.stats.matchLosses}L`}
              />
              <LeagueStat label="Match Win Rate" value={spotlight.stats.matchWinRate ?? NO_VALUE} />
              <LeagueStat label="Game Win Rate" value={spotlight.stats.gameWinRate ?? NO_VALUE} />
            </dl>
          </div>
        </div>
      ) : (
        <DashboardEmpty>No season deck has a counted match yet.</DashboardEmpty>
      )}
    </div>
  );
}

const CHART_WIDTH = 320;
const CHART_HEIGHT = 160;
const CHART_LEFT = 40;
const CHART_RIGHT = 12;
const CHART_TOP = 12;
const CHART_BOTTOM = 12;
const CHART_TICKS = [100, 50, 0];

// Hand-rolled SVG (AID-169); the season history table below is its data table.
export function DashboardWinRateTrend({ history }: { history: ProfileSeasonHistoryRow[] }) {
  const seasons = history.filter((row) => row.matchWins + row.matchLosses > 0);
  const plotWidth = CHART_WIDTH - CHART_LEFT - CHART_RIGHT;
  const plotHeight = CHART_HEIGHT - CHART_TOP - CHART_BOTTOM;
  const y = (percent: number) => CHART_TOP + ((100 - percent) / 100) * plotHeight;
  const points = seasons.map((row, index) => ({
    row,
    x:
      seasons.length === 1
        ? CHART_LEFT + plotWidth / 2
        : CHART_LEFT + (index / (seasons.length - 1)) * plotWidth,
    y: y((row.matchWins / (row.matchWins + row.matchLosses)) * 100)
  }));

  return (
    <div className="psl-profile-panel-section">
      <DashboardMetricSectionHeader id="dashboard-win-rate-trend-heading" title="Win Rate By Season" />
      {points.length === 0 ? (
        <DashboardEmpty>No finished seasons yet.</DashboardEmpty>
      ) : (
        <svg
          aria-label={`Match win rate by season, oldest first: ${points
            .map(({ row }) => `${row.seasonName} ${row.matchWinRate ?? NO_VALUE}`)
            .join(", ")}`}
          className="psl-profile-trend-chart"
          role="img"
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        >
          {CHART_TICKS.map((tick) => (
            <g key={tick}>
              <line
                className="psl-profile-trend-grid"
                x1={CHART_LEFT}
                x2={CHART_WIDTH - CHART_RIGHT}
                y1={y(tick)}
                y2={y(tick)}
              />
              <text className="psl-profile-trend-tick" x={CHART_LEFT - 6} y={y(tick)}>
                {tick}%
              </text>
            </g>
          ))}
          {points.length > 1 ? (
            <polyline
              className="psl-profile-trend-line"
              points={points.map((point) => `${point.x},${point.y}`).join(" ")}
            />
          ) : null}
          {points.map((point) => (
            <g key={point.row.seasonId}>
              <circle className="psl-profile-trend-point" cx={point.x} cy={point.y} r={4} />
              {/* A larger invisible target carries the hover tooltip. */}
              <circle className="psl-profile-trend-hit" cx={point.x} cy={point.y} r={12}>
                <title>{`${point.row.seasonName}: ${point.row.matchWinRate ?? NO_VALUE}`}</title>
              </circle>
            </g>
          ))}
        </svg>
      )}
    </div>
  );
}

export function DashboardSeasonHistoryPanel({ history }: { history: ProfileSeasonHistoryRow[] }) {
  return (
    <div className="psl-profile-panel-section">
      <DashboardMetricSectionHeader id="dashboard-season-history-heading" title="Season History" />
      {history.length === 0 ? (
        <DashboardEmpty>No finished seasons yet.</DashboardEmpty>
      ) : (
        <div className="psl-profile-history-table-wrap">
          <table aria-labelledby="dashboard-season-history-heading" className="psl-profile-history-table">
            <thead>
              <tr>
                <th scope="col">Season</th>
                <th scope="col">Set</th>
                <th scope="col">Finish</th>
                <th scope="col">Record</th>
                <th scope="col">Match Win Rate</th>
                <th scope="col">Game Win Rate</th>
                <th scope="col">Playoffs</th>
              </tr>
            </thead>
            <tbody>
              {history.map((row) => (
                <tr key={row.seasonId}>
                  <td>{row.seasonName}</td>
                  <td>{row.setName ?? NO_VALUE}</td>
                  <td>{row.finish ?? NO_VALUE}</td>
                  <td>{`${row.matchWins}-${row.matchLosses}`}</td>
                  <td>{row.matchWinRate ?? NO_VALUE}</td>
                  <td>{row.gameWinRate ?? NO_VALUE}</td>
                  <td>{row.playoffResult ?? NO_VALUE}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
