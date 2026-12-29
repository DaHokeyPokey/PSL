import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import {
  loadProfileSeason,
  type ProfileCurrentSeason,
  type ProfileDeckRecord,
  type ProfileSeasonDetail,
  type ProfileSeasonHistoryRow,
  type ProfileSeasonProgress,
  type ProfileSeasonTrendPoint
} from "../../api/profile";
import { formatCount } from "../../app/formatCount";
import { formatOptionalDate } from "../../app/formatTime";
import { playerName } from "../../app/playerName";
import { CardGoLink } from "../../components/CardGoLink";
import { Meter } from "../../components/Meter";
import { ResultDeckCurrentName } from "../results/ResultDeckName";
import { formatScheduleWeekLabel } from "../schedule/ScheduleWeekTable";
import {
  DeckCover,
  deckRecordLine,
  NO_VALUE,
  ProfileEmpty,
  ProfilePanel,
  ResultText,
  seasonMatchResult,
  StandingValue,
  thisWeekMatch
} from "./ProfileDashboardPanels";

export interface ProfileSeasonOption {
  id: string;
  label: string;
  // The season's name and set: "Season 3 · Duskmourn (DSK)".
  title: string;
  isCurrent: boolean;
}

function historyTitle(row: ProfileSeasonHistoryRow): string {
  return row.setName
    ? `${row.seasonName} · ${row.setName}${row.setCode ? ` (${row.setCode.toUpperCase()})` : ""}`
    : row.seasonName;
}

// The seasons the player played (#707, AID-910): the current one first when they take part, then the finished ones,
// newest first. During playoffs the current season is finalized already, so it shows once.
export function profileSeasonOptions(
  currentSeason: ProfileCurrentSeason,
  history: readonly ProfileSeasonHistoryRow[]
): ProfileSeasonOption[] {
  const current =
    currentSeason.state === "current" && currentSeason.seasonProgress && currentSeason.seasonId
      ? currentSeason.seasonId
      : null;
  const options: ProfileSeasonOption[] = [];
  if (current) {
    const title = [currentSeason.seasonName, currentSeason.allowedSetDisplay].filter(Boolean).join(" · ");
    options.push({ id: current, isCurrent: true, label: `${title} · current`, title });
  }
  for (const row of [...history].reverse()) {
    if (row.seasonId !== current) {
      options.push({ id: row.seasonId, isCurrent: false, label: historyTitle(row), title: historyTitle(row) });
    }
  }
  return options;
}

// The Season tab (#707, D-265): the picked season, Win rate by season, then Past seasons. A season id the player
// wasn't in shows the default season (AID-912).
export function ProfileSeasonTab({
  currentSeason,
  history,
  isPhone,
  onSelectSeason,
  seasonParam
}: {
  currentSeason: ProfileCurrentSeason;
  history: readonly ProfileSeasonHistoryRow[];
  isPhone: boolean;
  onSelectSeason: (seasonId: string) => void;
  seasonParam: string | null;
}) {
  const options = profileSeasonOptions(currentSeason, history);
  const selected = options.find((option) => option.id === seasonParam) ?? options[0] ?? null;
  const detail = useSeasonDetail(selected?.id ?? null);
  const pastSeasons = [...history].reverse().filter((row) => !options.some((option) => option.isCurrent && option.id === row.seasonId));

  return (
    <>
      {selected ? (
        <div className="psl-profile-season-picker-row">
          <label className="psl-vault-inline-select-label psl-profile-season-picker">
            <span>Season</span>
            <select
              aria-label="Season"
              className="select psl-vault-inline-select"
              onChange={(event) => onSelectSeason(event.target.value)}
              value={selected.id}
            >
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <CardGoLink to={`/seasons/${encodeURIComponent(selected.id)}`}>Open season page</CardGoLink>
        </div>
      ) : null}
      {/* Only a player with no current season to pick sees its state: upcoming, none, or not in it. */}
      {options.some((option) => option.isCurrent) ? null : <SeasonStatePanel summary={currentSeason} />}
      {selected?.isCurrent && currentSeason.seasonProgress ? (
        <CurrentSeasonPanel
          decks={detail.season?.decksUsed ?? []}
          isPhone={isPhone}
          progress={currentSeason.seasonProgress}
          summary={currentSeason}
          title={selected.title}
        />
      ) : selected ? (
        <FinishedSeasonPanel error={detail.error} season={detail.season} title={selected.title} />
      ) : null}
      <WinRateBySeasonPanel history={history} />
      <PastSeasonsPanel onSelectSeason={onSelectSeason} rows={pastSeasons} selectedId={selected?.id ?? null} />
    </>
  );
}

// The picked season's details; a failed load says so on a finished season and stays quiet on the current one, whose
// details the profile already has.
function useSeasonDetail(seasonId: string | null) {
  const [state, setState] = useState<{ error: string | null; season: ProfileSeasonDetail | null; seasonId: string | null }>({
    error: null,
    season: null,
    seasonId: null
  });
  useEffect(() => {
    if (!seasonId) {
      return undefined;
    }
    let isCurrent = true;
    void loadProfileSeason(seasonId)
      .then((season) => {
        if (isCurrent) {
          setState({ error: null, season, seasonId });
        }
      })
      .catch(() => {
        if (isCurrent) {
          setState({ error: "We could not load this season.", season: null, seasonId });
        }
      });
    return () => {
      isCurrent = false;
    };
  }, [seasonId]);
  return state.seasonId === seasonId ? state : { error: null, season: null, seasonId };
}

// No season to show for the player right now: the one they wait for, none, or one they don't play in.
function SeasonStatePanel({ summary }: { summary: ProfileCurrentSeason }) {
  if (summary.state === "upcoming") {
    return (
      <ProfilePanel note={[summary.seasonName, summary.allowedSetDisplay].filter(Boolean).join(" · ")} title="Upcoming season">
        <dl className="psl-stat-strip psl-profile-strip">
          <div>
            <dt>Start date</dt>
            <dd className="is-small">{formatOptionalDate(summary.startDate, "Not available")}</dd>
          </div>
          <div>
            <dt>Deck size</dt>
            <dd className="is-small">{summary.deckSize ?? "Not available"}</dd>
          </div>
          <div>
            <dt>Player limit</dt>
            <dd className="is-small">{summary.participantLimit ?? "Not available"}</dd>
          </div>
        </dl>
      </ProfilePanel>
    );
  }
  // An admin who oversees the running season sees "Admin access." here.
  return (
    <ProfilePanel note={summary.state === "current" ? summary.seasonName : undefined} title="Current season">
      <div className="psl-season-empty psl-profile-state">
        {summary.state === "current" ? null : (
          <b>{summary.state === "none" ? "No active season" : "Not participating"}</b>
        )}
        <span>{summary.message ?? "No current season details are available."}</span>
      </div>
    </ProfilePanel>
  );
}

function thisWeekText(summary: ProfileCurrentSeason): string {
  if (!summary.opponent) {
    return summary.hasBye ? "Bye this week" : "Not available";
  }
  const match = thisWeekMatch(summary);
  const versus = `vs ${playerName(summary.opponent)}`;
  return match ? `${versus} · ${seasonMatchResult(match)}` : versus;
}

function streakText(progress: ProfileSeasonProgress): string {
  return progress.currentStreakResult ? `${progress.currentStreakResult}${progress.currentStreak}` : NO_VALUE;
}

export function CurrentSeasonPanel({
  decks,
  isPhone,
  progress,
  summary,
  title
}: {
  decks: readonly ProfileDeckRecord[];
  isPhone: boolean;
  progress: ProfileSeasonProgress;
  summary: ProfileCurrentSeason;
  title: string;
}) {
  const pool = progress.poolProgress;
  const hasPackCounts = summary.remainingPacks !== null && summary.seasonPackCount !== null;
  const deck = progress.currentDeck;
  const deckCard = deck ? (decks.find((candidate) => candidate.deckId === deck.deckId)?.representativeCard ?? null) : null;
  return (
    <ProfilePanel note={title} title="Current season">
      <dl className="psl-stat-strip psl-profile-strip is-five">
        <div>
          <dt>Standing</dt>
          <dd>
            <StandingValue standing={summary.currentStanding} />
          </dd>
        </div>
        <div>
          <dt>Record</dt>
          <dd>{summary.currentRecord ?? "0-0"}</dd>
        </div>
        <div>
          <dt>Game record</dt>
          <dd>{`${progress.record.gameWins}-${progress.record.gameLosses}`}</dd>
        </div>
        <div>
          <dt>Win rate</dt>
          <dd>{summary.currentWinRate ?? NO_VALUE}</dd>
        </div>
        <div>
          <dt>Season streak</dt>
          <dd>{streakText(progress)}</dd>
        </div>
      </dl>
      <dl className="psl-stat-strip psl-profile-strip is-four">
        <div>
          <dt>This week</dt>
          <dd className="is-small">{thisWeekText(summary)}</dd>
        </div>
        <div>
          <dt>Packs remaining</dt>
          <dd className="is-small">
            {hasPackCounts
              ? `${summary.remainingPacks} of ${summary.seasonPackCount}${
                  summary.remainingCards === null ? "" : ` · ${formatCount(summary.remainingCards)} cards`
                }`
              : (summary.packsRemaining ?? "Not available")}
          </dd>
          {hasPackCounts ? (
            <Meter max={summary.seasonPackCount ?? 0} value={(summary.seasonPackCount ?? 0) - (summary.remainingPacks ?? 0)} />
          ) : null}
        </div>
        <div>
          <dt>Pool progress</dt>
          <dd className="is-small">
            {pool ? `${formatCount(pool.ownedCardNames)} of ${formatCount(pool.totalCardNames)} cards` : NO_VALUE}
          </dd>
          {pool ? <Meter max={pool.totalCardNames} value={pool.ownedCardNames} /> : null}
        </div>
        <div>
          <dt>Deck size · player limit</dt>
          <dd className="is-small">
            {`${summary.deckSize ?? NO_VALUE} · ${summary.participantLimit === null ? NO_VALUE : `${summary.participantLimit} players`}`}
          </dd>
        </div>
      </dl>
      <dl className="psl-stat-strip psl-profile-strip is-two">
        <div>
          <dt>Current deck</dt>
          <dd>
            {deck ? (
              <span className="psl-profile-deck-mini">
                <DeckCover card={deckCard} />
                <span>
                  <b>{deck.name}</b>
                  <small>{deckRecordLine(deck.stats, false)}</small>
                </span>
              </span>
            ) : (
              <span className="psl-profile-muted">Shown when your latest submitted result names a deck.</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Season form: match win rate after each week</dt>
          <dd>
            <SeasonFormChart trend={progress.trend} />
          </dd>
        </div>
      </dl>
      <SeasonMatchesTable
        isPhone={isPhone}
        markedMatchId={summary.opponent?.matchId ?? null}
        progress={progress}
        seasonId={summary.seasonId ?? ""}
      />
    </ProfilePanel>
  );
}

function FinishedSeasonPanel({
  error,
  season,
  title
}: {
  error: string | null;
  season: ProfileSeasonDetail | null;
  title: string;
}) {
  if (!season) {
    return (
      <ProfilePanel note={title} title="Finished season">
        {error ? (
          <p className="psl-profile-empty" role="alert">
            {error}
          </p>
        ) : (
          <div aria-busy="true" className="psl-profile-loading" />
        )}
      </ProfilePanel>
    );
  }
  const progress = season.seasonProgress;
  const record = progress.record;
  return (
    <ProfilePanel note={title} title="Finished season">
      <dl className="psl-stat-strip psl-profile-strip is-four">
        <div>
          <dt>Final standing</dt>
          <dd>
            <StandingValue standing={season.finalStanding} />
          </dd>
        </div>
        <div>
          <dt>Record</dt>
          <dd>{`${record.matchWins}-${record.matchLosses}`}</dd>
        </div>
        <div>
          <dt>Game record</dt>
          <dd>{`${record.gameWins}-${record.gameLosses}`}</dd>
        </div>
        <div>
          <dt>Win rate</dt>
          <dd>{record.matchWinRate ?? NO_VALUE}</dd>
        </div>
      </dl>
      <dl className="psl-stat-strip psl-profile-strip">
        <div>
          <dt>Longest win streak</dt>
          <dd>{progress.bestWinStreak}</dd>
        </div>
        <div>
          <dt>Playoffs</dt>
          <dd>{season.playoffResult ?? NO_VALUE}</dd>
        </div>
        <div>
          <dt>Pool size</dt>
          <dd>
            {formatCount(season.poolCards)}{" "}
            <small className="psl-profile-strip-unit">
              cards{season.seasonPackCount === null ? "" : ` · ${season.seasonPackCount} packs`}
            </small>
          </dd>
        </div>
      </dl>
      <dl className="psl-stat-strip psl-profile-strip is-two">
        <div>
          <dt>Decks used</dt>
          <dd>
            {season.decksUsed.length === 0 ? (
              <span className="psl-profile-muted">No season deck has a counted match.</span>
            ) : (
              season.decksUsed.map((deck) => (
                <span className="psl-profile-deck-mini" key={deck.deckId ?? deck.name}>
                  <DeckCover card={deck.representativeCard} />
                  <span>
                    <b>{deck.name}</b>
                    <small>{deckRecordLine(deck.stats, false)}</small>
                  </span>
                </span>
              ))
            )}
            <CardGoLink to={`/profile?tab=decks&season=${encodeURIComponent(season.seasonId)}`}>See in Decks</CardGoLink>
          </dd>
        </div>
        <div>
          <dt>Season form: match win rate after each week</dt>
          <dd>
            <SeasonFormChart trend={progress.trend} />
          </dd>
        </div>
      </dl>
      <SeasonMatchesTable isPhone={false} markedMatchId={null} progress={progress} seasonId={season.seasonId} />
    </ProfilePanel>
  );
}

// One row per week, then each playoff round; each opens its match, a bye has none.
function SeasonMatchesTable({
  isPhone,
  markedMatchId,
  progress,
  seasonId
}: {
  isPhone: boolean;
  // This week's match, marked.
  markedMatchId: string | null;
  progress: ProfileSeasonProgress;
  seasonId: string;
}) {
  if (progress.matches.length === 0) {
    return <ProfileEmpty>No matches scheduled yet.</ProfileEmpty>;
  }
  return (
    <div className="psl-season-table-wrap">
      <div className="table-container">
        <table aria-label="Season matches" className="table is-fullwidth psl-season-table is-tight psl-profile-table">
          <thead>
            <tr>
              <th scope="col">Week</th>
              <th scope="col">Opponent</th>
              <th scope="col">Result</th>
              {isPhone ? null : <th scope="col">Deck</th>}
              <th scope="col">
                <span className="is-sr-only">Match</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {progress.matches.map((match) => {
              const round = formatScheduleWeekLabel(match.roundLabel);
              return (
                <tr className={match.matchId === markedMatchId ? "is-viewer" : undefined} key={match.matchId}>
                  <td>{round}</td>
                  <td className={match.isBye ? "psl-result-none" : undefined}>
                    {match.isBye ? "Bye" : `vs ${match.opponentDisplayName}`}
                  </td>
                  <td>
                    {match.isBye ? null : (
                      <ResultText won={match.result === null ? null : match.result === "W"}>{seasonMatchResult(match)}</ResultText>
                    )}
                  </td>
                  {isPhone ? null : (
                    <td className="psl-profile-muted psl-profile-recent-match-deck">
                      {match.result ? (
                        <>
                          {match.deckName ?? "No deck"}
                          <ResultDeckCurrentName currentName={match.currentDeckName} name={match.deckName} />
                        </>
                      ) : null}
                    </td>
                  )}
                  <td className="psl-profile-go-cell">
                    {/* A bye has no match page. */}
                    {match.isBye ? null : (
                      <Link
                        aria-label={`Match details: ${round} vs ${match.opponentDisplayName}`}
                        className="psl-card-go-link"
                        to={`/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(match.matchId)}`}
                      >
                        ›
                      </Link>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const CHART_WIDTH = 300;
const CHART_TICKS = [100, 50, 0];

interface WinRatePoint {
  key: string;
  matchWins: number;
  matchLosses: number;
  // The point's hover tooltip.
  title: string;
}

// Hand-rolled SVG (AID-169): match win rate on a 0 to 100% axis, oldest point first. The grid labels sit in the page
// beside it, so the drawing stretches to its box without stretching the text.
function WinRateChart({
  height,
  label,
  points,
  ticks = CHART_TICKS
}: {
  height: number;
  label: string;
  points: WinRatePoint[];
  ticks?: number[];
}) {
  const inset = 4;
  const y = (percent: number) => inset + ((100 - percent) / 100) * (height - inset * 2);
  const placed = points.map((point, index) => ({
    point,
    x: points.length === 1 ? CHART_WIDTH / 2 : 10 + (index / (points.length - 1)) * (CHART_WIDTH - 20),
    y: y((point.matchWins / (point.matchWins + point.matchLosses)) * 100)
  }));
  return (
    <div className="psl-profile-chart" style={{ height }}>
      {ticks.map((tick) => (
        <div aria-hidden="true" className="psl-profile-chart-grid" key={tick} style={{ top: `${100 - tick}%` }}>
          <span>{tick}%</span>
        </div>
      ))}
      <svg
        aria-label={label}
        className="psl-profile-trend-chart"
        preserveAspectRatio="none"
        role="img"
        viewBox={`0 0 ${CHART_WIDTH} ${height}`}
      >
        {placed.length > 1 ? (
          <polyline
            className="psl-profile-trend-line"
            points={placed.map((place) => `${place.x},${place.y}`).join(" ")}
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
        {placed.map((place) => (
          <g key={place.point.key}>
            <circle className="psl-profile-trend-point" cx={place.x} cy={place.y} r={3} />
            {/* A larger invisible target carries the hover tooltip. */}
            <circle className="psl-profile-trend-hit" cx={place.x} cy={place.y} r={12}>
              <title>{place.point.title}</title>
            </circle>
          </g>
        ))}
      </svg>
    </div>
  );
}

function weekScore(point: ProfileSeasonTrendPoint): string {
  return point.isForfeit ? "Forfeit" : `${point.gameWins}-${point.gameLosses}`;
}

function SeasonFormChart({ trend }: { trend: readonly ProfileSeasonTrendPoint[] }) {
  if (trend.length === 0) {
    return <span className="psl-profile-muted">No played weeks yet.</span>;
  }
  return (
    <WinRateChart
      height={54}
      label={`Match win rate by week, oldest first: ${trend
        .map((point) => `${formatScheduleWeekLabel(point.roundLabel)} ${point.matchWinRate} (${weekScore(point)})`)
        .join(", ")}`}
      points={trend.map((point) => ({
        key: `${point.isPlayoff ? "playoff" : "regular"}-${point.roundLabel}`,
        matchWins: point.matchWins,
        matchLosses: point.matchLosses,
        title: `${formatScheduleWeekLabel(point.roundLabel)}: ${point.matchWinRate} · ${weekScore(point)}`
      }))}
      ticks={[100, 0]}
    />
  );
}

// Every season with matches, oldest first: the same chart whichever season is picked; Past seasons is its table.
export function WinRateBySeasonPanel({ history }: { history: readonly ProfileSeasonHistoryRow[] }) {
  const seasons = history.filter((row) => row.matchWins + row.matchLosses > 0);
  return (
    <ProfilePanel note="Seasons with matches" title="Win rate by season">
      {seasons.length === 0 ? (
        <ProfileEmpty>No finished seasons yet.</ProfileEmpty>
      ) : (
        <div className="psl-profile-season-chart">
          <WinRateChart
            height={130}
            label={`Match win rate by season, oldest first: ${seasons
              .map((row) => `${row.seasonName} ${row.matchWinRate ?? NO_VALUE}`)
              .join(", ")}`}
            points={seasons.map((row) => ({
              key: row.seasonId,
              matchWins: row.matchWins,
              matchLosses: row.matchLosses,
              title: `${row.seasonName}: ${row.matchWinRate ?? NO_VALUE}`
            }))}
          />
          <div aria-hidden="true" className="psl-profile-chart-x">
            {seasons.map((row) => (
              <span key={row.seasonId}>{row.seasonName}</span>
            ))}
          </div>
        </div>
      )}
    </ProfilePanel>
  );
}

// "2nd of 9" reads "2nd" in the table.
function finishPlace(finish: string | null): string {
  return finish ? finish.split(" of ")[0] : NO_VALUE;
}

// Today's Season history without the current season (#707): View › opens a season in the picker, the open one is marked.
export function PastSeasonsPanel({
  onSelectSeason,
  rows,
  selectedId
}: {
  onSelectSeason: (seasonId: string) => void;
  rows: readonly ProfileSeasonHistoryRow[];
  selectedId: string | null;
}) {
  return (
    <ProfilePanel note="Finished seasons, newest first" title="Past seasons">
      {rows.length === 0 ? (
        <ProfileEmpty>No past seasons yet.</ProfileEmpty>
      ) : (
        <div className="psl-season-table-wrap">
          <div className="table-container">
            <table aria-label="Past seasons" className="table is-fullwidth psl-season-table is-tight psl-profile-table">
              <thead>
                <tr>
                  <th scope="col">Season</th>
                  <th className="psl-profile-hide-phone" scope="col">
                    Set
                  </th>
                  <th className="psl-season-number-cell" scope="col">
                    Finish
                  </th>
                  <th className="psl-season-number-cell" scope="col">
                    Record
                  </th>
                  <th className="psl-season-number-cell psl-profile-hide-phone" scope="col">
                    Match win rate
                  </th>
                  <th className="psl-season-number-cell psl-profile-hide-phone" scope="col">
                    Game win rate
                  </th>
                  <th className="psl-profile-hide-phone" scope="col">
                    Playoffs
                  </th>
                  <th scope="col">
                    <span className="is-sr-only">Show</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr className={row.seasonId === selectedId ? "is-viewer" : undefined} key={row.seasonId}>
                    <td>{row.seasonName}</td>
                    <td className="psl-profile-hide-phone">{row.setName ?? NO_VALUE}</td>
                    <td className="psl-season-number-cell">{finishPlace(row.finish)}</td>
                    <td className="psl-season-number-cell">{`${row.matchWins}-${row.matchLosses}`}</td>
                    <td className="psl-season-number-cell psl-profile-hide-phone">{row.matchWinRate ?? NO_VALUE}</td>
                    <td className="psl-season-number-cell psl-profile-hide-phone">{row.gameWinRate ?? NO_VALUE}</td>
                    <td className="psl-profile-hide-phone">{row.playoffResult ?? NO_VALUE}</td>
                    <td className="psl-profile-go-cell">
                      {row.seasonId === selectedId ? (
                        <span className="psl-season-status is-wait">Showing</span>
                      ) : (
                        <button
                          aria-label={`View ${row.seasonName}`}
                          className="button psl-button-inline"
                          onClick={() => onSelectSeason(row.seasonId)}
                          type="button"
                        >
                          View ›
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </ProfilePanel>
  );
}
