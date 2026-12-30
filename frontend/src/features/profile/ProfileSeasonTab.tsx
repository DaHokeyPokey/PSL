import { type ReactNode, useEffect, useState } from "react";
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
import { formatNearbyDate } from "../../app/formatTime";
import { playerName } from "../../app/playerName";
import { todayDateString } from "../../app/sandboxClock";
import { CardGoLink } from "../../components/CardGoLink";
import { Meter } from "../../components/Meter";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { ResultDeckCurrentName } from "../results/ResultDeckName";
import { formatScheduleWeekLabel } from "../schedule/ScheduleWeekTable";
import {
  DeckCover,
  deckRecordKey,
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
  // The season the player waits for, first until it starts (#707).
  isUpcoming: boolean;
}

function historyTitle(row: ProfileSeasonHistoryRow): string {
  return row.setName
    ? `${row.seasonName} · ${row.setName}${row.setCode ? ` (${row.setCode.toUpperCase()})` : ""}`
    : row.seasonName;
}

// The seasons the player played (#707, AID-910): the current one first when they take part, or the upcoming one they
// wait for, then the finished ones, newest first. During playoffs the current season is finalized already, so it shows
// once.
export function profileSeasonOptions(
  currentSeason: ProfileCurrentSeason,
  history: readonly ProfileSeasonHistoryRow[]
): ProfileSeasonOption[] {
  const current =
    currentSeason.state === "current" && currentSeason.seasonProgress && currentSeason.seasonId
      ? currentSeason.seasonId
      : null;
  const options: ProfileSeasonOption[] = [];
  const title = [currentSeason.seasonName, currentSeason.allowedSetDisplay].filter(Boolean).join(" · ");
  if (current) {
    options.push({ id: current, isCurrent: true, isUpcoming: false, label: `${title} · current`, title });
  } else if (currentSeason.state === "upcoming" && currentSeason.seasonId) {
    options.push({ id: currentSeason.seasonId, isCurrent: false, isUpcoming: true, label: `${title} · upcoming`, title });
  }
  for (const row of [...history].reverse()) {
    if (row.seasonId !== current) {
      options.push({ id: row.seasonId, isCurrent: false, isUpcoming: false, label: historyTitle(row), title: historyTitle(row) });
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
  // An upcoming season has no matches to load yet.
  const detail = useSeasonDetail(selected && !selected.isUpcoming ? selected.id : null);
  const pastSeasons = [...history].reverse().filter((row) => !options.some((option) => option.isCurrent && option.id === row.seasonId));
  // On a phone the season page's link moves into the panel's head (frame 6).
  const seasonPageLink =
    isPhone && selected ? <CardGoLink to={`/seasons/${encodeURIComponent(selected.id)}`}>Season page</CardGoLink> : undefined;

  return (
    <>
      {selected ? (
        <div className="psl-profile-season-picker-row">
          {/* The mockup's season field; the native select over it opens the list. */}
          <label className="psl-profile-field psl-profile-season-picker">
            <small aria-hidden="true">Season</small>
            <span aria-hidden="true">
              <b>{selected.title}</b>
              {selected.isCurrent || selected.isUpcoming ? (
                <>
                  {" "}
                  <span className="psl-profile-muted">{selected.isCurrent ? "· current" : "· upcoming"}</span>
                </>
              ) : null}
            </span>
            <select aria-label="Season" onChange={(event) => onSelectSeason(event.target.value)} value={selected.id}>
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {isPhone ? null : <CardGoLink to={`/seasons/${encodeURIComponent(selected.id)}`}>Open season page</CardGoLink>}
        </div>
      ) : null}
      {/* The upcoming season shows only its dates and sizes; with no season to pick the player sees why: none, or
          not in the running one. */}
      {selected?.isUpcoming || !options.some((option) => option.isCurrent || option.isUpcoming) ? (
        <SeasonStatePanel summary={currentSeason} />
      ) : null}
      {selected?.isCurrent && currentSeason.seasonProgress ? (
        <CurrentSeasonPanel
          action={seasonPageLink}
          decks={detail.season?.decksUsed ?? []}
          isPhone={isPhone}
          progress={currentSeason.seasonProgress}
          summary={currentSeason}
          title={selected.title}
        />
      ) : selected && !selected.isUpcoming ? (
        <FinishedSeasonPanel action={seasonPageLink} error={detail.error} season={detail.season} title={selected.title} />
      ) : null}
      {options.length > 0 ? <WinRateBySeasonPanel history={history} isPhone={isPhone} /> : null}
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
      <ProfilePanel
        className="psl-profile-upcoming"
        note={[summary.seasonName, summary.allowedSetDisplay].filter(Boolean).join(" · ")}
        title="Upcoming season"
      >
        <dl className="psl-stat-strip psl-profile-strip">
          <div>
            <dt>Start date</dt>
            <dd className="is-small">
              {summary.startDate ? formatNearbyDate(summary.startDate, todayDateString()) : "Not available"}
            </dd>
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
  action,
  decks,
  isPhone,
  progress,
  summary,
  title
}: {
  // The season page's link in the head, on a phone.
  action?: ReactNode;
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
  // A phone shows the mockup's shorter words; screen readers keep the full ones (frame 6).
  const short = (text: string | null) => (isPhone ? text : null);
  const standing = (
    <div key="standing">
      <dt>Standing</dt>
      <dd>
        <ShortOnPhones short={short(summary.currentStanding ? summary.currentStanding.split(" of ")[0] : null)}>
          <StandingValue standing={summary.currentStanding} />
        </ShortOnPhones>
      </dd>
    </div>
  );
  const record = (
    <div key="record">
      <dt>Record</dt>
      <dd>{summary.currentRecord ?? "0-0"}</dd>
    </div>
  );
  // A phone's two-up strip draws these at the small size (the mockup's b.sm).
  const twoUpValue = isPhone ? "is-small" : undefined;
  const gameRecord = (
    <div key="game-record">
      <dt>Game record</dt>
      <dd className={twoUpValue}>{`${progress.record.gameWins}-${progress.record.gameLosses}`}</dd>
    </div>
  );
  const winRate = (
    <div key="win-rate">
      <dt>Win rate</dt>
      <dd>{summary.currentWinRate ?? NO_VALUE}</dd>
    </div>
  );
  const seasonStreak = (
    <div key="streak">
      <dt>Season streak</dt>
      <dd className={twoUpValue}>{streakText(progress)}</dd>
    </div>
  );
  const thisWeek = (
    <div key="this-week">
      <dt>This week</dt>
      <dd className="is-small">
        <ShortOnPhones short={short(summary.opponent ? `vs ${playerName(summary.opponent)}` : null)}>
          {thisWeekText(summary)}
        </ShortOnPhones>
      </dd>
    </div>
  );
  const packs = (
    <div key="packs">
      <dt>Packs remaining</dt>
      <dd className="is-small">
        <ShortOnPhones short={short(hasPackCounts ? `${summary.remainingPacks} of ${summary.seasonPackCount}` : null)}>
          {hasPackCounts
            ? `${summary.remainingPacks} of ${summary.seasonPackCount}${
                summary.remainingCards === null ? "" : ` · ${formatCount(summary.remainingCards)} cards`
              }`
            : (summary.packsRemaining ?? "Not available")}
        </ShortOnPhones>
      </dd>
      {hasPackCounts ? (
        <Meter max={summary.seasonPackCount ?? 0} value={(summary.seasonPackCount ?? 0) - (summary.remainingPacks ?? 0)} />
      ) : null}
    </div>
  );
  const poolProgress = (
    <div key="pool">
      <dt>Pool progress</dt>
      <dd className="is-small">
        <ShortOnPhones short={short(pool ? `${formatCount(pool.ownedCardNames)} of ${formatCount(pool.totalCardNames)}` : null)}>
          {pool ? `${formatCount(pool.ownedCardNames)} of ${formatCount(pool.totalCardNames)} cards` : NO_VALUE}
        </ShortOnPhones>
      </dd>
      {pool ? <Meter max={pool.totalCardNames} value={pool.ownedCardNames} /> : null}
    </div>
  );
  const deckSize = (
    <div key="deck-size">
      <dt>
        <ShortOnPhones short={short("Deck size · limit")}>Deck size · player limit</ShortOnPhones>
      </dt>
      <dd className="is-small">
        <ShortOnPhones short={short(`${summary.deckSize ?? NO_VALUE} · ${summary.participantLimit ?? NO_VALUE}`)}>
          {`${summary.deckSize ?? NO_VALUE} · ${summary.participantLimit === null ? NO_VALUE : `${summary.participantLimit} players`}`}
        </ShortOnPhones>
      </dd>
    </div>
  );
  return (
    <ProfilePanel action={action} note={isPhone ? undefined : title} title="Current season">
      {isPhone ? (
        // The mockup's phone strips: three, then twos, without the deck and the form chart.
        <>
          <dl className="psl-stat-strip psl-profile-strip">{[standing, record, winRate]}</dl>
          <dl className="psl-stat-strip psl-profile-strip is-two">{[gameRecord, seasonStreak]}</dl>
          <dl className="psl-stat-strip psl-profile-strip is-two">{[thisWeek, packs]}</dl>
          <dl className="psl-stat-strip psl-profile-strip is-two">{[poolProgress, deckSize]}</dl>
        </>
      ) : (
        <>
          <dl className="psl-stat-strip psl-profile-strip is-five">{[standing, record, gameRecord, winRate, seasonStreak]}</dl>
          <dl className="psl-stat-strip psl-profile-strip is-four">{[thisWeek, packs, poolProgress, deckSize]}</dl>
          <CurrentDeckStrip deck={deck} deckCard={deckCard} progress={progress} />
        </>
      )}
      <SeasonMatchesTable
        isPhone={isPhone}
        markedMatchId={summary.opponent?.matchId ?? null}
        progress={progress}
        seasonId={summary.seasonId ?? ""}
      />
    </ProfilePanel>
  );
}

// The current deck beside the season's form chart.
function CurrentDeckStrip({
  deck,
  deckCard,
  progress
}: {
  deck: ProfileSeasonProgress["currentDeck"];
  deckCard: ProfileDeckRecord["representativeCard"];
  progress: ProfileSeasonProgress;
}) {
  return (
    <dl className="psl-stat-strip psl-profile-strip is-two">
      <div>
        <dt>Current deck</dt>
        <dd className="is-block">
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
        <dd className="is-block">
          <SeasonFormChart progress={progress} />
        </dd>
      </div>
    </dl>
  );
}

function FinishedSeasonPanel({
  action,
  error,
  season,
  title
}: {
  // The season page's link in the head, on a phone.
  action?: ReactNode;
  error: string | null;
  season: ProfileSeasonDetail | null;
  title: string;
}) {
  if (!season) {
    return (
      <ProfilePanel action={action} note={action ? undefined : title} title="Finished season">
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
    <ProfilePanel action={action} note={action ? undefined : title} title="Finished season">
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
          <dd className="is-block">
            {season.decksUsed.length === 0 ? (
              <span className="psl-profile-muted">No season deck has a counted match.</span>
            ) : (
              season.decksUsed.map((deck) => (
                <span className="psl-profile-deck-mini" key={deckRecordKey(deck)}>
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
          <dd className="is-block">
            <SeasonFormChart progress={progress} />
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
              <th className="psl-profile-go-cell" scope="col">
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
  // Its slot of the chart's slotCount; by default its place in the list.
  slot?: number;
  // The point's hover tooltip.
  title: string;
}

// Hand-rolled SVG (AID-169): match win rate on a 0 to 100% axis, oldest point first. The grid labels sit in the page
// beside it, so the drawing stretches to its box without stretching the text.
function WinRateChart({
  edge = 10,
  height,
  label,
  points,
  showPoints = true,
  slotCount = points.length,
  ticks = CHART_TICKS
}: {
  // The first and last slots' distance from the chart's sides, of its 300 wide.
  edge?: number;
  height: number;
  label: string;
  points: WinRatePoint[];
  // Win rate by season draws the line alone (the mockup's polyline); a lone point still shows.
  showPoints?: boolean;
  // The slots across the chart, edge to edge; a single slot is its middle.
  slotCount?: number;
  ticks?: number[];
}) {
  const inset = 4;
  const y = (percent: number) => inset + ((100 - percent) / 100) * (height - inset * 2);
  const step = slotCount > 1 ? (CHART_WIDTH - edge * 2) / (slotCount - 1) : 0;
  const placed = points.map((point, index) => ({
    point,
    x: slotCount === 1 ? CHART_WIDTH / 2 : edge + (point.slot ?? index) * step,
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
            {showPoints || placed.length === 1 ? (
              <circle className="psl-profile-trend-point" cx={place.x} cy={place.y} r={3} />
            ) : null}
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

function SeasonFormChart({ progress }: { progress: ProfileSeasonProgress }) {
  const { matches, trend } = progress;
  if (trend.length === 0) {
    return <span className="psl-profile-muted">No played weeks yet.</span>;
  }
  // One slot per week and playoff round of the season, as the mockup's form chart: a point sits in its own week's.
  const slotOf = (point: ProfileSeasonTrendPoint, index: number) => {
    const slot = matches.findIndex((match) => match.roundLabel === point.roundLabel && match.isPlayoff === point.isPlayoff);
    return slot === -1 ? index : slot;
  };
  return (
    <WinRateChart
      height={54}
      label={`Match win rate by week, oldest first: ${trend
        .map((point) => `${formatScheduleWeekLabel(point.roundLabel)} ${point.matchWinRate} (${weekScore(point)})`)
        .join(", ")}`}
      points={trend.map((point, index) => ({
        key: `${point.isPlayoff ? "playoff" : "regular"}-${point.roundLabel}`,
        matchWins: point.matchWins,
        matchLosses: point.matchLosses,
        slot: slotOf(point, index),
        title: `${formatScheduleWeekLabel(point.roundLabel)}: ${point.matchWinRate} · ${weekScore(point)}`
      }))}
      slotCount={Math.max(matches.length, trend.length)}
      ticks={[100, 0]}
    />
  );
}

// Every season with matches, oldest first: the same chart whichever season is picked; Past seasons is its table.
export function WinRateBySeasonPanel({
  history,
  isPhone = false
}: {
  history: readonly ProfileSeasonHistoryRow[];
  isPhone?: boolean;
}) {
  const seasons = history.filter((row) => row.matchWins + row.matchLosses > 0);
  return (
    <ProfilePanel note="Seasons with matches" title="Win rate by season">
      {seasons.length === 0 ? (
        <ProfileEmpty>No finished seasons yet.</ProfileEmpty>
      ) : (
        <div className="psl-profile-season-chart">
          <WinRateChart
            // The mockup's line runs from 20 to 280.
            edge={20}
            height={isPhone ? 80 : 130}
            label={`Match win rate by season, oldest first: ${seasons
              .map((row) => `${row.seasonName} ${row.matchWinRate ?? NO_VALUE}`)
              .join(", ")}`}
            points={seasons.map((row) => ({
              key: row.seasonId,
              matchWins: row.matchWins,
              matchLosses: row.matchLosses,
              title: `${row.seasonName}: ${row.matchWinRate ?? NO_VALUE}`
            }))}
            showPoints={false}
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
                  <th className="psl-profile-go-cell" scope="col">
                    <span className="is-sr-only">Show</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr className={row.seasonId === selectedId ? "is-open" : undefined} key={row.seasonId}>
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
