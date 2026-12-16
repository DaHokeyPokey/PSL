import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  loadPlayoffBracket,
  loadSeason,
  loadSeasonSchedule,
  loadSeasonStandings,
  loadWeeklySeasonStandings,
  type PlayoffBracket,
  type ScheduleMatch,
  type SchedulePlayer,
  type SeasonDetail,
  type SeasonSchedule,
  type StandingRow
} from "../../api/seasons";
import { loadCardPoolBreakdown } from "../../api/vault";
import { NavbarTitleContext } from "../../app/AppShell";
import { useAuthSession } from "../../app/AuthSessionContext";
import { todayDateString } from "../../app/sandboxClock";
import { openViewerWindow, useAnnouncements, ViewerWindowFrame, WindowBlockedNote } from "../../app/viewerWindows";
import {
  addDays,
  formatAgreedMatchTime,
  formatDateRange,
  formatLocalDate,
  formatShortDate
} from "../../app/formatTime";
import { winnerFirstScore } from "../../app/matchScore";
import { playerName, slotPlayerName } from "../../app/playerName";
import { playoffFormatSummary, playoffPlayerCount } from "../playoffs/playoffFormat";
import { ScheduleWeekTable, buildScheduleWeeks } from "../schedule/ScheduleWeekTable";
import { CatchUpBanner } from "./CatchUpBanner";
import { safeSeasonError } from "./seasonErrors";
import { SeasonPlayerPoolModal } from "./SeasonPlayerPoolModal";
import { formatLifecyclePhase } from "./seasonSettings";
import { hasSavedRules, SeasonRulesMarkdown } from "./SeasonRulesMarkdown";

const UPCOMING_SCHEDULE_REFRESH_MS = 15000;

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

interface PoolBreakdownRow {
  common: number;
  mythic: number;
  name: string;
  packsEarned: number;
  rare: number;
  seasonPackCount: number;
  total: number;
  uncommon: number;
  userId: string;
}

export function SeasonPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { seasonId } = useParams();
  const routeSeasonName = routeSeasonNameFromState(location.state);
  const setNavbarTitle = useContext(NavbarTitleContext);
  const session = useAuthSession();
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
  const [leagueTableWeekId, setLeagueTableWeekId] = useState("");
  const [matchWeekId, setMatchWeekId] = useState("");
  const [poolWeekId, setPoolWeekId] = useState("");
  const [upcomingSchedulePageIndex, setUpcomingSchedulePageIndex] = useState(0);
  // Rows remember the season and round they were loaded for, so no week shows another's numbers.
  const [poolBreakdown, setPoolBreakdown] = useState<{
    round: number;
    rows: PoolBreakdownRow[];
    seasonId: string;
  } | null>(null);
  const [poolError, setPoolError] = useState<string | null>(null);
  const [isPoolLoading, setIsPoolLoading] = useState(false);
  // Bumped when the page regains focus, so the pools reload.
  const [poolRefreshKey, setPoolRefreshKey] = useState(0);
  // The league date the current week is worked out for, read again with each season load and on focus.
  const [today, setToday] = useState(todayDateString);
  // The season whose first pool load settled; a stale load can only name the season left behind.
  const [firstPoolSeasonId, setFirstPoolSeasonId] = useState<string | null>(null);
  const [leagueTableStandings, setLeagueTableStandings] = useState<StandingRow[]>([]);
  const [leagueTableError, setLeagueTableError] = useState<string | null>(null);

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
    setLeagueTableWeekId("");
    setMatchWeekId("");
    setPoolWeekId("");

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
          setLeagueTableStandings(standings);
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
  const upcomingScheduleWeeks = useMemo(
    () => (isUpcomingPage ? buildScheduleWeeks(data?.schedule ?? null) : []),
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
  // Each table stays on the week the player picked, else follows the current week (#247).
  const weekById = (weekId: string) => matchWeeks.find((week) => week.id === weekId) ?? currentWeek;
  const leagueTableWeek = weekById(leagueTableWeekId);
  const matchWeek = weekById(matchWeekId);
  const poolWeek = weekById(poolWeekId);
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  // Another player's name opens their card pool (#298) as of the table's week (#655); the signed-in
  // player's own name stays plain text.
  const playerNameFor =
    (tableWeek: MatchWeekView | null): RenderPlayerName =>
    (userId, name) => {
      if (userId === currentUserId) {
        return name;
      }
      const week = tableWeek?.roundNumber ?? null;
      return (
        <button
          aria-label={`View ${name}'s card pool`}
          className="psl-season-player-name-button"
          onClick={(event) => {
            // Safari does not focus a clicked button; the pop-up returns focus to the focused element.
            event.currentTarget.focus();
            const outcome = openViewerWindow(
              "pool",
              `/window/seasons/${encodeURIComponent(seasonId ?? "")}/pools/${encodeURIComponent(userId)}${
                week === null ? "" : `?week=${week}`
              }`
            );
            if (outcome !== "window") {
              setPoolPlayer({ id: userId, name, week, windowBlocked: outcome === "blocked" });
            }
          }}
          type="button"
        >
          {name}
        </button>
      );
    };
  // Every League Table player in every Card Pool week, in League Table order (#499).
  const poolPlayers = useMemo(
    () => (isUpcomingPage || matchWeeks.length === 0 ? [] : (data?.standings ?? []).map((row) => row.member)),
    [data?.standings, isUpcomingPage, matchWeeks.length]
  );
  const poolRoundNumber = poolWeek?.roundNumber ?? null;
  const poolRows =
    poolBreakdown?.seasonId === data?.season.id && poolBreakdown?.round === poolRoundNumber
      ? poolBreakdown.rows
      : null;

  useEffect(() => {
    if (
      !data ||
      isUpcomingPage ||
      !leagueTableWeek ||
      !currentWeek ||
      leagueTableWeek.roundNumber >= currentWeek.roundNumber
    ) {
      // The current week and later ones show current standings; earlier ones the standings through them.
      setLeagueTableStandings(data?.standings ?? []);
      setLeagueTableError(null);
      return;
    }

    let isMounted = true;
    setLeagueTableError(null);

    // Key on the loaded season, not the route: after a season switch the old week is still chosen for one render.
    void loadWeeklySeasonStandings(data.season.id, leagueTableWeek.roundNumber)
      .then((standings) => {
        if (isMounted) {
          setLeagueTableStandings(standings);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setLeagueTableError(safeSeasonError(caught, "We could not load standings for this week."));
        }
      });

    return () => {
      isMounted = false;
    };
  }, [currentWeek, data, isUpcomingPage, leagueTableWeek]);

  useEffect(() => {
    const title = data?.season.name ?? routeSeasonName;
    if (title) {
      setNavbarTitle(title);
    }

    return () => setNavbarTitle(null);
  }, [data?.season.name, routeSeasonName, setNavbarTitle]);

  useEffect(() => {
    if (upcomingScheduleWeeks.length === 0) {
      setUpcomingSchedulePageIndex(0);
      return;
    }
    if (upcomingSchedulePageIndex >= upcomingScheduleWeeks.length) {
      setUpcomingSchedulePageIndex(upcomingScheduleWeeks.length - 1);
    }
  }, [upcomingSchedulePageIndex, upcomingScheduleWeeks.length]);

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

  // A Weekly Add saved in its own window (#475) shows at once, here beside it.
  useAnnouncements((message) => {
    if (message.type === "season-pool-changed" && message.seasonId === poolSeasonId && !isUpcomingPage) {
      setPoolRefreshKey((key) => key + 1);
    }
  });

  useEffect(() => {
    if (!poolSeasonId || poolRoundNumber === null || poolPlayers.length === 0) {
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
          const countsByUserId = new Map(breakdown.map((counts) => [counts.userId, counts]));
          // The breakdown leaves out a pool the viewer may not read, so its player is left out too.
          setPoolBreakdown({
            round: poolRoundNumber,
            rows: poolPlayers.flatMap((player) => {
              const counts = countsByUserId.get(player.id);
              return counts ? [{ ...counts, name: playerName(player) }] : [];
            }),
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
  }, [currentUserId, poolPlayers, poolRefreshKey, poolRoundNumber, poolSeasonId]);

  if (!data && !error) {
    return null;
  }

  // Stay blank until week one's pools settle, so the panels paint together.
  if (data && !isUpcomingPage && poolPlayers.length > 0 && firstPoolSeasonId !== data.season.id) {
    return null;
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

  // The season workspace opens with the button's module already open.
  const openSeasonWorkspace = (open: "pool" | "decks") => {
    if (seasonId) {
      navigate(`/seasons/${seasonId}/season-vault-deck-builder?open=${open}`, {
        state: { seasonName: data.season.name }
      });
    }
  };

  if (isUpcomingPage) {
    return (
      <section className="section psl-page-section">
        <div className="psl-season-playoff-page psl-season-upcoming-page">
          <aside className="box psl-playoff-leader-sidebar">
            <div
              aria-label={`${data.season.name} season symbol`}
              className="psl-playoff-leader-avatar"
              role="img"
            >
              <img alt="" src={buildProfileAvatar(data.season.name)} />
            </div>
            <div className="psl-playoff-leader-copy">
              <h2 className="title is-4">{data.season.name}</h2>
              <p className="psl-playoff-leader-title">Upcoming season</p>
              <p className="psl-playoff-leader-record">
                Accepted: {data.season.activeParticipantCount} of {data.season.participantLimit}
              </p>
            </div>
            <div className="psl-playoff-actions">
              <button
                className="button psl-profile-sidebar-item psl-playoff-action-button"
                onClick={() => openSeasonWorkspace("pool")}
                type="button"
              >
                Season Pool
              </button>
              <button
                className="button psl-profile-sidebar-item psl-playoff-action-button"
                onClick={() => openSeasonWorkspace("decks")}
                type="button"
              >
                Season Decks
              </button>
              <button
                className="button psl-profile-sidebar-item psl-playoff-action-button"
                onClick={openRules}
                type="button"
              >
                Season rules
              </button>
            </div>
          </aside>

          <div className="psl-playoff-main-column psl-season-upcoming-main">
            <section
              aria-label="Upcoming season information"
              className="box psl-tool-panel psl-season-upcoming-info-panel"
            >
              <div className="psl-section-header">
                <div>
                  <p className="psl-section-kicker">Upcoming season</p>
                  <h2 className="title is-4">{data.season.name}</h2>
                </div>
              </div>
              <SeasonInfoGrid season={data.season} />
            </section>

            <section
              aria-label="Upcoming season schedule"
              className="box psl-tool-panel psl-upcoming-schedule-section psl-season-member-schedule"
            >
              <div className="psl-upcoming-section-heading">
                <h2 className="title is-5">Schedule</h2>
              </div>
              {data.schedule ? (
                <ScheduleWeekTable
                  ariaLabel="Upcoming season schedule"
                  disabled={false}
                  onPageChange={setUpcomingSchedulePageIndex}
                  pageIndex={upcomingSchedulePageIndex}
                  weeks={upcomingScheduleWeeks}
                />
              ) : (
                <p>No schedule available.</p>
              )}
            </section>
          </div>
        </div>

        {isRulesOpen ? (
          <SeasonRulesModal onClose={closeRules} season={data.season} windowBlocked={isRulesWindowBlocked} />
        ) : null}
      </section>
    );
  }

  const leader = data.standings[0] ?? null;
  const leaderName = leader ? playerName(leader.member) : "No standings yet";
  const leaderRecord = leader ? leader.matchRecord : "0-0";

  return (
    <section className="section psl-page-section">
      {data.season.inCatchUp ? <CatchUpBanner /> : null}
      <div className="psl-season-playoff-page psl-season-active-page">
        <aside className="box psl-playoff-leader-sidebar">
          <div
            aria-label={`${leaderName} profile picture`}
            className="psl-playoff-leader-avatar"
            role="img"
          >
            <img alt="" src={leader?.member.avatarUrl ?? buildProfileAvatar(leaderName)} />
          </div>
          <div className="psl-playoff-leader-copy">
            <h2 className="title is-4">{leaderName}</h2>
            <p className="psl-playoff-leader-record">W-L: {leaderRecord}</p>
          </div>
          <div className="psl-playoff-actions">
            <button
              className="button psl-profile-sidebar-item psl-playoff-action-button"
              onClick={() => openSeasonWorkspace("pool")}
              type="button"
            >
              Season Pool
            </button>
            <button
              className="button psl-profile-sidebar-item psl-playoff-action-button"
              onClick={() => openSeasonWorkspace("decks")}
              type="button"
            >
              Season Decks
            </button>
            <button
              className="button psl-profile-sidebar-item psl-playoff-action-button"
              onClick={openRules}
              type="button"
            >
              Season rules
            </button>

          </div>
        </aside>

        <section className="box psl-tool-panel psl-playoff-standings-panel" id="season-league-table">
          <div className="psl-section-header psl-season-match-header">
            <h2 className="psl-playoff-week-heading">League Table</h2>
            {leagueTableWeek ? (
              <SeasonWeekPicker
                label="League Table week"
                onChange={setLeagueTableWeekId}
                week={leagueTableWeek}
                weeks={matchWeeks}
              />
            ) : null}
          </div>
          {leagueTableError ? <div className="notification is-warning is-light">{leagueTableError}</div> : null}
          <div className="psl-playoff-standings-table-wrap">
            <StandingsTable
              ariaLabel="Current standings"
              entries={leagueTableStandings}
              renderPlayerName={playerNameFor(leagueTableWeek)}
            />
          </div>
        </section>

        <section
          aria-labelledby="season-matchups-heading"
          className="box psl-tool-panel psl-playoff-matchups-panel psl-season-full-width-panel psl-season-match-table-panel"
          id="season-matchups"
        >
          <div className="psl-section-header psl-season-match-header">
            <h2 className="psl-playoff-week-heading" id="season-matchups-heading">
              Weekly Matches
            </h2>
            {matchWeek ? (
              <SeasonWeekPicker
                label="Weekly Matches week"
                onChange={setMatchWeekId}
                week={matchWeek}
                weeks={matchWeeks}
              />
            ) : null}
          </div>
          <WeeklyMatchBoard
            currentUserId={currentUserId}
            renderPlayerName={playerNameFor(matchWeek)}
            seasonId={data.season.id}
            selectedMatchWeek={matchWeek}
            standings={data.standings}
          />
        </section>

        <section
          aria-labelledby="season-pool-breakdown-heading"
          className="box psl-tool-panel psl-playoff-pool-breakdown-panel psl-season-full-width-panel psl-season-card-pool-panel"
          id="season-pool-breakdown"
        >
          <div className="psl-section-header psl-season-match-header">
            <h2 className="psl-playoff-week-heading" id="season-pool-breakdown-heading">
              Card Pool
            </h2>
            {poolWeek ? (
              <SeasonWeekPicker
                label="Card Pool week"
                onChange={setPoolWeekId}
                week={poolWeek}
                weeks={matchWeeks}
              />
            ) : null}
          </div>

          {poolError ? <div className="notification is-warning is-light">{poolError}</div> : null}
          {!isPoolLoading && !poolError && poolPlayers.length === 0 ? (
            <div className="notification is-light">Select a match week to compare season pools.</div>
          ) : null}
          {poolRows ? (
            <PoolBreakdownTable renderPlayerName={playerNameFor(poolWeek)} rows={poolRows} />
          ) : isPoolLoading ? (
            <p aria-live="polite" className="notification is-light" role="status">
              Loading the card pools for this week…
            </p>
          ) : poolError ? null : (
            <PoolBreakdownTable renderPlayerName={playerNameFor(poolWeek)} rows={[]} />
          )}
        </section>
      </div>

      {isRulesOpen ? (
        <SeasonRulesModal onClose={closeRules} season={data.season} windowBlocked={isRulesWindowBlocked} />
      ) : null}
      {poolPlayer ? (
        <SeasonPlayerPoolModal
          onClose={() => setPoolPlayer(null)}
          ownerUserId={poolPlayer.id}
          playerName={poolPlayer.name}
          seasonId={data.season.id}
          week={poolPlayer.week}
          windowBlocked={poolPlayer.windowBlocked}
        />
      ) : null}
    </section>
  );
}

function SeasonInfoGrid({ season }: { season: SeasonDetail }) {
  const rows = [
    { label: "Status", value: formatLifecyclePhase(season.status) },
    { label: "Selected set", value: season.selectedSet?.name ?? "Not selected" },
    {
      label: additionalSetsLabel(season),
      value: season.additionalSelectedSets.map((set) => set.name).join(", ") || "No additional set"
    },
    { label: "Regular season", value: formatDateRange(season.seasonStartDate, season.seasonEndDate) },
    { label: "Playoff window", value: formatDateRange(season.playoffStartDate, season.playoffEndDate) },
    { label: "Week start", value: formatLifecyclePhase(season.weekStartDay) },
    {
      label: "Participants",
      value: `${season.activeParticipantCount} of ${season.participantLimit}`
    },
    { label: "Playoffs", value: playoffFormatSummary(playoffPlayerCount(season)) },
    { label: "Deck minimum", value: `${season.deckMinimumSize} cards` },
    { label: "Initial packs", value: String(season.initialPackCount) },
    { label: "Season packs", value: String(season.seasonPackCount) },
    { label: "Additional season packs", value: String(season.secondarySeasonPackCount) },
    {
      label: "Max copies",
      value: season.maxCopiesPerCard === null ? "No maximum" : String(season.maxCopiesPerCard)
    }
  ];

  return <SeasonInfoList rows={rows} />;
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

function SeasonWeekPicker({
  label,
  onChange,
  week,
  weeks
}: {
  label: string;
  onChange: (weekId: string) => void;
  week: MatchWeekView;
  weeks: MatchWeekView[];
}) {
  return (
    <div className="psl-season-week-title-row">
      <div className="select psl-season-week-select">
        <select aria-label={label} onChange={(event) => onChange(event.target.value)} value={week.id}>
          {weeks.map((option) => (
            <option key={option.id} value={option.id}>{weekLabel(option)}</option>
          ))}
        </select>
      </div>
      <span className="psl-season-week-date">
        {week.roundStartDate ? formatDisplayWeekRange(week.roundStartDate) : "Date TBD"}
      </span>
    </div>
  );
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
  standings: StandingRow[];
}) {
  if (!selectedMatchWeek) {
    return <div className="notification is-light">No published schedule yet.</div>;
  }

  // The main table first, byes last.
  const weekMatches = [...selectedMatchWeek.matches].sort(
    (first, second) =>
      Number(first.isBye) - Number(second.isBye) || Number(second.isMainTable) - Number(first.isMainTable)
  );

  return (
    <div className="psl-season-week-board">
      {weekMatches.length > 0 ? (
        <div className="psl-season-week-pairings" aria-label={`${selectedMatchWeek.label} pairings`}>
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
        <div className="notification is-light">No matches are scheduled for this week.</div>
      )}
    </div>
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
  standings: StandingRow[];
}) {
  const label = matchupLabel(match, matchNumber);
  const isOwnMatch = Boolean(
    currentUserId && (match.playerOne?.id === currentUserId || match.playerTwo?.id === currentUserId)
  );
  // Any member may open a final result: its decks show once confirmed (#494).
  const hasFinalResult = ["confirmed", "forfeit", "cancelled"].includes(match.resultSummary?.status ?? "");
  const canOpenMatchDetails = !match.isBye && (isOwnMatch || hasFinalResult);
  const matchTimeLabel = displayMatchTime(match);

  return (
    <article aria-label={label} className="psl-season-week-match-row">
      <div className="psl-season-week-table-cell">
        <span>{tableLabel(match, matchNumber)}</span>
        <div className="psl-season-week-match-meta">
          <div>
            <span>Time</span>
            <strong>
              <span>{matchTimeLabel}</span>
            </strong>
          </div>
          <div>
            <span>Result</span>
            <strong>{renderMatchResult(match)}</strong>
          </div>
        </div>
      </div>
      <div className="psl-season-week-versus-cell">
        {match.isBye && match.byePlayer ? (
          <>
            <WeeklyMatchPlayer player={match.byePlayer} renderPlayerName={renderPlayerName} standings={standings} />
            <div className="psl-season-week-versus">Bye</div>
            <div className="psl-season-week-empty-seat">No opponent seated</div>
          </>
        ) : (
          <>
            <WeeklyMatchPlayer player={match.playerOne} renderPlayerName={renderPlayerName} standings={standings} />
            <div className="psl-season-week-versus">vs</div>
            <WeeklyMatchPlayer player={match.playerTwo} renderPlayerName={renderPlayerName} standings={standings} />
          </>
        )}
      </div>
      <div className="psl-season-week-match-action-slot">
        {canOpenMatchDetails ? (
          <Link
            aria-label={`Match details for ${slotPlayerName(match.playerOne)} vs ${slotPlayerName(
              match.playerTwo
            )}`}
            className="button is-light is-small psl-season-week-match-link"
            to={`/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(match.id)}`}
          >
            Match details
          </Link>
        ) : (
          <span aria-hidden="true" className="psl-season-week-match-link-placeholder" />
        )}
      </div>
    </article>
  );
}

function WeeklyMatchPlayer({
  player,
  renderPlayerName,
  standings
}: {
  player: SchedulePlayer | null;
  renderPlayerName: RenderPlayerName;
  standings: StandingRow[];
}) {
  if (!player) {
    return (
      <div className="psl-season-week-player">
        <div className="psl-playoff-matchup-avatar" role="img" aria-label="TBD profile picture">
          <img alt="" src={buildProfileAvatar("TBD")} />
        </div>
        <div>
          <strong>TBD</strong>
          <span>Awaiting seat</span>
        </div>
      </div>
    );
  }

  const standing = standings.find((row) => row.member.id === player.id) ?? null;
  const username = playerName(player);
  const recordLabel = standing?.matchRecord ?? "0-0";

  return (
    <div className="psl-season-week-player">
      <div
        aria-label={`${username} profile picture`}
        className="psl-playoff-matchup-avatar"
        role="img"
      >
        {standing ? <span className="psl-playoff-matchup-standing-badge">#{standing.rank}</span> : null}
        <img alt="" src={player.avatarUrl ?? buildProfileAvatar(username)} />
      </div>
      <div>
        <strong>
          {renderPlayerName(player.id, username)} <span className="psl-season-week-record">{recordLabel}</span>
        </strong>
      </div>
    </div>
  );
}

function StandingsTable({
  ariaLabel,
  entries,
  renderPlayerName
}: {
  ariaLabel: string;
  entries: StandingRow[];
  renderPlayerName: RenderPlayerName;
}) {
  return (
    <div className="table-container">
      <table
        aria-label={ariaLabel}
        className="table is-fullwidth is-striped psl-standings-table psl-playoff-standings-table psl-playoff-pool-breakdown-table psl-table-centered"
      >
        <thead>
          <tr>
            <th scope="col">Rank</th>
            <th scope="col">Member</th>
            <th scope="col">Match record</th>
            <th scope="col">Games won</th>
            <th scope="col">Total points</th>
            <th scope="col">Power ranking</th>
          </tr>
        </thead>
        <tbody>
          {entries.length > 0 ? (
            entries.map((entry) => (
              <tr key={entry.member.id}>
                <td>{entry.rank}</td>
                <td>{renderPlayerName(entry.member.id, playerName(entry.member))}</td>
                <td>{entry.matchRecord}</td>
                <td>{entry.gameWins}</td>
                <td>{entry.totalPoints}</td>
                <td>{entry.powerRanking}</td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={6}>No standings yet.</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function PoolBreakdownTable({
  renderPlayerName,
  rows
}: {
  renderPlayerName: RenderPlayerName;
  rows: PoolBreakdownRow[];
}) {
  return (
    <div className="table-container">
      <table
        aria-label="Pool rarity breakdown"
        className="table is-fullwidth is-striped psl-standings-table psl-playoff-pool-breakdown-table psl-table-centered"
      >
        <thead>
          <tr>
            <th scope="col">Player</th>
            <th scope="col">Packs</th>
            <th scope="col">Common</th>
            <th scope="col">Uncommon</th>
            <th scope="col">Rare</th>
            <th scope="col">Mythic</th>
            <th scope="col">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.length > 0 ? (
            rows.map((row) => (
              <tr key={row.userId}>
                <th scope="row">{renderPlayerName(row.userId, row.name)}</th>
                <td>
                  {row.packsEarned} / {row.seasonPackCount}
                </td>
                <td>{row.common}</td>
                <td>{row.uncommon}</td>
                <td>{row.rare}</td>
                <td>{row.mythic}</td>
                <td>{row.total}</td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={7}>No pool data loaded for this match week.</td>
            </tr>
          )}
        </tbody>
      </table>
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
          setError(safeSeasonError(caught, "We could not load this season."));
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
      label: round.label || `Week ${round.roundNumber}`,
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
        label: match.roundLabel || `Week ${match.roundNumber}`,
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

function renderMatchResult(match: ScheduleMatch) {
  if (match.isBye) {
    return "Bye";
  }
  if (match.resultSummary?.status === "confirmed") {
    const winnerName =
      match.resultSummary.winnerUserId === match.playerOne?.id
        ? slotPlayerName(match.playerOne)
        : slotPlayerName(match.playerTwo);
    const score = winnerFirstScore(
      match.resultSummary.winnerUserId,
      match.playerTwo?.id,
      match.resultSummary.playerOneGameWins,
      match.resultSummary.playerTwoGameWins
    );
    return (
      <>
        <span>{winnerName}</span>
        <span className="psl-season-week-score-pill">{score}</span>
      </>
    );
  }
  if (match.resultSummary?.status === "dispute") {
    return "Dispute";
  }
  // One player entered the result; the other hasn't confirmed or disputed it yet (#498).
  if (match.resultSummary?.status === "entered") {
    return "Awaiting confirmation";
  }
  if (match.status === "forfeit" || match.status === "cancelled") {
    return formatLifecyclePhase(match.status);
  }

  return "TBD";
}

function displayMatchTime(match: ScheduleMatch): string {
  if (match.isBye) {
    return "—";
  }
  // A date agreed without a time reads as the date alone (D-155).
  return formatAgreedMatchTime(match) ?? "TBD";
}

function formatDisplayWeekRange(value: string): string {
  return `${formatShortDate(value)} – ${formatShortDate(addDays(value, 6))}`;
}

function routeSeasonNameFromState(state: unknown): string | null {
  if (typeof state !== "object" || state === null || !("seasonName" in state)) {
    return null;
  }

  const seasonName = (state as { seasonName?: unknown }).seasonName;
  return typeof seasonName === "string" && seasonName.trim() ? seasonName : null;
}

function isUpcomingScheduledSeason(season: SeasonDetail): boolean {
  return season.lifecyclePhase === "scheduled";
}

function buildProfileAvatar(label: string): string {
  const initials = initialsFor(label);
  return `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#f5d59a"/>
          <stop offset="1" stop-color="#8fb8c9"/>
        </linearGradient>
      </defs>
      <rect width="160" height="160" rx="80" fill="url(#bg)"/>
      <text
        x="80"
        y="96"
        text-anchor="middle"
        font-family="Cinzel, Trajan Pro, Georgia, serif"
        font-size="58"
        font-weight="700"
        fill="#1f1407"
      >
        ${initials}
      </text>
    </svg>`
  )}`;
}

function initialsFor(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return "?";
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}
