import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { ApiClientError } from "../../api/client";
import { loadSeasonDecks } from "../../api/decks";
import {
  loadMatchResult,
  loadPlayoffBracket,
  loadSeason,
  loadSeasonSchedule,
  loadSeasonStandings,
  loadWeeklySeasonStandings,
  type MatchResult,
  type PlayoffBracket,
  type ScheduleMatch,
  type SchedulePlayer,
  type SeasonDetail,
  type SeasonSchedule,
  type StandingRow
} from "../../api/seasons";
import { loadCardPoolBreakdown, type CardPoolBreakdownRow } from "../../api/vault";
import { useAuthSession } from "../../app/AuthSessionContext";
import { countLabel } from "../../app/formatCount";
import { todayDateString } from "../../app/sandboxClock";
import { openViewerWindow, useAnnouncements, ViewerWindowFrame, WindowBlockedNote } from "../../app/viewerWindows";
import {
  addDays,
  formatAgreedMatchTime,
  formatDateRange,
  formatLocalDate,
  formatNearbyDate,
  formatShortDate
} from "../../app/formatTime";
import { winnerFirstScore } from "../../app/matchScore";
import { playerName, slotPlayerName } from "../../app/playerName";
import { PlayerAvatar } from "../../components/PlayerAvatar";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { useWeeklyAdd } from "../decks/useWeeklyAdd";
import { MemberPlayoffPanel } from "../playoffs/PlayoffViews";
import {
  playoffFormatShort,
  playoffFormatSummary,
  playoffPlayerCount,
  playoffRoundName
} from "../playoffs/playoffFormat";
import { buildScheduleWeeks, formatScheduleWeekLabel } from "../schedule/ScheduleWeekTable";
import { CatchUpBanner } from "./CatchUpBanner";
import { safeSeasonError, safeSeasonWindowError } from "./seasonErrors";
import { SeasonPlayerPoolModal } from "./SeasonPlayerPoolModal";
import { formatLifecyclePhase } from "./seasonSettings";
import { hasSavedRules, SeasonRulesMarkdown } from "./SeasonRulesMarkdown";
import { weeklyAddWeekLabel } from "./weeklyAddWeeks";

const UPCOMING_SCHEDULE_REFRESH_MS = 15000;
// app.css's phone width: the players table puts its key number second there (#677).
const PHONE_QUERY = "(max-width: 768px)";

interface SeasonPageData {
  bracket: PlayoffBracket | null;
  schedule: SeasonSchedule | null;
  season: SeasonDetail;
  standings: StandingRow[];
}

interface MatchWeekView {
  id: string;
  label: string;
  matches: ScheduleMatch[];
  roundNumber: number;
  roundStartDate: string | null;
}

// A pool's counts, with its player and their place in the shown week's standings.
interface PoolBreakdownRow extends CardPoolBreakdownRow {
  member: StandingRow["member"];
  rank: number;
}

// Where the season is, as the header band's stage chip names it (#704).
type SeasonStage = "finished" | "playoffs" | "regular" | "upcoming";

type PlayersView = "pools" | "standings";

export function SeasonPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { seasonId } = useParams();
  const session = useAuthSession();
  const isPhone = useIsPhone();
  const [data, setData] = useState<SeasonPageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The season_rules_updated notification links here with ?rules=open.
  const [isRulesOpen, setIsRulesOpen] = useState(
    () => new URLSearchParams(location.search).get("rules") === "open"
  );

  function closeRules() {
    setIsRulesOpen(false);
    const params = new URLSearchParams(location.search);
    if (params.has("rules")) {
      // Replace, so neither a refresh nor Back opens the pop-up again.
      params.delete("rules");
      const search = params.toString();
      navigate(
        { hash: location.hash, search: search ? `?${search}` : "" },
        { replace: true, state: location.state }
      );
    }
  }
  // Set when the rules pop-up stands in for a window the browser blocked.
  const [isRulesWindowBlocked, setIsRulesWindowBlocked] = useState(false);

  // Its own window (#475); the in-page pop-up when the browser blocks it or the screen is narrow.
  function openRules() {
    const outcome = openViewerWindow("rules", `/window/seasons/${encodeURIComponent(seasonId ?? "")}/rules`);
    if (outcome !== "window") {
      setIsRulesWindowBlocked(outcome === "blocked");
      setIsRulesOpen(true);
    }
  }
  const [poolPlayer, setPoolPlayer] = useState<{
    id: string;
    name: string;
    week: number | null;
    windowBlocked: boolean;
  } | null>(null);
  // One week for the standings, the matches and the card pools (#693).
  const [weekId, setWeekId] = useState("");
  const [playersView, setPlayersView] = useState<PlayersView>("standings");
  // Counts remember the season and round they were loaded for, so no week shows another's numbers.
  const [poolBreakdown, setPoolBreakdown] = useState<{
    countsByUserId: Map<string, CardPoolBreakdownRow>;
    round: number;
    seasonId: string;
  } | null>(null);
  const [poolError, setPoolError] = useState<string | null>(null);
  const [isPoolLoading, setIsPoolLoading] = useState(false);
  // Bumped when the page regains focus or a Weekly Add saves here, so the pools reload.
  const [poolRefreshKey, setPoolRefreshKey] = useState(0);
  const reloadPools = useCallback(() => setPoolRefreshKey((key) => key + 1), []);
  // The league date the current week is worked out for, read again with each season load and on focus.
  const [today, setToday] = useState(todayDateString);
  // The season whose first pool load settled; a stale load can only name the season left behind.
  const [firstPoolSeasonId, setFirstPoolSeasonId] = useState<string | null>(null);
  // An earlier week's standings, kept with the season and week they are for, so no week shows another's (#704).
  const [pastWeekStandings, setPastWeekStandings] = useState<{
    error: string | null;
    round: number;
    seasonId: string;
    standings: StandingRow[] | null;
  } | null>(null);

  useEffect(() => {
    if (!seasonId) {
      setData(null);
      setError("We could not determine which season to load.");
      return;
    }

    let isMounted = true;
    setError(null);
    setData(null);
    setFirstPoolSeasonId(null);
    setPoolPlayer(null);
    // Week ids are `round-N`, so they would carry over to the next season.
    setWeekId("");

    void loadSeason(seasonId)
      .then(async (season) => {
        if (!isMounted) {
          return;
        }

        if (isUpcomingScheduledSeason(season)) {
          const schedule = await loadOptionalDraftSchedule(seasonId);
          if (isMounted) {
            setData({
              bracket: null,
              schedule,
              season,
              standings: []
            });
          }
          return;
        }

        const [standings, schedule, bracket] = await Promise.all([
          loadSeasonStandings(seasonId),
          loadOptionalSchedule(seasonId),
          loadOptionalPlayoffBracket(seasonId)
        ]);
        if (isMounted) {
          // The page can stay open past midnight: each season's weeks are read against today's date.
          setToday(todayDateString());
          setData({
            bracket,
            schedule,
            season,
            standings
          });
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load this season."));
        }
      });

    return () => {
      isMounted = false;
    };
  }, [seasonId]);

  const isUpcomingPage = data ? isUpcomingScheduledSeason(data.season) : false;
  const matchWeeks = useMemo(
    () => (isUpcomingPage ? [] : buildMatchWeeks(data?.schedule ?? null)),
    [data?.schedule, isUpcomingPage]
  );
  // The latest week started by today's league date, else the first: the profile's and the commissioner
  // dashboard's current week (#514). A week without a start date has not started.
  const currentWeek = useMemo(
    () =>
      matchWeeks.filter((week) => week.roundStartDate !== null && week.roundStartDate <= today).at(-1) ??
      matchWeeks[0] ??
      null,
    [matchWeeks, today]
  );
  // The page stays on the week the player picked, else follows the current week (#247).
  const week = matchWeeks.find((option) => option.id === weekId) ?? currentWeek;
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  // Another player's name opens their card pool (#298) as of the table's week (#655); the signed-in
  // player's own name stays plain text.
  const playerNameFor =
    (tableWeek: MatchWeekView | null): RenderPlayerName =>
    (userId, name) => {
      if (userId === currentUserId) {
        return name;
      }
      const weekNumber = tableWeek?.roundNumber ?? null;
      return (
        <button
          aria-label={`View ${name}'s card pool`}
          className="psl-season-player-name-button"
          onClick={(event) => {
            // Safari does not focus a clicked button; the pop-up returns focus to the focused element.
            event.currentTarget.focus();
            // The window names the player as this page does (#755).
            const query = new URLSearchParams({ player: name, ...(weekNumber === null ? {} : { week: String(weekNumber) }) });
            const outcome = openViewerWindow(
              "pool",
              `/window/seasons/${encodeURIComponent(seasonId ?? "")}/pools/${encodeURIComponent(userId)}?${query}`
            );
            if (outcome !== "window") {
              setPoolPlayer({ id: userId, name, week: weekNumber, windowBlocked: outcome === "blocked" });
            }
          }}
          type="button"
        >
          {name}
        </button>
      );
    };
  // The current week and later ones show current standings; an earlier one the standings through it (#704):
  // only its own, so null while they load or when they could not.
  const isPastWeek = Boolean(
    data && !isUpcomingPage && week && currentWeek && week.roundNumber < currentWeek.roundNumber
  );
  const weekSnapshot =
    isPastWeek && pastWeekStandings?.seasonId === data?.season.id && pastWeekStandings?.round === week?.roundNumber
      ? pastWeekStandings
      : null;
  const shownStandings = isPastWeek ? (weekSnapshot?.standings ?? null) : (data?.standings ?? []);
  const shownStandingsError = weekSnapshot?.error ?? null;
  // Every standings player in every card pool week (#499).
  const hasPoolPlayers = !isUpcomingPage && matchWeeks.length > 0 && (data?.standings.length ?? 0) > 0;
  const poolRoundNumber = week?.roundNumber ?? null;
  const poolCounts =
    poolBreakdown?.seasonId === data?.season.id && poolBreakdown?.round === poolRoundNumber
      ? poolBreakdown.countsByUserId
      : null;
  // In the shown week's standings order, with its places (#693); a pool the viewer may not read is left out.
  const poolRows: PoolBreakdownRow[] | null =
    poolCounts && shownStandings
      ? shownStandings.flatMap((row) => {
          const counts = poolCounts.get(row.member.id);
          return counts ? [{ ...counts, member: row.member, rank: row.rank }] : [];
        })
      : null;

  const pastWeekSeasonId = isPastWeek ? (data?.season.id ?? null) : null;
  const pastWeekRound = isPastWeek ? (week?.roundNumber ?? null) : null;
  useEffect(() => {
    if (pastWeekSeasonId === null || pastWeekRound === null) {
      return;
    }

    let isMounted = true;
    const isThisWeek = (snapshot: { round: number; seasonId: string } | null) =>
      snapshot?.seasonId === pastWeekSeasonId && snapshot.round === pastWeekRound;
    // A fresh load keeps this week's last standings, not its last failure.
    setPastWeekStandings((current) =>
      current && isThisWeek(current) && current.error !== null ? { ...current, error: null } : current
    );

    // Key on the loaded season, not the route: after a season switch the old week is still chosen for one render.
    void loadWeeklySeasonStandings(pastWeekSeasonId, pastWeekRound)
      .then((standings) => {
        if (isMounted) {
          setPastWeekStandings({ error: null, round: pastWeekRound, seasonId: pastWeekSeasonId, standings });
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setPastWeekStandings((current) => ({
            error: safeSeasonError(caught, "We could not load standings for this week."),
            round: pastWeekRound,
            seasonId: pastWeekSeasonId,
            standings: isThisWeek(current) ? (current?.standings ?? null) : null
          }));
        }
      });

    return () => {
      isMounted = false;
    };
    // A focus refresh's new standings load the week's again.
  }, [data?.standings, pastWeekRound, pastWeekSeasonId]);

  useEffect(() => {
    if (!seasonId || !isUpcomingPage) {
      return;
    }

    let isMounted = true;
    const refreshSchedule = () => {
      void loadOptionalDraftSchedule(seasonId)
        .then((schedule) => {
          if (!isMounted) {
            return;
          }
          setData((current) =>
            current && isUpcomingScheduledSeason(current.season)
              ? {
                  ...current,
                  schedule
                }
              : current
          );
        })
        // Keep the last loaded schedule; the next refresh tries again.
        .catch(() => undefined);
    };

    const intervalId = window.setInterval(refreshSchedule, UPCOMING_SCHEDULE_REFRESH_MS);
    window.addEventListener("focus", refreshSchedule);

    return () => {
      isMounted = false;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshSchedule);
    };
  }, [isUpcomingPage, seasonId]);

  // Key pools on the loaded season, not the route: after a season switch the
  // old roster is still in `data` for one render.
  const poolSeasonId = data?.season.id;
  useEffect(() => {
    if (!poolSeasonId || isUpcomingPage) {
      return;
    }

    let isMounted = true;
    let latestRefresh = 0;
    // Like the schedule's refresh: a Weekly Add saved in another tab, a result confirmed since and a week
    // started since all show on return (#514). The pools reload after the standings, so only once.
    const refresh = async () => {
      const thisRefresh = ++latestRefresh;
      // Keep the last loaded standings and schedule when they cannot load; the next focus tries again.
      const reloaded = await Promise.all([
        loadSeasonStandings(poolSeasonId),
        loadOptionalSchedule(poolSeasonId)
      ]).catch(() => null);
      // Only the latest refresh lands, so an older one that answers last cannot undo a newer one.
      if (!isMounted || thisRefresh !== latestRefresh) {
        return;
      }
      if (reloaded) {
        const [standings, schedule] = reloaded;
        setData((current) => (current?.season.id === poolSeasonId ? { ...current, schedule, standings } : current));
      }
      setToday(todayDateString());
      setPoolRefreshKey((key) => key + 1);
    };
    const refreshOnFocus = () => void refresh();
    window.addEventListener("focus", refreshOnFocus);

    return () => {
      isMounted = false;
      window.removeEventListener("focus", refreshOnFocus);
    };
  }, [isUpcomingPage, poolSeasonId]);

  // The member's Weekly Add card hears the same news and passes it on, with its own saves (#704).
  const hasWeeklyAddCard =
    data !== null && data.season.userIsParticipant && ["playoffs", "regular"].includes(seasonStage(data.season));
  // A Weekly Add saved in its own window (#475) shows at once, here beside it.
  useAnnouncements((message) => {
    if (
      message.type === "season-pool-changed" &&
      message.seasonId === poolSeasonId &&
      !isUpcomingPage &&
      !hasWeeklyAddCard
    ) {
      setPoolRefreshKey((key) => key + 1);
    }
  });

  useEffect(() => {
    if (!poolSeasonId || poolRoundNumber === null || !hasPoolPlayers) {
      setPoolBreakdown(null);
      setPoolError(null);
      setIsPoolLoading(false);
      return;
    }

    let isMounted = true;
    setIsPoolLoading(true);
    setPoolError(null);

    void loadCardPoolBreakdown(poolSeasonId, poolRoundNumber)
      .then((breakdown) => {
        if (isMounted) {
          // The breakdown leaves out a pool the viewer may not read, so its player is left out too.
          setPoolBreakdown({
            countsByUserId: new Map(breakdown.map((counts) => [counts.userId, counts])),
            round: poolRoundNumber,
            seasonId: poolSeasonId
          });
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setPoolError(safeSeasonError(caught, "We could not load pool breakdown."));
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsPoolLoading(false);
          setFirstPoolSeasonId(poolSeasonId);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [currentUserId, hasPoolPlayers, poolRefreshKey, poolRoundNumber, poolSeasonId]);

  // Until the first week's pools settle too, so the panels paint together.
  const isSettling = data !== null && hasPoolPlayers && firstPoolSeasonId !== data.season.id;
  if (isSettling || (!data && !error)) {
    return <SeasonPlaceholder />;
  }

  if (error || !data) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-warning is-light">
          {error ?? "We could not load this season."}
        </div>
      </section>
    );
  }

  const { season } = data;
  const stage = seasonStage(season);
  // The season workspace opens with the button's module already open.
  const openSeasonWorkspace = (open: "decks" | "pool") => {
    navigate(`/seasons/${encodeURIComponent(season.id)}/season-vault-deck-builder?open=${open}`, {
      state: { seasonName: season.name }
    });
  };
  const dialogs = (
    <>
      {isRulesOpen ? (
        <SeasonRulesModal onClose={closeRules} season={season} windowBlocked={isRulesWindowBlocked} />
      ) : null}
      {poolPlayer ? (
        <SeasonPlayerPoolModal
          onClose={() => setPoolPlayer(null)}
          ownerUserId={poolPlayer.id}
          playerName={poolPlayer.name}
          seasonId={season.id}
          week={poolPlayer.week}
          windowBlocked={poolPlayer.windowBlocked}
        />
      ) : null}
    </>
  );
  const band = (
    <SeasonBand
      bracket={data.bracket}
      currentWeek={currentWeek}
      onOpenRules={openRules}
      onWeekChange={setWeekId}
      season={season}
      stage={stage}
      today={today}
      week={week}
      weeks={matchWeeks}
    />
  );
  // Your week is the season's members' own (#680): someone outside it sees the band and the tables only.
  const yourWeek =
    season.userIsParticipant && currentUserId ? (
      <YourWeek
        currentUserId={currentUserId}
        currentWeek={currentWeek}
        onOpenWorkspace={openSeasonWorkspace}
        onPoolsChanged={reloadPools}
        // The pool count is the one the players table shows for the viewer's row.
        ownPoolCards={poolCounts?.get(currentUserId)?.total ?? null}
        renderPlayerName={playerNameFor(currentWeek)}
        season={season}
        stage={stage}
        standings={data.standings}
      />
    ) : null;

  if (isUpcomingPage) {
    return (
      <section className="section psl-page-section">
        <div className="psl-season-page">
          {band}
          {yourWeek}
          <section aria-label="Upcoming season information" className="box psl-season-panel">
            <SeasonInfoGrid season={season} />
          </section>
          <DraftSchedulePanel renderPlayerName={playerNameFor(null)} schedule={data.schedule} />
        </div>
        {dialogs}
      </section>
    );
  }

  // A draft bracket isn't published yet, so players see it as no bracket (#705).
  const publishedBracket = data.bracket && data.bracket.status !== "draft" ? data.bracket : null;
  const championRow =
    stage === "finished" && publishedBracket?.championUserId
      ? (data.standings.find((row) => row.member.id === publishedBracket.championUserId) ?? null)
      : null;
  const showsPlayoffs = championRow === null && (publishedBracket !== null || season.lifecyclePhase === "playoffs");

  return (
    <section className="section psl-page-section">
      <div className="psl-season-page">
        {band}
        {season.inCatchUp ? <CatchUpBanner /> : null}
        {championRow && publishedBracket ? <ChampionBanner bracket={publishedBracket} champion={championRow} /> : null}
        {showsPlayoffs ? (
          <MemberPlayoffPanel
            bracket={publishedBracket}
            players={data.standings.map((row) => ({ user: row.member }))}
          />
        ) : null}
        {yourWeek}
        <div className="psl-season-main">
          <section aria-labelledby="season-players-heading" className="box psl-season-panel" id="season-league-table">
            <div className="psl-season-panel-head">
              <h2 className="psl-season-panel-title" id="season-players-heading">
                Players
              </h2>
              <div aria-label="Players view" className="psl-season-toggle" role="group">
                <button
                  aria-pressed={playersView === "standings"}
                  className="psl-season-toggle-button"
                  onClick={() => setPlayersView("standings")}
                  type="button"
                >
                  Standings
                </button>
                <button
                  aria-pressed={playersView === "pools"}
                  className="psl-season-toggle-button"
                  onClick={() => setPlayersView("pools")}
                  type="button"
                >
                  Card pools
                </button>
              </div>
              {week ? (
                <small className="psl-season-panel-note psl-text-long">As of week {week.roundNumber}</small>
              ) : null}
            </div>
            {/* Both views place players by the shown week's standings, so they wait for them alike. */}
            {shownStandingsError ? (
              <div className="notification is-warning is-light">{shownStandingsError}</div>
            ) : null}
            {playersView === "standings" ? (
              shownStandings ? (
                <StandingsTable
                  entries={shownStandings}
                  isPhone={isPhone}
                  renderPlayerName={playerNameFor(week)}
                  viewerId={currentUserId}
                />
              ) : shownStandingsError ? null : (
                <p aria-live="polite" className="notification is-light" role="status">
                  Loading standings for this week…
                </p>
              )
            ) : (
              <>
                {poolError ? <div className="notification is-warning is-light">{poolError}</div> : null}
                {!isPoolLoading && !poolError && !hasPoolPlayers ? (
                  <p className="psl-season-empty">Select a match week to compare season pools.</p>
                ) : null}
                {poolRows ? (
                  <PoolBreakdownTable
                    isPhone={isPhone}
                    renderPlayerName={playerNameFor(week)}
                    rows={poolRows}
                    viewerId={currentUserId}
                  />
                ) : isPoolLoading || (poolCounts && !shownStandingsError) ? (
                  <p aria-live="polite" className="notification is-light" role="status">
                    Loading the card pools for this week…
                  </p>
                ) : poolError || shownStandingsError ? null : (
                  <PoolBreakdownTable
                    isPhone={isPhone}
                    renderPlayerName={playerNameFor(week)}
                    rows={[]}
                    viewerId={currentUserId}
                  />
                )}
              </>
            )}
            <div className="psl-season-panel-foot">
              {isPhone ? "Swipe the table for more columns" : "Click a player's name to see their card pool."}
            </div>
          </section>

          <section aria-labelledby="season-matchups-heading" className="box psl-season-panel" id="season-matchups">
            <div className="psl-season-panel-head">
              <h2 className="psl-season-panel-title" id="season-matchups-heading">
                {week ? `${weekLabel(week)} matches` : "Matches"}
              </h2>
              {week ? (
                <small className="psl-season-panel-note">
                  <ShortOnPhones short={playedSummary(week)}>{`${weekDates(week)} · ${playedSummary(week)}`}</ShortOnPhones>
                </small>
              ) : null}
            </div>
            <WeeklyMatchBoard
              currentUserId={currentUserId}
              renderPlayerName={playerNameFor(week)}
              seasonId={season.id}
              selectedMatchWeek={week}
              standings={shownStandings}
            />
          </section>
        </div>
      </div>

      {dialogs}
    </section>
  );
}

// The band and the panels hold their space while the season loads (#687, #785).
function SeasonPlaceholder() {
  const lines = (
    <>
      <span className="psl-skeleton is-long" />
      <span className="psl-skeleton" />
      <span className="psl-skeleton is-long" />
    </>
  );
  return (
    <section className="section psl-page-section">
      <div className="psl-season-loading" role="status">
        <span className="is-sr-only">Loading the season…</span>
        <div aria-hidden="true" className="box psl-season-band">
          <span className="psl-season-emblem" />
          <div className="psl-season-band-title">
            <span className="psl-skeleton" />
            <span className="psl-skeleton is-long" />
          </div>
        </div>
        <div aria-hidden="true" className="psl-season-main">
          <div className="box psl-season-panel">{lines}</div>
          <div className="box psl-season-panel">{lines}</div>
        </div>
      </div>
    </section>
  );
}

// Whether the screen is phone-width, following app.css's phone rules; false where matchMedia is missing.
function useIsPhone(): boolean {
  const [isPhone, setIsPhone] = useState(
    () => typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      return undefined;
    }
    const query = window.matchMedia(PHONE_QUERY);
    const update = () => setIsPhone(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return isPhone;
}

// The season's name, sets, dates and stage in one band, with the page's one week picker and its rules (#704).
function SeasonBand({
  bracket,
  currentWeek,
  onOpenRules,
  onWeekChange,
  season,
  stage,
  today,
  week,
  weeks
}: {
  bracket: PlayoffBracket | null;
  currentWeek: MatchWeekView | null;
  onOpenRules: () => void;
  onWeekChange: (weekId: string) => void;
  season: SeasonDetail;
  stage: SeasonStage;
  today: string;
  week: MatchWeekView | null;
  weeks: MatchWeekView[];
}) {
  const { facts, shortFacts } = seasonFacts(season, stage, today);
  const label = stageLabel(season, stage, bracket, currentWeek, weeks.length);
  // "Regular season · Week 2 of 9" is "Week 2 of 9" on a phone.
  const shortLabel = stage === "regular" ? (label.split(" · ")[1] ?? null) : null;
  return (
    <section aria-labelledby="season-band-heading" className="box psl-season-band">
      <div aria-label={`${season.name} season symbol`} className="psl-season-emblem" role="img">
        {seasonEmblem(season)}
      </div>
      <div className="psl-season-band-title">
        <h2 className="psl-season-band-name" id="season-band-heading">
          {season.name}
        </h2>
        <p className="psl-season-band-facts">
          <ShortOnPhones short={shortFacts}>{facts}</ShortOnPhones>
        </p>
      </div>
      <span className={`psl-season-stage is-${stage}`}>
        <ShortOnPhones short={shortLabel}>{label}</ShortOnPhones>
      </span>
      <div className="psl-season-band-actions">
        {week ? <SeasonWeekPicker onChange={onWeekChange} week={week} weeks={weeks} /> : null}
        <button className="button" onClick={onOpenRules} type="button">
          <ShortOnPhones short="Rules">Season rules</ShortOnPhones>
        </button>
      </div>
    </section>
  );
}

function SeasonWeekPicker({
  onChange,
  week,
  weeks
}: {
  onChange: (weekId: string) => void;
  week: MatchWeekView;
  weeks: MatchWeekView[];
}) {
  const index = weeks.indexOf(week);
  const previous = weeks[index - 1] ?? null;
  const next = weeks[index + 1] ?? null;
  return (
    <div className="psl-season-week-picker">
      <button
        aria-label="Previous week"
        className="button psl-button-icon psl-button-step"
        disabled={previous === null}
        onClick={() => previous && onChange(previous.id)}
        type="button"
      >
        <ChevronLeft aria-hidden="true" size={16} />
      </button>
      <div className="psl-season-week-picker-field">
        <span aria-hidden="true" className="psl-season-week-picker-name">
          {weekLabel(week)}
        </span>
        <span className="psl-season-week-picker-dates">{weekDates(week)}</span>
        <select aria-label="Week" onChange={(event) => onChange(event.target.value)} value={week.id}>
          {weeks.map((option) => (
            <option key={option.id} value={option.id}>
              {weekLabel(option)}
            </option>
          ))}
        </select>
      </div>
      <button
        aria-label="Next week"
        className="button psl-button-icon psl-button-step"
        disabled={next === null}
        onClick={() => next && onChange(next.id)}
        type="button"
      >
        <ChevronRight aria-hidden="true" size={16} />
      </button>
    </div>
  );
}

// A finished season's champion, with the playoff page a click away.
function ChampionBanner({ bracket, champion }: { bracket: PlayoffBracket; champion: StandingRow }) {
  const { seasonId } = bracket;
  const final = bracket.matches.find((match) => match.winnerPlace === 1) ?? null;
  const finalMatchId = final?.matchId ?? null;
  const [finalResult, setFinalResult] = useState<MatchResult | null>(null);
  useEffect(() => {
    if (finalMatchId === null) {
      return;
    }
    let isMounted = true;
    loadMatchResult(seasonId, finalMatchId).then(
      (result) => {
        if (isMounted) {
          setFinalResult(result);
        }
      },
      // The score is a detail; the banner still names the champion and their record.
      () => undefined
    );
    return () => {
      isMounted = false;
    };
  }, [finalMatchId, seasonId]);
  const score =
    final && finalResult?.status === "confirmed" && finalResult.playerOneGameWins !== null
      ? winnerFirstScore(
          finalResult.winnerUserId,
          final.playerTwoUserId,
          finalResult.playerOneGameWins,
          finalResult.playerTwoGameWins,
          "-"
        )
      : null;
  return (
    <section aria-labelledby="season-champion-heading" className="psl-season-champion">
      <PlayerPicture player={champion.member} />
      <div className="psl-season-champion-copy">
        <h2 className="psl-season-kicker" id="season-champion-heading">
          Champion
        </h2>
        <strong className="psl-season-champion-name">{playerName(champion.member)}</strong>
        <span className="psl-season-champion-record">
          {`${score ? `Won the final ${score} · ` : ""}${champion.matchRecord} in the regular season`}
        </span>
      </div>
      <Link className="button psl-season-panel-action" to={playoffPagePath(bracket)}>
        Open playoff page
      </Link>
    </section>
  );
}

// The member's own corner of the page (#704): their match, Weekly Add, standing, season pool and decks.
function YourWeek({
  currentUserId,
  currentWeek,
  onOpenWorkspace,
  onPoolsChanged,
  ownPoolCards,
  renderPlayerName,
  season,
  stage,
  standings
}: {
  currentUserId: string;
  currentWeek: MatchWeekView | null;
  onOpenWorkspace: (open: "decks" | "pool") => void;
  onPoolsChanged: () => void;
  ownPoolCards: number | null;
  renderPlayerName: RenderPlayerName;
  season: SeasonDetail;
  stage: SeasonStage;
  standings: StandingRow[];
}) {
  const [deckCount, setDeckCount] = useState<number | null>(null);

  useEffect(() => {
    let isMounted = true;
    loadSeasonDecks(season.id, currentUserId).then(
      (decks) => {
        if (isMounted) {
          setDeckCount(decks.length);
        }
      },
      // The count is a hint; the button still opens the decks.
      () => undefined
    );
    return () => {
      isMounted = false;
    };
  }, [currentUserId, season.id]);

  return (
    <section
      aria-labelledby="season-your-week-heading"
      className={`psl-season-your-week${stage === "regular" ? " is-regular" : ""}`}
    >
      <h2 className="is-sr-only" id="season-your-week-heading">
        Your week
      </h2>
      {stage === "regular" ? (
        <YourMatchCard
          currentUserId={currentUserId}
          currentWeek={currentWeek}
          renderPlayerName={renderPlayerName}
          seasonId={season.id}
          standings={standings}
        />
      ) : null}
      {stage === "regular" || stage === "playoffs" ? (
        <WeeklyAddCard
          currentWeekNumber={stage === "regular" ? (currentWeek?.roundNumber ?? null) : null}
          onPoolsChanged={onPoolsChanged}
          season={season}
        />
      ) : null}
      {stage === "upcoming" ? null : <YourStandingCard currentUserId={currentUserId} standings={standings} />}
      <SeasonCard isTitleHiddenOnPhones title="Your season cards">
        <div className="psl-season-card-links">
          <button className="button psl-season-card-link" onClick={() => onOpenWorkspace("pool")} type="button">
            <span>My season pool</span>{" "}
            {ownPoolCards === null ? null : <small className="psl-text-long">{countLabel(ownPoolCards, "card")}</small>}
          </button>
          <button className="button psl-season-card-link" onClick={() => onOpenWorkspace("decks")} type="button">
            <span>My season decks</span>{" "}
            {deckCount === null ? null : <small className="psl-text-long">{countLabel(deckCount, "deck")}</small>}
          </button>
        </div>
      </SeasonCard>
    </section>
  );
}

function SeasonCard({
  children,
  className = "",
  isTitleHiddenOnPhones = false,
  title
}: {
  children: ReactNode;
  className?: string;
  isTitleHiddenOnPhones?: boolean;
  title: string;
}) {
  const headingId = useId();
  return (
    <article aria-labelledby={headingId} className={`psl-season-card ${className}`.trim()}>
      <h3 className={`psl-season-kicker${isTitleHiddenOnPhones ? " psl-text-long" : ""}`} id={headingId}>
        {title}
      </h3>
      {children}
    </article>
  );
}

// A player's round picture, or a "?" for a seat nobody holds yet.
function PlayerPicture({ player }: { player: Pick<SchedulePlayer, "avatarUrl" | "displayName" | "username"> | null }) {
  if (!player) {
    return (
      <span aria-hidden="true" className="psl-season-player-avatar is-empty">
        ?
      </span>
    );
  }
  const name = playerName(player);
  return (
    <div aria-label={`${name} profile picture`} className="psl-season-player-avatar" role="img">
      <PlayerAvatar name={name} src={player.avatarUrl} />
    </div>
  );
}

function YourMatchCard({
  currentUserId,
  currentWeek,
  renderPlayerName,
  seasonId,
  standings
}: {
  currentUserId: string;
  currentWeek: MatchWeekView | null;
  renderPlayerName: RenderPlayerName;
  seasonId: string;
  standings: StandingRow[];
}) {
  const weekMatches = currentWeek ? sortWeekMatches(currentWeek.matches) : [];
  const matchIndex = weekMatches.findIndex(
    (match) =>
      match.playerOne?.id === currentUserId ||
      match.playerTwo?.id === currentUserId ||
      match.byePlayer?.id === currentUserId
  );
  const match = weekMatches[matchIndex] ?? null;

  if (!match) {
    return (
      <SeasonCard className="is-highlighted" title="Your match this week">
        <p className="psl-season-card-sub">No match this week.</p>
      </SeasonCard>
    );
  }
  if (match.isBye) {
    return (
      <SeasonCard className="is-highlighted" title="Your match this week">
        <div className="psl-season-card-big">Bye this week</div>
        <p className="psl-season-card-sub">No opponent seated</p>
      </SeasonCard>
    );
  }

  const opponent = match.playerOne?.id === currentUserId ? match.playerTwo : match.playerOne;
  const opponentName = slotPlayerName(opponent);
  const opponentStanding = opponent ? (standings.find((row) => row.member.id === opponent.id) ?? null) : null;
  return (
    <SeasonCard className="is-highlighted" title="Your match this week">
      <div className="psl-season-card-big">
        <PlayerPicture player={opponent} />
        <span>vs</span>
        <span className="psl-season-player-name">
          {opponent ? renderPlayerName(opponent.id, opponentName) : opponentName}
        </span>
        {opponentStanding ? (
          <span className="psl-season-card-record psl-text-long">
            {`#${opponentStanding.rank} · ${opponentStanding.matchRecord}`}
          </span>
        ) : null}
      </div>
      <p className="psl-season-card-sub">
        {`${tableLabel(match, matchIndex + 1)} · ${displayMatchTime(match)}`}
        <span aria-hidden="true" className="psl-text-short">{` · ${matchStatus(match)[0]}`}</span>
      </p>
      <div className="psl-season-card-actions">
        {/* A phone writes the status in the line above, so the button takes the card's width. */}
        <span className="psl-text-long">
          <MatchStatus match={match} />
        </span>
        <MatchDetailsLink isButton match={match} seasonId={seasonId} />
      </div>
    </SeasonCard>
  );
}

// The Weekly Add this page never had (#704): the week's allowance, when it closes, and its button.
function WeeklyAddCard({
  currentWeekNumber,
  onPoolsChanged,
  season
}: {
  // The regular season's current week, null in another stage.
  currentWeekNumber: number | null;
  onPoolsChanged: () => void;
  season: SeasonDetail;
}) {
  const weeklyAdd = useWeeklyAdd(season.id, season.name);
  // Closing or leaving the page with unsaved picks asks first (#361).
  const leaveWarning = useUnsavedChangesWarning(weeklyAdd.isDirty, "this Weekly Add");
  const { allowance, poolReloadKey } = weeklyAdd;

  // A result entered elsewhere can open or lock a week, with no Weekly Add news (#704): coming back loads it again.
  const refreshRef = useRef(weeklyAdd.refresh);
  useEffect(() => {
    refreshRef.current = weeklyAdd.refresh;
  });
  useEffect(() => {
    const refreshOnFocus = () => refreshRef.current();
    window.addEventListener("focus", refreshOnFocus);
    return () => window.removeEventListener("focus", refreshOnFocus);
  }, []);

  // A Weekly Add saved here or in another window changes the viewer's pool; the page doesn't hear its own saves.
  useEffect(() => {
    if (poolReloadKey > 0) {
      onPoolsChanged();
    }
  }, [onPoolsChanged, poolReloadKey]);

  const usedShare =
    allowance && allowance.allowanceCards > 0
      ? Math.min(100, Math.round((allowance.submittedCards / allowance.allowanceCards) * 100))
      : 0;
  return (
    <SeasonCard className="is-weekly-add" title="Weekly Add">
      <div className="psl-season-weekly-add-stat">
        {allowance ? (
          <p className="psl-season-weekly-add-used">
            {/* Stored week N + 1 is Week N's. A phone leaves "This week" out, never another week's name. */}
            {allowance.weekNumber - 1 === currentWeekNumber ? (
              <span className="psl-text-long">This week </span>
            ) : (
              `${weeklyAddWeekLabel(allowance.weekNumber)}: `
            )}
            <b>{`${allowance.submittedCards} of ${allowance.allowanceCards}`}</b> used
          </p>
        ) : null}
        <span aria-hidden="true" className="psl-season-meter">
          <i style={{ width: `${usedShare}%` }} />
        </span>
      </div>
      {weeklyAdd.deadline ? <p className="psl-season-card-sub">{weeklyAdd.deadline}</p> : null}
      <div className="psl-season-card-actions psl-season-weekly-add-action">
        {weeklyAdd.renderButton("button is-primary")}
      </div>
      {weeklyAdd.dialogs}
      {leaveWarning}
    </SeasonCard>
  );
}

function YourStandingCard({ currentUserId, standings }: { currentUserId: string; standings: StandingRow[] }) {
  const standing = standings.find((row) => row.member.id === currentUserId) ?? null;
  return (
    <SeasonCard isTitleHiddenOnPhones title="Your standing">
      {standing ? (
        <div className="psl-season-card-stats">
          <div>
            <b>{ordinal(standing.rank)}</b>
            <span>of {standings.length}</span>
          </div>
          <div>
            <b>{standing.matchRecord}</b>
            <span>record</span>
          </div>
          <div>
            <b>{standing.totalPoints}</b>
            <span>points</span>
          </div>
        </div>
      ) : (
        <p className="psl-season-card-sub">No standings yet.</p>
      )}
    </SeasonCard>
  );
}

function SeasonInfoGrid({ season }: { season: SeasonDetail }) {
  const rows = [
    { label: "Selected set", value: season.selectedSet ? setLabel(season.selectedSet) : "Not selected" },
    {
      label: additionalSetsLabel(season),
      value: season.additionalSelectedSets.map((set) => set.name).join(", ") || "No additional set"
    },
    { label: "Regular season", value: shortRange(season.seasonStartDate, season.seasonEndDate) ?? "Date TBD" },
    { label: "Playoff window", value: shortRange(season.playoffStartDate, season.playoffEndDate) ?? "Date TBD" },
    { label: "Week start", value: formatLifecyclePhase(season.weekStartDay) },
    {
      label: "Participants",
      value: `${season.activeParticipantCount} of ${season.participantLimit}`
    },
    { label: "Playoffs", value: playoffFormatShort(playoffPlayerCount(season)) },
    { label: "Deck minimum", value: `${season.deckMinimumSize} cards` },
    {
      label: "Max copies",
      value: season.maxCopiesPerCard === null ? "No maximum" : String(season.maxCopiesPerCard)
    },
    { label: "Initial packs", value: String(season.initialPackCount) },
    { label: "Season packs", value: String(season.seasonPackCount) },
    { label: "Additional season packs", value: String(season.secondarySeasonPackCount) }
  ];

  return <SeasonInfoList rows={rows} />;
}

// An upcoming season's draft schedule, one week at a time: who meets whom, before any table or time is set.
function DraftSchedulePanel({
  renderPlayerName,
  schedule
}: {
  renderPlayerName: RenderPlayerName;
  schedule: SeasonSchedule | null;
}) {
  const [pageIndex, setPageIndex] = useState(0);
  const weeks = useMemo(() => buildScheduleWeeks(schedule), [schedule]);
  // A redrawn schedule can have fewer weeks than the page shown.
  const index = Math.min(pageIndex, weeks.length - 1);
  const week = weeks[index] ?? null;
  const nameOf = (player: SchedulePlayer | null) => (
    <span className="psl-season-player-name">
      {player ? renderPlayerName(player.id, playerName(player)) : slotPlayerName(player)}
    </span>
  );
  return (
    <section aria-labelledby="season-draft-schedule-heading" className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <h2 className="psl-season-panel-title" id="season-draft-schedule-heading">
          Draft schedule
        </h2>
        {week ? (
          <div aria-label="Draft schedule week" className="psl-season-week-pager psl-season-panel-action" role="group">
            <button
              aria-label="Previous week"
              className="button psl-button-icon psl-button-low"
              disabled={index === 0}
              onClick={() => setPageIndex(index - 1)}
              type="button"
            >
              <ChevronLeft aria-hidden="true" size={16} />
            </button>
            <small className="psl-season-panel-note">{`Week ${index + 1} of ${weeks.length}`}</small>
            <button
              aria-label="Next week"
              className="button psl-button-icon psl-button-low"
              disabled={index === weeks.length - 1}
              onClick={() => setPageIndex(index + 1)}
              type="button"
            >
              <ChevronRight aria-hidden="true" size={16} />
            </button>
          </div>
        ) : null}
      </div>
      {week === null ? (
        <p className="psl-season-empty">{schedule ? "No weeks scheduled." : "No schedule available."}</p>
      ) : week.matches.length === 0 ? (
        <p className="psl-season-empty">No matches this week.</p>
      ) : (
        <div className="psl-season-match-list">
          {week.matches.map((match, matchIndex) => (
            <article
              aria-label={matchupLabel(match, matchIndex + 1)}
              className={`psl-season-match-row${match.isBye ? " is-bye" : ""}`}
              key={match.id}
            >
              <div className="psl-season-seat">
                <span aria-hidden="true">
                  W<b>{week.roundNumber}</b>
                </span>
                <span className="is-sr-only">{week.label}</span>
              </div>
              <div className="psl-season-match-players">
                <div className="psl-season-match-line">
                  {match.isBye ? (
                    <>
                      <div className="psl-season-match-player">{nameOf(match.byePlayer)}</div>
                      <span className="psl-season-match-note">has a bye</span>
                    </>
                  ) : (
                    <>
                      <div className="psl-season-match-player">{nameOf(match.playerOne)}</div>
                      <div className="psl-season-match-opponent">
                        <span className="psl-season-match-versus">vs</span>
                        <div className="psl-season-match-player">{nameOf(match.playerTwo)}</div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

interface SeasonInfoRow {
  label: string;
  value: string;
  // A second line under the value.
  detail?: string;
}

function SeasonInfoList({ className = "psl-season-info-grid", rows }: { className?: string; rows: SeasonInfoRow[] }) {
  return (
    <dl className={className}>
      {rows.map((row) => (
        <div className="psl-season-info-item" key={row.label}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
          {row.detail ? <dd>{row.detail}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

function setLabel(set: { code: string; name: string }): string {
  return `${set.name} (${set.code.toUpperCase()})`;
}

function additionalSetsLabel(season: SeasonDetail): string {
  return season.additionalSelectedSets.length > 1 ? "Additional sets" : "Additional set";
}

// Every league fact the retired /details page showed (#521), above the written rules.
function leagueInformation(season: SeasonDetail): SeasonInfoRow[] {
  const fallbackSet = season.includedBasicLandFallbackSet;
  return [
    { label: "Status", value: formatLifecyclePhase(season.status) },
    {
      label: "Selected set",
      value: season.selectedSet ? setLabel(season.selectedSet) : "Not selected",
      detail: fallbackSet ? `Basic lands from ${setLabel(fallbackSet)}` : undefined
    },
    ...(season.additionalSelectedSets.length > 0
      ? [{ label: additionalSetsLabel(season), value: season.additionalSelectedSets.map(setLabel).join(", ") }]
      : []),
    {
      label: "Regular season",
      value: formatDateRange(season.seasonStartDate, season.seasonEndDate),
      detail: `Weeks begin ${formatLifecyclePhase(season.weekStartDay)}.`
    },
    {
      label: "Playoffs",
      value: formatDateRange(season.playoffStartDate, season.playoffEndDate),
      detail: playoffFormatSummary(playoffPlayerCount(season))
    },
    { label: "Deck minimum", value: `${season.deckMinimumSize} cards` },
    {
      label: "Copy limit",
      value: season.maxCopiesPerCard === null ? "No copy limit" : `${season.maxCopiesPerCard} per card`
    },
    { label: "Initial packs", value: String(season.initialPackCount) },
    { label: "Season packs", value: String(season.seasonPackCount) },
    { label: "Additional season packs", value: String(season.secondarySeasonPackCount) },
    { label: "Rules timezone", value: season.businessTimezone, detail: "Participation is invite only." },
    { label: "Participants", value: `${season.activeParticipantCount} of ${season.participantLimit}` }
  ];
}

type RenderPlayerName = (userId: string, name: string) => ReactNode;

function WeeklyMatchBoard({
  currentUserId,
  renderPlayerName,
  seasonId,
  selectedMatchWeek,
  standings
}: {
  currentUserId: string | null;
  renderPlayerName: RenderPlayerName;
  seasonId: string;
  selectedMatchWeek: MatchWeekView | null;
  // The shown week's, for each player's place and record; null while they load or when they could not.
  standings: StandingRow[] | null;
}) {
  if (!selectedMatchWeek) {
    return <p className="psl-season-empty">No published schedule yet.</p>;
  }

  const weekMatches = sortWeekMatches(selectedMatchWeek.matches);

  return weekMatches.length > 0 ? (
    <div className="psl-season-match-list" aria-label={`${selectedMatchWeek.label} pairings`}>
      {weekMatches.map((match, index) => (
        <WeeklyMatchRow
          currentUserId={currentUserId}
          key={match.id}
          match={match}
          matchNumber={index + 1}
          renderPlayerName={renderPlayerName}
          seasonId={seasonId}
          standings={standings}
        />
      ))}
    </div>
  ) : (
    <p className="psl-season-empty">No matches are scheduled for this week.</p>
  );
}

function WeeklyMatchRow({
  currentUserId,
  match,
  matchNumber,
  renderPlayerName,
  seasonId,
  standings
}: {
  currentUserId: string | null;
  match: ScheduleMatch;
  matchNumber: number;
  renderPlayerName: RenderPlayerName;
  seasonId: string;
  standings: StandingRow[] | null;
}) {
  const isOwnMatch = Boolean(
    currentUserId && (match.playerOne?.id === currentUserId || match.playerTwo?.id === currentUserId)
  );
  const isViewerRow = isOwnMatch || Boolean(currentUserId && match.byePlayer?.id === currentUserId);
  const playerProps = { currentUserId, match, renderPlayerName, standings };

  return (
    <article
      aria-label={matchupLabel(match, matchNumber)}
      className={`psl-season-match-row${isViewerRow ? " is-viewer" : ""}${match.isBye ? " is-bye" : ""}`}
    >
      <SeatTile match={match} matchNumber={matchNumber} />
      <div className="psl-season-match-players">
        <div className="psl-season-match-line">
          {match.isBye && match.byePlayer ? (
            <>
              <WeeklyMatchPlayer player={match.byePlayer} {...playerProps} />
              <span className="psl-season-match-note">has a bye</span>
            </>
          ) : (
            <>
              <WeeklyMatchPlayer player={match.playerOne} {...playerProps} />
              <div className="psl-season-match-opponent">
                <span className="psl-season-match-versus">vs</span>
                <WeeklyMatchPlayer player={match.playerTwo} {...playerProps} />
              </div>
            </>
          )}
        </div>
        <span className={`psl-season-match-when${match.isBye ? " psl-text-long" : ""}`}>
          {match.isBye ? "No opponent seated" : displayMatchTime(match)}
        </span>
      </div>
      {/* Its own grid cell, under the players on phones: it never covers a name (#677). */}
      <div className="psl-season-match-result">
        <MatchStatus match={match} />
        <MatchDetailsLink match={match} seasonId={seasonId} viewerId={currentUserId} />
      </div>
    </article>
  );
}

// The seat as a small tile: MAIN, T2 or BYE, with its full name for screen readers.
function SeatTile({ match, matchNumber }: { match: ScheduleMatch; matchNumber: number }) {
  const isMain = match.isMainTable && !match.isBye;
  return (
    <div className={`psl-season-seat${isMain ? " is-main" : ""}`}>
      <span aria-hidden="true">
        {match.isBye ? "BYE" : isMain ? "MAIN" : (
          <>
            T<b>{matchNumber}</b>
          </>
        )}
      </span>
      <span className="is-sr-only">{tableLabel(match, matchNumber)}</span>
    </div>
  );
}

// Match details opens on the viewer's own match and on a final result, never on a bye (#494).
function MatchDetailsLink({
  isButton = false,
  match,
  seasonId,
  viewerId = null
}: {
  // Your match's card has a button; a schedule row a text link (#785).
  isButton?: boolean;
  match: ScheduleMatch;
  seasonId: string;
  // The viewer, when the match may not be theirs; left out where it always is.
  viewerId?: string | null;
}) {
  const isOwnMatch =
    viewerId === null || match.playerOne?.id === viewerId || match.playerTwo?.id === viewerId;
  const hasFinalResult = ["confirmed", "forfeit", "cancelled"].includes(match.resultSummary?.status ?? "");
  if (match.isBye || !(isOwnMatch || hasFinalResult)) {
    return null;
  }
  return (
    <Link
      aria-label={`Match details for ${slotPlayerName(match.playerOne)} vs ${slotPlayerName(match.playerTwo)}`}
      className={isButton ? "button" : "psl-season-match-link"}
      to={`/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(match.id)}`}
    >
      Match details{isButton ? null : <span aria-hidden="true"> ›</span>}
    </Link>
  );
}

function WeeklyMatchPlayer({
  currentUserId,
  match,
  player,
  renderPlayerName,
  standings
}: {
  currentUserId: string | null;
  match: ScheduleMatch;
  player: SchedulePlayer | null;
  renderPlayerName: RenderPlayerName;
  standings: StandingRow[] | null;
}) {
  if (!player) {
    return (
      <div className="psl-season-match-player">
        <PlayerPicture player={null} />
        <span className="psl-season-match-note">TBD · Awaiting seat</span>
      </div>
    );
  }

  const standing = standings?.find((row) => row.member.id === player.id) ?? null;
  const username = playerName(player);
  const isWinner =
    match.resultSummary?.status === "confirmed" && match.resultSummary.winnerUserId === player.id;

  return (
    <div className={`psl-season-match-player${isWinner ? " is-winner" : ""}`}>
      <PlayerPicture player={player} />
      {/* Beside the picture, as the season page mockup shows it (#683): never over the picture or the name. */}
      {standing ? <span className="psl-season-match-rank psl-text-long">{`#${standing.rank}`}</span> : null}
      <span className="psl-season-player-name">{renderPlayerName(player.id, username)}</span>
      {player.id === currentUserId ? <span className="psl-season-you">You</span> : null}
      {standings === null ? null : (
        <span className={`psl-season-match-record${match.isBye ? " psl-text-long" : ""}`}>
          {standing?.matchRecord ?? "0-0"}
        </span>
      )}
    </div>
  );
}

// A player's picture and name, with the leader and the viewer marked (#704).
function PlayerLabel({
  isLeader = false,
  member,
  renderPlayerName,
  viewerId
}: {
  isLeader?: boolean;
  member: StandingRow["member"];
  renderPlayerName: RenderPlayerName;
  viewerId: string | null;
}) {
  return (
    <div className="psl-season-player">
      <PlayerPicture player={member} />
      <span className="psl-season-player-name">{renderPlayerName(member.id, playerName(member))}</span>
      {isLeader ? (
        <span className="psl-season-leader">
          <span aria-hidden="true">♛</span>
          <span className="psl-text-long"> Leader</span>
        </span>
      ) : null}
      {member.id === viewerId ? <span className="psl-season-you">You</span> : null}
    </div>
  );
}

interface NumberColumn<Row> {
  // The column's short header on phones, read out in full.
  short?: string;
  isKey?: boolean;
  label: string;
  value: (row: Row) => ReactNode;
}

const STANDING_COLUMNS: NumberColumn<StandingRow>[] = [
  { label: "Record", value: (row) => row.matchRecord },
  { label: "Games won", value: (row) => row.gameWins },
  { isKey: true, label: "Points", value: (row) => row.totalPoints },
  // The server sends "-" before a player has one.
  { label: "Power ranking", value: (row) => (row.powerRanking === "-" ? "–" : row.powerRanking) }
];
// On phones the key number comes second, so it shows before the table scrolls (#677).
const PHONE_STANDING_COLUMNS = [STANDING_COLUMNS[0], STANDING_COLUMNS[2], STANDING_COLUMNS[1], STANDING_COLUMNS[3]];

const RARITY_COLUMNS: NumberColumn<PoolBreakdownRow>[] = [
  { label: "Common", short: "C", value: (row) => row.common },
  { label: "Uncommon", short: "U", value: (row) => row.uncommon },
  { label: "Rare", short: "R", value: (row) => row.rare },
  { label: "Mythic", short: "M", value: (row) => row.mythic }
];
const TOTAL_COLUMN: NumberColumn<PoolBreakdownRow> = { isKey: true, label: "Total", value: (row) => row.total };

function NumberHeaders<Row>({ columns, isPhone }: { columns: NumberColumn<Row>[]; isPhone: boolean }) {
  return columns.map((column) =>
    isPhone && column.short ? (
      <th aria-label={column.label} className="psl-season-number-cell" key={column.label} scope="col">
        {column.short}
      </th>
    ) : (
      <th className="psl-season-number-cell" key={column.label} scope="col">
        {column.label}
      </th>
    )
  );
}

function NumberCells<Row>({ columns, row }: { columns: NumberColumn<Row>[]; row: Row }) {
  return columns.map((column) => (
    <td className={`psl-season-number-cell${column.isKey ? " is-key" : ""}`} key={column.label}>
      {column.value(row)}
    </td>
  ));
}

function RankHeader({ isPhone }: { isPhone: boolean }) {
  return isPhone ? (
    <th aria-label="Rank" className="psl-season-rank-cell" scope="col">
      #
    </th>
  ) : (
    <th className="psl-season-rank-cell" scope="col">
      Rank
    </th>
  );
}

function StandingsTable({
  entries,
  isPhone,
  renderPlayerName,
  viewerId
}: {
  entries: StandingRow[];
  isPhone: boolean;
  renderPlayerName: RenderPlayerName;
  viewerId: string | null;
}) {
  const columns = isPhone ? PHONE_STANDING_COLUMNS : STANDING_COLUMNS;
  return (
    // The outer box holds still while the table scrolls, so its fade stays on the right edge (#677).
    <div className="psl-season-table-wrap">
      <div className="table-container">
        <table aria-label="Current standings" className="table is-fullwidth psl-season-table">
          <thead>
            <tr>
              <RankHeader isPhone={isPhone} />
              <th className="psl-season-player-cell" scope="col">
                Player
              </th>
              <NumberHeaders columns={columns} isPhone={isPhone} />
            </tr>
          </thead>
          <tbody>
            {entries.length > 0 ? (
              entries.map((entry, index) => (
                <tr className={entry.member.id === viewerId ? "is-viewer" : undefined} key={entry.member.id}>
                  <td className={`psl-season-rank-cell${index === 0 ? " is-leader" : ""}`}>{entry.rank}</td>
                  <td className="psl-season-player-cell">
                    <PlayerLabel
                      isLeader={index === 0}
                      member={entry.member}
                      renderPlayerName={renderPlayerName}
                      viewerId={viewerId}
                    />
                  </td>
                  <NumberCells columns={columns} row={entry} />
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={2 + columns.length}>No standings yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PoolBreakdownTable({
  isPhone,
  renderPlayerName,
  rows,
  viewerId
}: {
  isPhone: boolean;
  renderPlayerName: RenderPlayerName;
  rows: PoolBreakdownRow[];
  viewerId: string | null;
}) {
  // On phones the total comes right after the packs, before the table scrolls (#677).
  const columns = isPhone ? [TOTAL_COLUMN, ...RARITY_COLUMNS] : [...RARITY_COLUMNS, TOTAL_COLUMN];
  const columnCount = 2 + columns.length + (isPhone ? 1 : 0);
  return (
    // The outer box holds still while the table scrolls, so its fade stays on the right edge (#677).
    <div className="psl-season-table-wrap">
      <div className="table-container">
        <table aria-label="Pool rarity breakdown" className="table is-fullwidth psl-season-table">
          <thead>
            <tr>
              {isPhone ? <RankHeader isPhone /> : null}
              <th className="psl-season-player-cell" scope="col">
                Player
              </th>
              <th className="psl-season-packs-cell" scope="col">
                Packs
              </th>
              <NumberHeaders columns={columns} isPhone={isPhone} />
            </tr>
          </thead>
          <tbody>
            {rows.length > 0 ? (
              rows.map((row) => (
                <tr className={row.userId === viewerId ? "is-viewer" : undefined} key={row.userId}>
                  {isPhone ? <td className="psl-season-rank-cell">{row.rank}</td> : null}
                  <th className="psl-season-player-cell" scope="row">
                    <PlayerLabel member={row.member} renderPlayerName={renderPlayerName} viewerId={viewerId} />
                  </th>
                  <td className="psl-season-packs-cell">
                    <span aria-hidden="true" className="psl-season-meter is-mini">
                      <i
                        style={{
                          width: `${row.seasonPackCount > 0 ? Math.min(100, Math.round((row.packsEarned / row.seasonPackCount) * 100)) : 0}%`
                        }}
                      />
                    </span>
                    {row.packsEarned} / {row.seasonPackCount}
                  </td>
                  <NumberCells columns={columns} row={row} />
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={columnCount}>No pool data loaded for this match week.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SeasonRulesModal({
  onClose,
  season,
  windowBlocked = false
}: {
  onClose: () => void;
  season: SeasonDetail;
  windowBlocked?: boolean;
}) {
  return (
    <div className="modal is-active">
      <button
        aria-label="Close season rules"
        className="modal-background psl-modal-background-button"
        onClick={onClose}
        type="button"
      />
      <div aria-modal="true" className="modal-card psl-playoff-rules-modal" role="dialog">
        <header className="modal-card-head psl-card-modal-head">
          <div className="psl-card-modal-title-row">
            <h2 className="modal-card-title">Season rules</h2>
          </div>
          <button
            aria-label="Close season rules"
            className="delete psl-card-modal-close"
            onClick={onClose}
            type="button"
          />
        </header>
        <section className="modal-card-body psl-playoff-rules-content">
          {windowBlocked ? <WindowBlockedNote /> : null}
          <SeasonRulesContent season={season} />
        </section>
      </div>
    </div>
  );
}

// The season rules in their own window (#475), as the Season rules pop-up shows them.
export function SeasonRulesWindow() {
  const { seasonId } = useParams();
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!seasonId) {
      return;
    }
    let isMounted = true;
    loadSeason(seasonId).then(
      (loaded) => {
        if (isMounted) {
          setSeason(loaded);
        }
      },
      (caught: unknown) => {
        if (isMounted) {
          setError(safeSeasonWindowError(caught, "We could not find this season.", "We could not load this season."));
        }
      }
    );
    return () => {
      isMounted = false;
    };
  }, [seasonId]);

  return (
    <ViewerWindowFrame
      isLoading={season === null}
      loadError={error}
      title={season ? `Season rules · ${season.name}` : "Season rules"}
    >
      {season ? (
        <section className="box psl-playoff-rules-content">
          {/* The rules' headings start at h3, under the pop-up's h2 title; here this h2 takes its place (#684). */}
          <h2 className="is-sr-only">Season rules</h2>
          <SeasonRulesContent season={season} />
        </section>
      ) : null}
    </ViewerWindowFrame>
  );
}

function SeasonRulesContent({ season }: { season: SeasonDetail }) {
  return (
    <>
      <section aria-label="League information">
        <SeasonInfoList className="psl-season-info-grid mb-4" rows={leagueInformation(season)} />
      </section>
      <div className="content">
        {hasSavedRules(season.rulesText) ? (
          <>
            <SeasonRulesMarkdown text={season.rulesText} />
            {season.rulesUpdatedAt ? (
              <p>
                {`Last updated ${formatLocalDate(season.rulesUpdatedAt)} by ${
                  season.rulesUpdatedByName ?? "a commissioner"
                }`}
              </p>
            ) : null}
          </>
        ) : (
          <SeasonFourRules />
        )}
      </div>
    </>
  );
}

// shortcut: hardcoded Season 4 rules, the fallback for a season with no saved rules; remove once the commissioner has pasted the Season 4 rules into the Rules editor.
function SeasonFourRules() {
  return (
    <>
      <h3>Overview</h3>
      <p>
        Welcome to the Progressive Sealed League Season 4: Star Trek! In this league, 9 players will engage
        in a series of matches using Star Trek play boosters and collector's boosters. Below are the rules
        and guidelines for participation.
      </p>

      <h3>League Format</h3>
      <h4>Initial Setup</h4>
      <ul>
        <li>
          Each player will open 6 play packs from Star Trek starting no earlier than 9:00 PM on November 28,
          2026.
        </li>
        <li>These packs must be pulled on stream with at least one league member to verify pulls.</li>
        <li>Players must register their card pool on the league website.</li>
      </ul>

      <h4>Match Format</h4>
      <p>
        Best of Three (Bo3). Sideboarding is your entire pool. You may swap out an entire deck in between
        games if you like. Matches will be played using "SpellTable". If you do not know how to use
        SpellTable, consult league veterans. Matches will be using standard limited rules: 20 life, 40-card
        decks, flip a coin to go first, loser of the first game gets pick of the second game start.
      </p>
      <p>
        Matches will occur once a week, with players determining their match timing prior to the next week's
        posting.
      </p>
      <ul>
        <li>
          Matches open at 12:00 AM Saturday of the corresponding week and end at 11:59 PM the following
          Friday.
        </li>
        <li>Matches can be played at any time in this window.</li>
        <li>If you play your next week's opponent before the window opens, the match does not count.</li>
        <li>
          Each player gets ONE cancellation. If both players use their cancellation and a match time cannot
          be found within the window, the player that cancelled the soonest to match time will be declared
          the loser. (If someone cancels the day before, they win over the person that cancels the hour
          before.) Don't be a dick. If you would win a week this way and I see you in Discord playing a game,
          I'll DQ the week.
        </li>
        <li>
          Matches cannot be held up for reasons such as "out of packs, waiting for packs, waiting for
          TCG-adjacent supplies".
        </li>
        <li>Have all of your supplies ready by the week's start or risk being at a disadvantage.</li>
      </ul>

      <h4>Match Outcomes</h4>
      <ul>
        <li>Winner must score the match on the league website.</li>
        <li>
          <strong>Winner's Reward</strong>: The winner of the match has the option to open{" "}
          <strong>1 additional pack</strong> at the conclusion of the match.
        </li>
        <li>
          <strong>Loser's Reward</strong>: The loser has the option to open{" "}
          <strong>2 additional packs</strong> on stream.
        </li>
        <li>
          <strong>Bye Week</strong>: The player on bye has the option to open <strong>1 additional pack</strong>{" "}
          on stream during that week's match window.
        </li>
      </ul>

      <h3>Gameplay Rules</h3>
      <h4>Observers</h4>
      <ul>
        <li>Observers are welcome during matches.</li>
        <li>Gameplay Assistance: Any help beyond rules checking is strictly prohibited.</li>
      </ul>

      <h4>Round Robin Format</h4>
      <ul>
        <li>
          Players will compete in a <strong>round robin</strong> format, playing against all other
          participants one time in the regular season.
        </li>
        <li>
          With 9 players, the regular season runs 9 weeks. Each week one player is on bye, and every player
          gets exactly one bye week.
        </li>
      </ul>

      <h4>Tournament Structure</h4>
      <ul>
        <li>
          At the end of the round robin, players will be sorted by their match records for a
          single-elimination Bo3 tournament.
        </li>
        <li>
          Players have the option to open 1 Collector Booster (or 2 additional play boosters) at the start of
          the tournament. There are no extra packs for the rest of the tournament.
        </li>
        <li>
          If you do not have your packs ready prior to the tournament start date, you cannot add them later.
          If you plan on adding a CBP to your pool, order that shit now.
        </li>
      </ul>
      <p>
        Tournament seeding: Seed 1 receives a bye for the first playoff week. First-week matchups are 2-9,
        3-8, 4-7, 5-6. Highest remaining vs. lowest remaining reseeding throughout the rounds.
      </p>

      <h4>Card Notation</h4>
      <p>
        All cards that will possibly be played must be recorded on the league website for verification. The
        initial pool MUST be listed. If you pull cards that you intend to use in subsequent packs, you must
        record them. If you play a card at any time that is not in your pool prior to match start, you are
        DQ'd from the week.
      </p>

      <h3>Prizes</h3>
      <ul>
        <li>Bragging rights. Any side bets participants want to put on their own games are open season.</li>
        <li>Owner of the Championship Belt until next season.</li>
      </ul>

      <h3>Misc. Rules</h3>
      <ul>
        <li>No card trading, swapping or antes.</li>
        <li>
          No proxies for lands. If you don't have the correct lands, you can't substitute lands and expect
          your opponent to keep track of different colors.
        </li>
      </ul>
    </>
  );
}

async function loadOptionalSchedule(seasonId: string): Promise<SeasonSchedule | null> {
  try {
    return await loadSeasonSchedule(seasonId, "published");
  } catch (caught) {
    if (caught instanceof ApiClientError && caught.code === "schedule_not_found") {
      return null;
    }
    throw caught;
  }
}

async function loadOptionalDraftSchedule(seasonId: string): Promise<SeasonSchedule | null> {
  try {
    return await loadSeasonSchedule(seasonId, "draft");
  } catch (caught) {
    if (caught instanceof ApiClientError && caught.code === "schedule_not_found") {
      return null;
    }
    throw caught;
  }
}

async function loadOptionalPlayoffBracket(seasonId: string): Promise<PlayoffBracket | null> {
  try {
    return await loadPlayoffBracket(seasonId);
  } catch (caught) {
    if (caught instanceof ApiClientError && caught.code === "playoff_not_found") {
      return null;
    }
    throw caught;
  }
}

function buildMatchWeeks(schedule: SeasonSchedule | null): MatchWeekView[] {
  if (!schedule) {
    return [];
  }

  const rounds = new Map<number, MatchWeekView>();
  for (const round of schedule.rounds) {
    rounds.set(round.roundNumber, {
      id: `round-${round.roundNumber}`,
      label: formatScheduleWeekLabel(round.label || `Week ${round.roundNumber}`),
      matches: [],
      roundNumber: round.roundNumber,
      roundStartDate: round.roundStartDate
    });
  }

  for (const match of schedule.matches) {
    const existing =
      rounds.get(match.roundNumber) ??
      ({
        id: `round-${match.roundNumber}`,
        label: formatScheduleWeekLabel(match.roundLabel || `Week ${match.roundNumber}`),
        matches: [],
        roundNumber: match.roundNumber,
        roundStartDate: match.roundStartDate
      } satisfies MatchWeekView);
    rounds.set(match.roundNumber, {
      ...existing,
      matches: [...existing.matches, match]
    });
  }

  return [...rounds.values()].sort((first, second) => first.roundNumber - second.roundNumber);
}

function matchupLabel(match: ScheduleMatch, matchNumber: number): string {
  if (match.isBye && match.byePlayer) {
    return `Bye: ${playerName(match.byePlayer)}`;
  }

  return `Match ${matchNumber}: ${slotPlayerName(match.playerOne)} vs ${slotPlayerName(
    match.playerTwo
  )}`;
}

function weekLabel(week: MatchWeekView): string {
  return `Week ${week.roundNumber}`;
}

function tableLabel(match: ScheduleMatch, matchNumber: number): string {
  if (match.isBye) {
    return "Bye";
  }
  return match.isMainTable ? "Main Table" : `Table ${matchNumber}`;
}

// The main table first, byes last: the order the week's matches and the viewer's table number follow.
function sortWeekMatches(matches: ScheduleMatch[]): ScheduleMatch[] {
  return [...matches].sort(
    (first, second) =>
      Number(first.isBye) - Number(second.isBye) || Number(second.isMainTable) - Number(first.isMainTable)
  );
}

// A match's status chip: the winner and score (winner's games first, #676), or where the result stands.
function MatchStatus({ match }: { match: ScheduleMatch }) {
  const [label, tone] = matchStatus(match);
  return <span className={`psl-season-status is-${tone}`}>{label}</span>;
}

function matchStatus(match: ScheduleMatch): [string, "bad" | "done" | "muted" | "wait"] {
  if (match.isBye) {
    return ["Bye", "muted"];
  }
  if (match.resultSummary?.status === "confirmed") {
    const winnerName =
      match.resultSummary.winnerUserId === match.playerOne?.id
        ? slotPlayerName(match.playerOne)
        : slotPlayerName(match.playerTwo);
    // A hyphen, as the Season mockup draws every score (AID-692).
    const score = winnerFirstScore(
      match.resultSummary.winnerUserId,
      match.playerTwo?.id,
      match.resultSummary.playerOneGameWins,
      match.resultSummary.playerTwoGameWins,
      "-"
    );
    return [`${winnerName} won ${score}`, "done"];
  }
  if (match.resultSummary?.status === "dispute") {
    return ["Dispute", "bad"];
  }
  // One player entered the result; the other hasn't confirmed or disputed it yet (#498).
  if (match.resultSummary?.status === "entered") {
    return ["Awaiting confirmation", "wait"];
  }
  if (match.status === "forfeit" || match.status === "cancelled") {
    return [formatLifecyclePhase(match.status), match.status === "forfeit" ? "done" : "muted"];
  }
  // An empty seat has no match to play yet; a seated one hasn't been played.
  return [match.playerOne && match.playerTwo ? "Not played" : "TBD", "muted"];
}

function displayMatchTime(match: ScheduleMatch): string {
  if (match.isBye) {
    return "—";
  }
  // A date agreed without a time reads as the date alone (D-155).
  return formatAgreedMatchTime(match, " · ") ?? "Time TBD";
}

function weekDates(week: MatchWeekView): string {
  return week.roundStartDate
    ? `${formatShortDate(week.roundStartDate)} – ${formatShortDate(addDays(week.roundStartDate, 6))}`
    : "Date TBD";
}

// How many of the week's matches have a final result: "2 of 4 played".
function playedSummary(week: MatchWeekView): string {
  const matches = week.matches.filter((match) => !match.isBye);
  const played = matches.filter(
    (match) => match.resultSummary?.status === "confirmed" || match.status === "forfeit"
  ).length;
  return `${played} of ${matches.length} played`;
}

function isUpcomingScheduledSeason(season: SeasonDetail): boolean {
  return season.lifecyclePhase === "scheduled";
}

function seasonStage(season: SeasonDetail): SeasonStage {
  if (isUpcomingScheduledSeason(season)) {
    return "upcoming";
  }
  if (season.status === "completed" || season.status === "archived") {
    return "finished";
  }
  return season.lifecyclePhase === "playoffs" ? "playoffs" : "regular";
}

function stageLabel(
  season: SeasonDetail,
  stage: SeasonStage,
  bracket: PlayoffBracket | null,
  currentWeek: MatchWeekView | null,
  weekCount: number
): string {
  if (stage === "upcoming") {
    return "Upcoming";
  }
  if (stage === "finished") {
    return season.status === "archived" ? "Archived" : "Completed";
  }
  if (stage === "playoffs") {
    const round = bracket && bracket.status !== "draft" ? currentPlayoffRound(bracket) : null;
    return round ? `Playoffs · ${round}` : "Playoffs";
  }
  if (season.lifecyclePhase === "regular_season") {
    return currentWeek ? `Regular season · Week ${currentWeek.roundNumber} of ${weekCount}` : "Regular season";
  }
  return formatLifecyclePhase(season.lifecyclePhase);
}

// The earliest round with a match still to decide, "Quarterfinals"; a round's placement matches share its name.
function currentPlayoffRound(bracket: PlayoffBracket): string | null {
  const open = bracket.matches.filter((match) => match.winnerUserId === null);
  if (open.length === 0) {
    return null;
  }
  const roundNumber = Math.min(...open.map((match) => match.roundNumber));
  const round = bracket.matches.filter((match) => match.roundNumber === roundNumber);
  return playoffRoundName((round.find((match) => match.bracketStage !== "placement") ?? round[0]).label);
}

// The header band's one line of facts, for the season's stage; a regular season's is shorter on a phone.
function seasonFacts(
  season: SeasonDetail,
  stage: SeasonStage,
  today: string
): { facts: string; shortFacts: string | null } {
  const players = countLabel(season.activeParticipantCount, "player");
  if (stage === "upcoming") {
    const starts = season.seasonStartDate ? `Starts ${formatNearbyDate(season.seasonStartDate, today)} · ` : "";
    return { facts: `${starts}Accepted ${season.activeParticipantCount} of ${season.participantLimit}`, shortFacts: null };
  }
  if (stage === "playoffs") {
    const dates = shortRange(season.playoffStartDate, season.playoffEndDate);
    return { facts: dates ? `Playoffs ${dates} · ${players}` : players, shortFacts: null };
  }
  if (stage === "finished") {
    const dates = shortRange(season.seasonStartDate, season.playoffEndDate ?? season.seasonEndDate);
    return { facts: dates ? `${dates} · ${players}` : players, shortFacts: null };
  }
  const sets = [season.selectedSet, ...season.additionalSelectedSets].flatMap((set) => (set ? [set.name] : []));
  const dates = shortRange(season.seasonStartDate, season.seasonEndDate);
  const playoffs = dates && season.playoffStartDate ? `, playoffs from ${formatShortDate(season.playoffStartDate)}` : "";
  return {
    // British English lists sets without a comma before "and", as the mockup writes them.
    facts: [new Intl.ListFormat("en-GB").format(sets), players, dates ? `${dates}${playoffs}` : ""]
      .filter(Boolean)
      .join(" · "),
    shortFacts: [players, dates].filter(Boolean).join(" · ")
  };
}

function shortRange(start: string | null, end: string | null): string | null {
  if (!start) {
    return null;
  }
  return end ? `${formatShortDate(start)} – ${formatShortDate(end)}` : `From ${formatShortDate(start)}`;
}

// The season's symbol: its set's code, else its name's initials.
function seasonEmblem(season: SeasonDetail): string {
  if (season.selectedSet) {
    return season.selectedSet.code.toUpperCase();
  }
  return season.name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join("")
    .slice(0, 3)
    .toUpperCase();
}

const ORDINAL_SUFFIXES: Partial<Record<Intl.LDMLPluralRule, string>> = { few: "rd", one: "st", two: "nd" };

// 1st, 2nd, 3rd, 4th.
function ordinal(value: number): string {
  return `${value}${ORDINAL_SUFFIXES[new Intl.PluralRules("en", { type: "ordinal" }).select(value)] ?? "th"}`;
}

function playoffPagePath(bracket: PlayoffBracket): string {
  return `/seasons/${encodeURIComponent(bracket.seasonId)}/playoffs/${encodeURIComponent(bracket.id)}`;
}
