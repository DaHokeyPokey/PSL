import { type CSSProperties, type ReactNode, useId } from "react";
import { Link } from "react-router-dom";

import type { SeasonDeckStats } from "../../api/decks";
import type {
  ProfileCurrentSeason,
  ProfileDeckRecord,
  ProfileDeckSpotlight,
  ProfileDetail,
  ProfileLeagueInsights,
  ProfileRecentMatch,
  ProfileSeasonMatch,
  ProfileStreak,
  ProfileVaultSummary
} from "../../api/profile";
import { countLabel, formatCount } from "../../app/formatCount";
import { formatNearbyDate } from "../../app/formatTime";
import { playerName } from "../../app/playerName";
import { todayDateString } from "../../app/sandboxClock";
import { CardGoLink } from "../../components/CardGoLink";
import { ResultDeckCurrentName } from "../results/ResultDeckName";
import { formatScheduleWeekLabel } from "../schedule/ScheduleWeekTable";
import { SeasonInfoList } from "../seasons/SeasonInfoList";
import { COLOR_LABELS } from "../vault/DeckBoxCard";
import { CardImage, vaultCardArtUri } from "../vault/VaultCardPresentation";

export const NO_VALUE = "—";
const VAULT_VALUE_NOT_AVAILABLE = "Not available";

// The Season and Decks tabs' addresses, for the Dashboard's links to them (#707, AID-912).
export const SEASON_TAB_PATH = "/profile?tab=season";
export const DECKS_TAB_PATH = "/profile?tab=decks";

// A panel in the mockups' look: its title over a divider, with a note or a link at the end (#707).
export function ProfilePanel({
  action,
  children,
  className,
  note,
  title
}: {
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  note?: ReactNode;
  title: string;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={className ? `box psl-season-panel ${className}` : "box psl-season-panel"}
    >
      <div className="psl-season-panel-head">
        <h2 className="psl-season-panel-title" id={headingId}>
          {title}
        </h2>
        {note ? <small className="psl-season-panel-note">{note}</small> : null}
        {action ? <span className="psl-season-panel-action">{action}</span> : null}
      </div>
      {children}
    </section>
  );
}

export function ProfileEmpty({ children }: { children: ReactNode }) {
  return <p className="psl-profile-empty">{children}</p>;
}

// "W 2-1" in green, "L Forfeit" in red: a result's own color, the mockups' .res-w and .res-l.
export function ResultText({ children, won }: { children: ReactNode; won: boolean | null }) {
  return (
    <span className={won === null ? "psl-result-none" : won ? "psl-result-win" : "psl-result-loss"}>{children}</span>
  );
}

// "4th of 9": the place bold and the field muted beside it.
export function StandingValue({ standing }: { standing: string | null }) {
  if (!standing) {
    return <>{NO_VALUE}</>;
  }
  const [place, field] = standing.split(" of ");
  return field ? (
    <>
      <b>{place}</b> <small className="psl-profile-strip-unit">of {field}</small>
    </>
  ) : (
    <>{standing}</>
  );
}

// The Dashboard's one line about the season (#707, D-263): the current season, standing, record and this week's match,
// or the season the player waits for, or none.
export function DashboardSummaryRow({ summary }: { summary: ProfileCurrentSeason }) {
  const headingId = useId();
  const seasonName = [summary.seasonName, summary.allowedSet?.name].filter(Boolean).join(" · ");
  const separator = (
    <span aria-hidden="true" className="psl-profile-sep">
      ·
    </span>
  );
  let facts: ReactNode;
  if (summary.state === "upcoming" && summary.seasonName) {
    facts = (
      <>
        {separator}
        <span>
          {summary.startDate ? `Starts ${formatNearbyDate(summary.startDate, todayDateString())}` : "Start date not set"}
        </span>
      </>
    );
  } else if (
    summary.state === "current" &&
    summary.seasonName &&
    // A player in the season: their progress, or at least this week's pairing.
    (summary.seasonProgress || summary.opponent || summary.hasBye)
  ) {
    facts = (
      <>
        {separator}
        <span>
          <StandingValue standing={summary.currentStanding} />
        </span>
        {separator}
        <b>{summary.currentRecord ?? "0-0"}</b>
        {separator}
        <span>
          <ThisWeek summary={summary} />
        </span>
      </>
    );
  } else if (summary.state === "current" && summary.seasonName) {
    // A season the player only oversees, such as an admin's "Admin access.".
    facts = summary.message ? (
      <>
        {separator}
        <span>{summary.message}</span>
      </>
    ) : null;
  }
  return (
    <section
      aria-label={facts === undefined ? "Season" : undefined}
      aria-labelledby={facts === undefined ? undefined : headingId}
      className="box psl-profile-summary-row"
    >
      {facts === undefined ? (
        <span className="psl-profile-muted">Not in a season right now</span>
      ) : (
        <>
          <h2 className="psl-season-panel-title" id={headingId}>
            {seasonName}
          </h2>
          {facts}
        </>
      )}
      <CardGoLink className="psl-profile-summary-link" to={SEASON_TAB_PATH}>
        Season details
      </CardGoLink>
    </section>
  );
}

// "W 2-1", "L Forfeit", "No result yet"; a bye has none.
export function seasonMatchResult(match: ProfileSeasonMatch): string {
  if (match.result === null) {
    return match.isBye ? "" : "No result yet";
  }
  // A forfeit plays no games.
  return `${match.result} ${match.isForfeit ? "Forfeit" : `${match.gameWins}-${match.gameLosses}`}`;
}

// This week's opponent and the match's result; it stays after the match is played (#708).
export function thisWeekMatch({ opponent, seasonProgress }: ProfileCurrentSeason) {
  return opponent ? (seasonProgress?.matches.find((candidate) => candidate.matchId === opponent.matchId) ?? null) : null;
}

function ThisWeek({ summary }: { summary: ProfileCurrentSeason }) {
  if (!summary.opponent) {
    return <>{summary.hasBye ? "Bye this week" : "This week: Not available"}</>;
  }
  const match = thisWeekMatch(summary);
  return (
    <>
      This week vs {playerName(summary.opponent)}
      {match ? (
        <>
          {": "}
          <ResultText won={match.result === null ? null : match.result === "W"}>{seasonMatchResult(match)}</ResultText>
        </>
      ) : null}
    </>
  );
}

function ringStyle(winRate: string): CSSProperties {
  return { "--psl-win-rate": winRate } as CSSProperties;
}

// A win-rate ring; with no matches it is neutral and says so, with no "0%" (#681).
export function WinRateRing({
  caption,
  label,
  matches,
  rate
}: {
  caption: string;
  label: string;
  matches: number;
  rate: string;
}) {
  if (matches === 0) {
    return (
      <div aria-label={`${label}: no matches yet`} className="psl-profile-ring is-empty" role="img">
        <span>No matches yet</span>
      </div>
    );
  }
  return (
    <div aria-label={label} className="psl-profile-ring" role="img" style={ringStyle(rate)}>
      <span>
        {rate}
        <small>{caption}</small>
      </span>
    </div>
  );
}

function record(wins: number, losses: number): string {
  return wins + losses === 0 ? NO_VALUE : `${wins}W - ${losses}L`;
}

function numberOrNone(value: number | null): string {
  return value === null ? NO_VALUE : String(value);
}

// League with Insights (#707, D-264): finished seasons, so it can differ from Recent form, which counts this one too.
export function DashboardLeaguePanel({
  insights,
  isPhone = false,
  leagueStats,
  playoffStats,
  spotlight
}: Pick<ProfileDetail, "leagueStats" | "playoffStats"> & {
  insights: ProfileLeagueInsights;
  // A phone shows the mockup's short League: the career ring, the record and the best finish (frame 6).
  isPhone?: boolean;
  spotlight: ProfileDeckSpotlight | null;
}) {
  const careerMatches = leagueStats.careerWins + leagueStats.careerLosses;
  const playoffMatches = playoffStats.wins + playoffStats.losses;
  const careerRecord = record(leagueStats.careerWins, leagueStats.careerLosses);
  const bestFinish = leagueStats.bestRegularSeasonFinish ?? NO_VALUE;
  const careerRows = isPhone
    ? [
        { label: "Career", value: careerRecord },
        { label: "Best finish", value: bestFinish }
      ]
    : [
        { label: "Career record", value: careerRecord },
        { label: "Most wins in a season", value: careerMatches === 0 ? NO_VALUE : numberOrNone(leagueStats.mostWinsInASeason) },
        { label: "Best regular season finish", value: bestFinish },
        { label: "Longest win streak", value: careerMatches === 0 ? NO_VALUE : numberOrNone(leagueStats.longestWinStreak) }
      ];
  return (
    <ProfilePanel note={isPhone ? undefined : "Finished seasons, playoffs included"} title="League">
      <div className="psl-profile-ring-row">
        <WinRateRing
          caption="win rate"
          label={`Career win rate ${leagueStats.careerWinRate} with ${countLabel(leagueStats.careerWins, "win")} and ${countLabel(leagueStats.careerLosses, "loss", "losses")}`}
          matches={careerMatches}
          rate={leagueStats.careerWinRate}
        />
        <SeasonInfoList className="psl-profile-kv" rows={careerRows} />
      </div>
      {isPhone ? null : (
        <>
          <div className="psl-profile-ring-row">
            <WinRateRing
              caption="playoffs"
              label={`Playoff win rate ${playoffStats.winRate} with record ${playoffStats.wins}-${playoffStats.losses}`}
              matches={playoffMatches}
              rate={playoffStats.winRate}
            />
            <SeasonInfoList
              className="psl-profile-kv"
              rows={[
                { label: "Playoff appearances", value: numberOrNone(playoffStats.appearances) },
                { label: "Playoff record", value: record(playoffStats.wins, playoffStats.losses) },
                { label: "Championships", value: numberOrNone(playoffStats.championships) },
                // The server has sent it all along; nothing showed it before #707.
                { label: "Best playoff finish", value: playoffStats.bestPlayoffFinish ?? NO_VALUE }
              ]}
            />
          </div>
          <div className="psl-profile-block">
            <h3 className="psl-profile-block-title">Insights</h3>
            <DashboardLeagueInsights insights={insights} spotlight={spotlight} />
          </div>
        </>
      )}
    </ProfilePanel>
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
  if (!spotlight && !insights.mostPlayedColor && !insights.toughestOpponent && !insights.sweepRate) {
    return <ProfileEmpty>Insights appear after your first counted matches.</ProfileEmpty>;
  }
  const opponent = insights.toughestOpponent;
  return (
    <SeasonInfoList
      className="psl-profile-kv"
      rows={[
        {
          label: "Most-played deck",
          value: spotlight ? `${spotlight.name ?? "Unnamed deck"} · ${matchCount(spotlight.stats.matchesPlayed)}` : NO_VALUE
        },
        {
          label: "Most-played color",
          value: insights.mostPlayedColor
            ? `${colorLabel(insights.mostPlayedColor)} · ${matchCount(insights.mostPlayedColorMatches)}`
            : NO_VALUE
        },
        { label: "Toughest opponent", value: opponent ? `${opponent.displayName} · ${opponent.wins}-${opponent.losses}` : NO_VALUE },
        {
          label: "2-0 sweep rate",
          value: insights.sweepRate ? `${insights.sweepRate} · ${insights.sweeps} of ${insights.sweepMatches}` : NO_VALUE
        }
      ]}
    />
  );
}

// The last 10 results with the streaks, then the latest matches; all seasons, playoffs included.
export function DashboardRecentFormPanel({
  isPhone = false,
  matches,
  streak
}: {
  // A phone shows the results strip alone, with the current streak in the head (frame 6).
  isPhone?: boolean;
  matches: ProfileRecentMatch[];
  streak: ProfileStreak;
}) {
  const currentStreak = streak.currentStreakResult ? `${streak.currentStreakResult}${streak.currentStreak}` : null;
  return (
    <ProfilePanel
      note={isPhone ? (currentStreak ? `${currentStreak} current` : undefined) : "All seasons, playoffs included"}
      title="Recent form"
    >
      {streak.recentResults.length === 0 && matches.length === 0 ? (
        <ProfileEmpty>No counted matches yet.</ProfileEmpty>
      ) : (
        <>
          {streak.recentResults.length > 0 ? (
            <div className="psl-profile-block psl-profile-form-row">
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
              {isPhone ? null : (
                <dl className="psl-profile-streak-stats">
                  <div>
                    <dt>current</dt>
                    <dd>{currentStreak ?? NO_VALUE}</dd>
                  </div>
                  <div>
                    <dt>best win</dt>
                    <dd>{streak.bestWinStreak}</dd>
                  </div>
                  <div>
                    <dt>worst losing</dt>
                    <dd>{streak.worstLosingStreak}</dd>
                  </div>
                </dl>
              )}
            </div>
          ) : null}
          {!isPhone && matches.length > 0 ? (
            <div className="psl-season-table-wrap">
              <div className="table-container">
                <table aria-label="Recent matches" className="table is-fullwidth psl-season-table is-tight psl-profile-table">
                  <tbody>
                    {matches.map((match) => {
                      const round = `${match.seasonName} · ${formatScheduleWeekLabel(match.roundLabel)}`;
                      return (
                        <tr key={match.matchId}>
                          <td className="psl-profile-muted">{round}</td>
                          <td>vs {match.opponentDisplayName}</td>
                          <td>
                            {/* A forfeit plays no games. */}
                            <ResultText won={match.won}>
                              {match.won ? "W" : "L"} {match.isForfeit ? "Forfeit" : `${match.gameWins}-${match.gameLosses}`}
                            </ResultText>
                          </td>
                          <td className="psl-profile-muted psl-profile-recent-match-deck">
                            {match.deckName ?? "No deck"}
                            <ResultDeckCurrentName currentName={match.currentDeckName} name={match.deckName} />
                          </td>
                          <td className="psl-profile-go-cell">
                            <Link
                              aria-label={`Match details: ${round} vs ${match.opponentDisplayName}`}
                              className="psl-card-go-link"
                              to={`/seasons/${encodeURIComponent(match.seasonId)}/matches/${encodeURIComponent(match.matchId)}`}
                            >
                              ›
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      )}
    </ProfilePanel>
  );
}

// "7W - 3L · match win rate 70% · game win rate 61%": a season deck's record (#253).
export function deckRecordLine(stats: SeasonDeckStats, long = true): string {
  return [
    `${stats.matchWins}W - ${stats.matchLosses}L`,
    `${long ? "match win rate" : "match"} ${stats.matchWinRate ?? NO_VALUE}`,
    `${long ? "game win rate" : "games"} ${stats.gameWinRate ?? NO_VALUE}`
  ].join(" · ");
}

// A deck's cover: its card's art, else the card's name in a frame (#683), else none.
export function DeckCover({
  card,
  className = "psl-profile-deck-cover"
}: {
  card: ProfileDeckSpotlight["representativeCard"];
  className?: string;
}) {
  const imageUrl = card ? vaultCardArtUri(card.imageUris) : null;
  return card && imageUrl ? (
    <CardImage alt={card.name} className={className} loading="lazy" name={card.name} src={imageUrl} />
  ) : (
    <span className={`${className} is-empty`}>No representative art</span>
  );
}

// One deck record's own key. A deleted deck has no id, and two deleted ones can share a season and a name, so it goes
// by one of its matches, which no other record holds (#707).
export function deckRecordKey(deck: ProfileDeckRecord): string {
  return deck.deckId ?? deck.matches[0]?.matchId ?? `${deck.seasonId}:${deck.name}`;
}

export function DashboardDeckSpotlightPanel({
  setName,
  spotlight
}: {
  // The spotlight season's set, from the season history.
  setName?: string | null;
  spotlight: ProfileDeckSpotlight | null;
}) {
  return (
    <ProfilePanel
      action={<CardGoLink to={DECKS_TAB_PATH}>All decks</CardGoLink>}
      note="Most-played season deck"
      title="Deck spotlight"
    >
      {spotlight ? (
        <div className="psl-profile-block psl-profile-deck-mini is-spotlight">
          <DeckCover card={spotlight.representativeCard} />
          <div>
            <b>{spotlight.name ?? "Unnamed deck"}</b>
            {spotlight.seasonName ? <small>{[spotlight.seasonName, setName].filter(Boolean).join(" · ")}</small> : null}
            <small>{deckRecordLine(spotlight.stats)}</small>
          </div>
        </div>
      ) : (
        <ProfileEmpty>No season deck has a counted match yet.</ProfileEmpty>
      )}
    </ProfilePanel>
  );
}

export function DashboardVaultSummaryPanel({ summary }: { summary: ProfileVaultSummary }) {
  // The value shows once the server knows it.
  const hasValue = summary.totalVaultValueDisplay !== VAULT_VALUE_NOT_AVAILABLE;
  return (
    <ProfilePanel action={<CardGoLink to="/vault">Open Vault</CardGoLink>} title="Vault">
      {summary.cardsAvailable === 0 && summary.decksCreated === 0 ? (
        <ProfileEmpty>Your Vault has no cards or decks yet.</ProfileEmpty>
      ) : (
        <dl className={`psl-stat-strip psl-profile-strip ${hasValue ? "is-four" : ""} psl-profile-strip-last`}>
          <div>
            <dt>Cards available</dt>
            <dd>{formatCount(summary.cardsAvailable)}</dd>
          </div>
          <div>
            <dt>Unique printings</dt>
            <dd>{formatCount(summary.uniquePrintings)}</dd>
          </div>
          <div>
            <dt>Decks created</dt>
            <dd>{formatCount(summary.decksCreated)}</dd>
          </div>
          {hasValue ? (
            <div>
              <dt>Total value</dt>
              <dd>{summary.totalVaultValueDisplay}</dd>
            </div>
          ) : null}
        </dl>
      )}
    </ProfilePanel>
  );
}
