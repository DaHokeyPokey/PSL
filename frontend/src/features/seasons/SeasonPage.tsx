import { useContext, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  loadPlayoffBracket,
  loadSeason,
  loadSeasonParticipants,
  loadSeasonSchedule,
  loadSeasonStandings,
  loadWeeklySeasonStandings
} from "../../api/seasons";
import type {
  PlayoffBracket,
  PlayoffMatch,
  PlayoffSeed,
  ScheduleMatch,
  SchedulePlayer,
  SeasonDetail,
  SeasonParticipant,
  SeasonSchedule,
  SeasonUserSummary,
  StandingRow
} from "../../api/seasons";
import { loadCardPool, recordWeeklyIntake } from "../../api/vault";
import type { CardPoolEntry } from "../../api/vault";
import { NavbarTitleContext } from "../../app/AppShell";
import { useAuthSession } from "../../app/AuthSessionContext";
import { ScheduleWeekTable, buildScheduleWeeks } from "../schedule/ScheduleWeekTable";
import { safeSeasonError } from "./seasonErrors";

const UPCOMING_SCHEDULE_REFRESH_MS = 15000;

interface SeasonPageData {
  bracket: PlayoffBracket | null;
  participants: SeasonParticipant[];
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
  rare: number;
  total: number;
  uncommon: number;
  userId: string;
}

export function SeasonPage() {
  const navigate = useNavigate();
  const { seasonId } = useParams();
  const setNavbarTitle = useContext(NavbarTitleContext);
  const session = useAuthSession();
  const [data, setData] = useState<SeasonPageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRulesOpen, setIsRulesOpen] = useState(false);
  const [selectedLeagueTableWeekId, setSelectedLeagueTableWeekId] = useState("");
  const [selectedMatchWeekId, setSelectedMatchWeekId] = useState("");
  const [selectedCardPoolWeekId, setSelectedCardPoolWeekId] = useState("");
  const [upcomingSchedulePageIndex, setUpcomingSchedulePageIndex] = useState(0);
  const [poolRows, setPoolRows] = useState<PoolBreakdownRow[]>([]);
  const [currentUserPoolEntries, setCurrentUserPoolEntries] = useState<CardPoolEntry[]>([]);
  const [poolError, setPoolError] = useState<string | null>(null);
  const [isPoolLoading, setIsPoolLoading] = useState(false);
  const [isWeeklyAddOpen, setIsWeeklyAddOpen] = useState(false);
  const [weeklyAddCardKey, setWeeklyAddCardKey] = useState("");
  const [weeklyAddQuantity, setWeeklyAddQuantity] = useState("1");
  const [weeklyAddStatus, setWeeklyAddStatus] = useState<string | null>(null);
  const [weeklyAddError, setWeeklyAddError] = useState<string | null>(null);
  const [isWeeklyAddSubmitting, setIsWeeklyAddSubmitting] = useState(false);
  const [leagueTableStandings, setLeagueTableStandings] = useState<StandingRow[]>([]);
  const [leagueTableError, setLeagueTableError] = useState<string | null>(null);
  const [isLeagueTableLoading, setIsLeagueTableLoading] = useState(false);

  useEffect(() => {
    if (!seasonId) {
      setData(null);
      setError("We could not determine which season to load.");
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);
    setData(null);

    void loadSeason(seasonId)
      .then(async (season) => {
        if (isUpcomingScheduledSeason(season)) {
          const [participantsResponse, schedule] = await Promise.all([
            loadSeasonParticipants(seasonId, { limit: 50, offset: 0 }),
            loadOptionalDraftSchedule(seasonId)
          ]);
          return {
            bracket: null,
            participants: participantsResponse.items,
            schedule,
            season,
            standings: []
          } satisfies SeasonPageData;
        }

        const [standings, schedule, participantsResponse, bracket] = await Promise.all([
          loadSeasonStandings(seasonId),
          loadOptionalSchedule(seasonId),
          loadSeasonParticipants(seasonId, { limit: 50, offset: 0 }),
          loadOptionalPlayoffBracket(seasonId)
        ]);
        return {
          bracket,
          participants: participantsResponse.items,
          schedule,
          season,
          standings
        } satisfies SeasonPageData;
      })
      .then((loadedData) => {
        if (isMounted) {
          setData(loadedData);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load this season."));
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsLoading(false);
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
  const selectedLeagueTableWeek =
    matchWeeks.find((week) => week.id === selectedLeagueTableWeekId) ?? matchWeeks[0] ?? null;
  const selectedMatchWeek =
    matchWeeks.find((week) => week.id === selectedMatchWeekId) ?? matchWeeks[0] ?? null;
  const selectedCardPoolWeek =
    matchWeeks.find((week) => week.id === selectedCardPoolWeekId) ?? matchWeeks[0] ?? null;
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const selectedMatchPlayers = useMemo(
    () => (isUpcomingPage ? [] : playersForWeek(selectedCardPoolWeek)),
    [isUpcomingPage, selectedCardPoolWeek]
  );

  useEffect(() => {
    setLeagueTableStandings(data?.standings ?? []);
    setLeagueTableError(null);
    setIsLeagueTableLoading(false);
  }, [data?.standings]);

  useEffect(() => {
    if (
      !seasonId ||
      !data ||
      isUpcomingPage ||
      !selectedLeagueTableWeek ||
      selectedLeagueTableWeek.id === matchWeeks[0]?.id
    ) {
      return;
    }

    let isMounted = true;
    setIsLeagueTableLoading(true);
    setLeagueTableError(null);

    void loadWeeklySeasonStandings(seasonId, selectedLeagueTableWeek.roundNumber)
      .then((standings) => {
        if (isMounted) {
          setLeagueTableStandings(standings);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setLeagueTableError(safeSeasonError(caught, "We could not load standings for this week."));
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsLeagueTableLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [data, isUpcomingPage, matchWeeks, seasonId, selectedLeagueTableWeek]);

  useEffect(() => {
    if (data?.season.name) {
      setNavbarTitle(data.season.name);
    }

    return () => setNavbarTitle(null);
  }, [data?.season.name, setNavbarTitle]);

  useEffect(() => {
    if (matchWeeks.length === 0) {
      setSelectedLeagueTableWeekId("");
      setSelectedMatchWeekId("");
      setSelectedCardPoolWeekId("");
      return;
    }
    if (!matchWeeks.some((week) => week.id === selectedLeagueTableWeekId)) {
      setSelectedLeagueTableWeekId(matchWeeks[0].id);
    }
    if (!matchWeeks.some((week) => week.id === selectedMatchWeekId)) {
      setSelectedMatchWeekId(matchWeeks[0].id);
    }
    if (!matchWeeks.some((week) => week.id === selectedCardPoolWeekId)) {
      setSelectedCardPoolWeekId(matchWeeks[0].id);
    }
  }, [matchWeeks, selectedCardPoolWeekId, selectedLeagueTableWeekId, selectedMatchWeekId]);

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
    if (!seasonId || !data || !isUpcomingScheduledSeason(data.season)) {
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
        .catch((caught) => {
          if (isMounted) {
            setError(safeSeasonError(caught, "We could not refresh the upcoming schedule."));
          }
        });
    };

    const intervalId = window.setInterval(refreshSchedule, UPCOMING_SCHEDULE_REFRESH_MS);
    window.addEventListener("focus", refreshSchedule);

    return () => {
      isMounted = false;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshSchedule);
    };
  }, [data, seasonId]);

  useEffect(() => {
    if (!seasonId || selectedMatchPlayers.length === 0) {
      setPoolRows([]);
      setCurrentUserPoolEntries([]);
      setPoolError(null);
      setIsPoolLoading(false);
      return;
    }

    let isMounted = true;
    setIsPoolLoading(true);
    setPoolError(null);

    void Promise.all(
      selectedMatchPlayers.map(async (player) => {
        const entries = await loadCompleteCardPool(seasonId, player.id);
        return {
          entries,
          row: {
            ...poolBreakdownFromEntries(entries),
            name: displayUserSummary(player),
            userId: player.id
          }
        };
      })
    )
      .then((results) => {
        if (isMounted) {
          setPoolRows(results.map((result) => result.row));
          setCurrentUserPoolEntries(
            results.find((result) => result.row.userId === currentUserId)?.entries ?? []
          );
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setPoolRows([]);
          setPoolError(safeSeasonError(caught, "We could not load pool breakdown."));
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsPoolLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [currentUserId, seasonId, selectedMatchPlayers]);

  if (isLoading) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-info is-light" role="status">
          Loading season playoff data...
        </div>
      </section>
    );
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
              <h3 className="title is-4">{data.season.name}</h3>
              <p className="psl-playoff-leader-title">Upcoming season</p>
              <p className="psl-playoff-leader-record">
                Accepted: {data.season.activeParticipantCount} of {data.season.participantLimit}
              </p>
            </div>
            <div className="psl-playoff-actions">
              <button
                className="button psl-profile-sidebar-item psl-playoff-action-button"
                onClick={() => {
                  if (seasonId) {
                    navigate(`/seasons/${seasonId}/season-vault-deck-builder`);
                  }
                }}
                type="button"
              >
                Season Vault / Decks
              </button>
              <button
                className="button psl-profile-sidebar-item psl-playoff-action-button"
                onClick={() => setIsRulesOpen(true)}
                type="button"
              >
                Season rules
              </button>
              <button className="button psl-profile-sidebar-item psl-playoff-action-button" type="button">
                Ask the Commissioner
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
                  <h1 className="title is-4">{data.season.name}</h1>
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
          <SeasonRulesModal onClose={() => setIsRulesOpen(false)} season={data.season} />
        ) : null}
      </section>
    );
  }

  const leader = data.standings[0] ?? null;
  const leaderName = leader ? displayUserSummary(leader.member) : "No standings yet";
  const leaderRecord = leader ? leader.matchRecord : "0-0";
  const weeklyAddOptions = currentUserPoolEntries.map((entry) => ({
    entry,
    label: `${entry.card.name} (${formatCardFinish(entry.finish)})`,
    value: cardEntryKey(entry)
  }));
  const selectedWeeklyAddCardKey = weeklyAddCardKey || weeklyAddOptions[0]?.value || "";

  const handleWeeklyAddSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!seasonId || !selectedCardPoolWeek) {
      return;
    }
    const selectedEntry = weeklyAddOptions.find((option) => option.value === selectedWeeklyAddCardKey)?.entry;
    if (!selectedEntry) {
      setWeeklyAddError("Choose a card before submitting weekly intake.");
      return;
    }
    const quantityDelta = Number.parseInt(weeklyAddQuantity, 10);
    if (!Number.isFinite(quantityDelta) || quantityDelta <= 0) {
      setWeeklyAddError("Quantity to add must be at least 1.");
      return;
    }

    setIsWeeklyAddSubmitting(true);
    setWeeklyAddError(null);
    setWeeklyAddStatus(null);
    try {
      await recordWeeklyIntake({
        cardPrintingId: selectedEntry.card.id,
        finish: selectedEntry.finish,
        quantityDelta,
        seasonId,
        weekNumber: selectedCardPoolWeek.roundNumber
      });
      const refreshed = await Promise.all(
        selectedMatchPlayers.map(async (player) => {
          const entries = await loadCompleteCardPool(seasonId, player.id);
          return {
            entries,
            row: {
              ...poolBreakdownFromEntries(entries),
              name: displayUserSummary(player),
              userId: player.id
            }
          };
        })
      );
      setPoolRows(refreshed.map((result) => result.row));
      setCurrentUserPoolEntries(
        refreshed.find((result) => result.row.userId === currentUserId)?.entries ?? []
      );
      setWeeklyAddQuantity("1");
      setWeeklyAddStatus("Weekly add recorded.");
    } catch (caught) {
      setWeeklyAddError(safeSeasonError(caught, "We could not record weekly intake."));
    } finally {
      setIsWeeklyAddSubmitting(false);
    }
  };

  return (
    <section className="section psl-page-section">
      <div className="psl-season-playoff-page psl-season-active-page">
        <aside className="box psl-playoff-leader-sidebar">
          <div
            aria-label={`${leaderName} profile picture`}
            className="psl-playoff-leader-avatar"
            role="img"
          >
            <img alt="" src={buildProfileAvatar(leaderName)} />
          </div>
          <div className="psl-playoff-leader-copy">
            <h3 className="title is-4">{leaderName}</h3>
            <p className="psl-playoff-leader-record">W-L: {leaderRecord}</p>
          </div>
          <div className="psl-playoff-actions">
            <button
              className="button psl-profile-sidebar-item psl-playoff-action-button"
              onClick={() => {
                if (seasonId) {
                  navigate(`/seasons/${seasonId}/season-vault-deck-builder`);
                }
              }}
              type="button"
            >
              Season Vault / Decks
            </button>
            <button
              className="button psl-profile-sidebar-item psl-playoff-action-button"
              onClick={() => setIsRulesOpen(true)}
              type="button"
            >
              Season rules
            </button>
            <button className="button psl-profile-sidebar-item psl-playoff-action-button" type="button">
              Ask the Commissioner
            </button>
          </div>
        </aside>

        <section className="box psl-tool-panel psl-playoff-standings-panel">
          <div className="psl-section-header psl-season-match-header">
            <h1 className="psl-playoff-week-heading">League Table</h1>
            {selectedLeagueTableWeek ? (
              <div className="psl-season-week-title-row">
                <h3>{weekLabel(selectedLeagueTableWeek)}</h3>
                <span className="psl-season-week-date">
                  {selectedLeagueTableWeek.roundStartDate ? formatDisplayWeekRange(selectedLeagueTableWeek.roundStartDate) : "Date TBD"}
                </span>
              </div>
            ) : null}
            {matchWeeks.length > 0 && selectedLeagueTableWeek ? (
              // Backend follow-up: replace this frontend week selector with backend-backed weekly standings snapshots.
              <label
                className="psl-inline-select-label psl-playoff-week-select psl-season-week-select"
                htmlFor="league-table-week"
              >
                <span className="is-sr-only">League table week</span>
                <div className="select">
                  <select
                    aria-label="League table week"
                    id="league-table-week"
                    onChange={(event) => setSelectedLeagueTableWeekId(event.target.value)}
                    value={selectedLeagueTableWeek.id}
                  >
                    {matchWeeks.map((week) => (
                      <option key={week.id} value={week.id}>
                        {weekLabel(week)}
                      </option>
                    ))}
                  </select>
                </div>
              </label>
            ) : null}
          </div>
          {isLeagueTableLoading ? (
            <div className="notification is-info is-light" role="status">
              Loading standings...
            </div>
          ) : null}
          {leagueTableError ? <div className="notification is-warning is-light">{leagueTableError}</div> : null}
          <div className="psl-playoff-standings-table-wrap">
            <StandingsTable ariaLabel="Current standings" entries={leagueTableStandings} />
          </div>
        </section>

        <section
          aria-labelledby="season-matchups-heading"
          className="box psl-tool-panel psl-playoff-matchups-panel psl-season-full-width-panel psl-season-match-table-panel"
        >
          <div className="psl-section-header psl-season-match-header">
            <h2 className="psl-playoff-week-heading" id="season-matchups-heading">
              Weekly Matches
            </h2>
            {selectedMatchWeek ? (
              <div className="psl-season-week-title-row">
                <h3>{weekLabel(selectedMatchWeek)}</h3>
                <span className="psl-season-week-date">
                  {selectedMatchWeek.roundStartDate ? formatDisplayWeekRange(selectedMatchWeek.roundStartDate) : "Date TBD"}
                </span>
              </div>
            ) : null}
            {matchWeeks.length > 0 && selectedMatchWeek ? (
              <label
                className="psl-inline-select-label psl-playoff-week-select psl-season-week-select"
                htmlFor="playoff-match-week"
              >
                <span className="is-sr-only">Match week</span>
                <div className="select">
                  <select
                    id="playoff-match-week"
                    onChange={(event) => setSelectedMatchWeekId(event.target.value)}
                    value={selectedMatchWeek.id}
                  >
                    {matchWeeks.map((week) => (
                      <option key={week.id} value={week.id}>
                        {weekLabel(week)}
                      </option>
                    ))}
                  </select>
                </div>
              </label>
            ) : null}
          </div>
          <WeeklyMatchBoard
            currentUserId={currentUserId}
            seasonId={data.season.id}
            selectedMatchWeek={selectedMatchWeek}
            standings={data.standings}
          />
        </section>

        <section
          aria-labelledby="season-pool-breakdown-heading"
          className="box psl-tool-panel psl-playoff-pool-breakdown-panel psl-season-full-width-panel psl-season-card-pool-panel"
        >
          <div className="psl-section-header psl-season-match-header">
            <h2 className="psl-playoff-week-heading" id="season-pool-breakdown-heading">
              Card Pool
            </h2>
            {selectedCardPoolWeek ? (
              <div className="psl-season-week-title-row">
                <h3>{weekLabel(selectedCardPoolWeek)}</h3>
                <span className="psl-season-week-date">
                  {selectedCardPoolWeek.roundStartDate ? formatDisplayWeekRange(selectedCardPoolWeek.roundStartDate) : "Date TBD"}
                </span>
              </div>
            ) : null}
            {matchWeeks.length > 0 && selectedCardPoolWeek ? (
              // Backend follow-up: replace this selector with backend-backed weekly card-pool pack data.
              <label
                className="psl-inline-select-label psl-playoff-week-select psl-season-week-select"
                htmlFor="card-pool-week"
              >
                <span className="is-sr-only">Card pool week</span>
                <div className="select">
                  <select
                    aria-label="Card pool week"
                    id="card-pool-week"
                    onChange={(event) => setSelectedCardPoolWeekId(event.target.value)}
                    value={selectedCardPoolWeek.id}
                  >
                    {matchWeeks.map((week) => (
                      <option key={week.id} value={week.id}>
                        {weekLabel(week)}
                      </option>
                    ))}
                  </select>
                </div>
              </label>
            ) : null}
          </div>
          <div className="psl-season-card-pool-actions">
            <button
              className="button is-small psl-playoff-action-button"
              onClick={() => {
                setIsWeeklyAddOpen((isOpen) => !isOpen);
                setWeeklyAddError(null);
                setWeeklyAddStatus(null);
              }}
              type="button"
            >
              Weekly Add
            </button>
          </div>
          {isWeeklyAddOpen ? (
            <form className="psl-season-weekly-add-form" onSubmit={handleWeeklyAddSubmit}>
              <label className="label" htmlFor="weekly-add-card">
                Card to add
              </label>
              <div className="select">
                <select
                  disabled={weeklyAddOptions.length === 0 || isWeeklyAddSubmitting}
                  id="weekly-add-card"
                  onChange={(event) => setWeeklyAddCardKey(event.target.value)}
                  value={selectedWeeklyAddCardKey}
                >
                  {weeklyAddOptions.length > 0 ? (
                    weeklyAddOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))
                  ) : (
                    <option value="">No cards in your current pool</option>
                  )}
                </select>
              </div>
              <label className="label" htmlFor="weekly-add-quantity">
                Quantity to add
              </label>
              <input
                className="input"
                disabled={isWeeklyAddSubmitting}
                id="weekly-add-quantity"
                min="1"
                onChange={(event) => setWeeklyAddQuantity(event.target.value)}
                type="number"
                value={weeklyAddQuantity}
              />
              <button
                className="button is-primary"
                disabled={weeklyAddOptions.length === 0 || isWeeklyAddSubmitting}
                type="submit"
              >
                Submit weekly add
              </button>
              {weeklyAddStatus ? <p className="help is-success">{weeklyAddStatus}</p> : null}
              {weeklyAddError ? <p className="help is-danger">{weeklyAddError}</p> : null}
            </form>
          ) : null}
          {isPoolLoading ? (
            <div className="notification is-info is-light" role="status">
              Loading pool breakdown...
            </div>
          ) : null}
          {poolError ? <div className="notification is-warning is-light">{poolError}</div> : null}
          {!isPoolLoading && !poolError && selectedMatchPlayers.length === 0 ? (
            <div className="notification is-light">Select a match week to compare season pools.</div>
          ) : null}
          {!poolError ? <PoolBreakdownTable rows={poolRows} /> : null}
        </section>
      </div>

      {isRulesOpen ? (
        <SeasonRulesModal onClose={() => setIsRulesOpen(false)} season={data.season} />
      ) : null}
    </section>
  );
}

function SeasonInfoGrid({ season }: { season: SeasonDetail }) {
  const rows = [
    { label: "Status", value: formatLifecyclePhase(season.status) },
    { label: "Selected set", value: season.selectedSet?.name ?? "Not selected" },
    { label: "Additional set", value: season.secondarySelectedSet?.name ?? "No additional set" },
    { label: "Regular season", value: formatDateRange(season.seasonStartDate, season.seasonEndDate) },
    { label: "Playoff window", value: formatDateRange(season.playoffStartDate, season.playoffEndDate) },
    { label: "Week start", value: formatLifecyclePhase(season.weekStartDay) },
    {
      label: "Participants",
      value: `${season.activeParticipantCount} of ${season.participantLimit}`
    },
    { label: "Playoff slots", value: String(season.playoffSlots) },
    { label: "Deck minimum", value: `${season.deckMinimumSize} cards` },
    { label: "Initial packs", value: String(season.initialPackCount) },
    { label: "Season packs", value: String(season.seasonPackCount) },
    { label: "Additional season packs", value: String(season.secondarySeasonPackCount) },
    {
      label: "Max copies",
      value: season.maxCopiesPerCard === null ? "No maximum" : String(season.maxCopiesPerCard)
    }
  ];

  return (
    <dl className="psl-season-info-grid">
      {rows.map((row) => (
        <div className="psl-season-info-item" key={row.label}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function WeeklyMatchBoard({
  currentUserId,
  seasonId,
  selectedMatchWeek,
  standings
}: {
  currentUserId: string | null;
  seasonId: string;
  selectedMatchWeek: MatchWeekView | null;
  standings: StandingRow[];
}) {
  if (!selectedMatchWeek) {
    return <div className="notification is-light">No published schedule yet.</div>;
  }

  const playableMatches = selectedMatchWeek.matches.filter((match) => !match.isBye);
  const matchCount = playableMatches.length;

  return (
    <div className="psl-season-week-board">
      {matchCount > 0 ? (
        <div className="psl-season-week-pairings" aria-label={`${selectedMatchWeek.label} pairings`}>
          {playableMatches.map((match, index) => (
            <WeeklyMatchRow
              currentUserId={currentUserId}
              key={match.id}
              match={match}
              matchNumber={index + 1}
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
  seasonId,
  standings
}: {
  currentUserId: string | null;
  match: ScheduleMatch;
  matchNumber: number;
  seasonId: string;
  standings: StandingRow[];
}) {
  const label = matchupLabel(match, matchNumber);
  const canOpenMatchDetails = Boolean(
    currentUserId && !match.isBye && (match.playerOne?.id === currentUserId || match.playerTwo?.id === currentUserId)
  );
  const matchTimeLabel = displayMatchTime(match);

  return (
    <article aria-label={label} className="psl-season-week-match-row">
      <div className="psl-season-week-table-cell">
        <span>{tableLabel(matchNumber)}</span>
        <div className="psl-season-week-match-meta">
          <div>
            <span>Time</span>
            <strong>
              <span>{matchTimeLabel}</span>
              {matchTimeLabel !== "TBD" ? <span className="psl-season-week-timezone">(EST)</span> : null}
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
            <WeeklyMatchPlayer player={match.byePlayer} standings={standings} />
            <div className="psl-season-week-versus">Bye</div>
            <div className="psl-season-week-empty-seat">No opponent seated</div>
          </>
        ) : (
          <>
            <WeeklyMatchPlayer player={match.playerOne} standings={standings} />
            <div className="psl-season-week-versus">vs</div>
            <WeeklyMatchPlayer player={match.playerTwo} standings={standings} />
          </>
        )}
      </div>
      <div className="psl-season-week-match-action-slot">
        {canOpenMatchDetails ? (
          <Link
            aria-label={`Match details for ${displaySchedulePlayer(match.playerOne)} vs ${displaySchedulePlayer(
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
  standings
}: {
  player: SchedulePlayer | null;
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
  const username = displayUserSummary(player);
  const recordLabel = standing?.matchRecord ?? "0-0";

  return (
    <div className="psl-season-week-player">
      <div
        aria-label={`${username} profile picture`}
        className="psl-playoff-matchup-avatar"
        role="img"
      >
        {standing ? <span className="psl-playoff-matchup-standing-badge">#{standing.rank}</span> : null}
        <img alt="" src={buildProfileAvatar(username)} />
      </div>
      <div>
        <strong>
          {username} <span className="psl-season-week-record">{recordLabel}</span>
        </strong>
      </div>
    </div>
  );
}

function StandingsTable({
  ariaLabel,
  entries
}: {
  ariaLabel: string;
  entries: StandingRow[];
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
                <td>{displayUserSummary(entry.member)}</td>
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

function PoolBreakdownTable({ rows }: { rows: PoolBreakdownRow[] }) {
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
                <th scope="row">{row.name}</th>
                {/* Backend follow-up: replace TBD with weekly pack count when card-pool pack data is available. */}
                <td>TBD</td>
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

function PlayoffBracketSummary({
  bracket,
  participants,
  standings
}: {
  bracket: PlayoffBracket | null;
  participants: SeasonParticipant[];
  standings: StandingRow[];
}) {
  if (!bracket) {
    return (
      <div className="psl-playoff-bracket-placeholder">
        <p>No published playoff bracket yet.</p>
        <p>The bracket will appear here after the commissioner publishes it.</p>
      </div>
    );
  }

  const groupedMatches = groupPlayoffMatchesByRound(bracket.matches);

  return (
    <>
      <div className="psl-playoff-bracket-placeholder">
        <p>{formatLifecyclePhase(bracket.status)} bracket</p>
        <p>{bracket.size}-player playoff bracket.</p>
      </div>

      {bracket.seeds.length > 0 ? (
        <div className="psl-playoff-seed-list" aria-label="Playoff seeds">
          {sortedSeeds(bracket).map((seed) => (
            <span className="tag is-light" key={seed.id}>
              Seed {seed.seedNumber}: {participantName(seed.userId, participants, standings)}
            </span>
          ))}
        </div>
      ) : null}

      {groupedMatches.length > 0 ? (
        <div className="psl-playoff-round-list">
          {groupedMatches.map(([roundNumber, matches]) => (
            <article className="psl-playoff-round" key={roundNumber}>
              <h3 className="title is-6">Round {roundNumber}</h3>
              <div className="psl-playoff-match-list">
                {matches.map((match) => (
                  <PlayoffMatchCard
                    key={match.id}
                    match={match}
                    participants={participants}
                    standings={standings}
                  />
                ))}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="notification is-light">No playoff matches are published yet.</div>
      )}
    </>
  );
}

function PlayoffMatchCard({
  match,
  participants,
  standings
}: {
  match: PlayoffMatch;
  participants: SeasonParticipant[];
  standings: StandingRow[];
}) {
  const playerOne = match.playerOneUserId
    ? participantName(match.playerOneUserId, participants, standings)
    : placeholderForSeed(match.playerOneSeedNumber);
  const playerTwo = match.playerTwoUserId
    ? participantName(match.playerTwoUserId, participants, standings)
    : placeholderForSeed(match.playerTwoSeedNumber);
  const winnerName = match.winnerUserId
    ? participantName(match.winnerUserId, participants, standings)
    : null;

  return (
    <article className="psl-playoff-match">
      <h4>{match.label}</h4>
      <p className="psl-playoff-match-players">
        {playerOne} vs {playerTwo}
      </p>
      <p>
        {formatLifecyclePhase(match.bracketStage)}
        {winnerName ? ` - Winner: ${winnerName}` : " - Result pending"}
      </p>
    </article>
  );
}

function SeasonRulesModal({
  onClose,
  season
}: {
  onClose: () => void;
  season: SeasonDetail;
}) {
  const rules = [
    `Selected set: ${season.selectedSet?.name ?? "Not selected"}`,
    `Deck minimum: ${season.deckMinimumSize} cards`,
    `Max copies: ${season.maxCopiesPerCard ?? "No maximum"}`,
    `Playoff slots: ${season.playoffSlots}`,
    `Playoff window: ${formatDateValue(season.playoffStartDate)} to ${formatDateValue(
      season.playoffEndDate
    )}`
  ];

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
          <div className="content">
            <p>Configured season settings:</p>
            <ul>
              {rules.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          </div>
        </section>
      </div>
    </div>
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

async function loadCompleteCardPool(
  seasonId: string,
  ownerUserId: string
): Promise<CardPoolEntry[]> {
  const entries: CardPoolEntry[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const pool = await loadCardPool({ limit: 100, offset, ownerUserId, seasonId });
    entries.push(...pool.items);
    hasMore = pool.pagination.hasMore;
    offset += pool.pagination.limit || 100;
  }

  return entries;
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

function playersForWeek(week: MatchWeekView | null): SchedulePlayer[] {
  if (!week) {
    return [];
  }

  const players = new Map<string, SchedulePlayer>();
  for (const match of week.matches) {
    for (const player of [match.playerOne, match.playerTwo, match.byePlayer]) {
      if (player) {
        players.set(player.id, player);
      }
    }
  }
  return [...players.values()];
}

function matchupLabel(match: ScheduleMatch, matchNumber: number): string {
  if (match.isBye && match.byePlayer) {
    return `Match ${matchNumber}: ${displayUserSummary(match.byePlayer)} has a bye`;
  }

  return `Match ${matchNumber}: ${displaySchedulePlayer(match.playerOne)} vs ${displaySchedulePlayer(
    match.playerTwo
  )}`;
}

function cardEntryKey(entry: CardPoolEntry): string {
  return `${entry.card.id}|${entry.finish}`;
}

function formatCardFinish(finish: CardPoolEntry["finish"]): string {
  return finish === "nonfoil" ? "Nonfoil" : formatLifecyclePhase(finish);
}

function poolBreakdownFromEntries(entries: CardPoolEntry[]): Omit<PoolBreakdownRow, "name" | "userId"> {
  const breakdown = {
    common: 0,
    mythic: 0,
    rare: 0,
    total: 0,
    uncommon: 0
  };

  for (const entry of entries) {
    const quantity = Math.max(0, entry.quantity);
    const rarity = entry.card.rarity?.toLowerCase() ?? "";
    breakdown.total += quantity;
    if (rarity === "common") {
      breakdown.common += quantity;
    } else if (rarity === "uncommon") {
      breakdown.uncommon += quantity;
    } else if (rarity === "rare") {
      breakdown.rare += quantity;
    } else if (rarity === "mythic" || rarity === "mythic rare") {
      breakdown.mythic += quantity;
    }
  }

  return breakdown;
}

function groupPlayoffMatchesByRound(matches: PlayoffMatch[]): Array<[number, PlayoffMatch[]]> {
  const grouped = new Map<number, PlayoffMatch[]>();
  for (const match of matches) {
    grouped.set(match.roundNumber, [...(grouped.get(match.roundNumber) ?? []), match]);
  }
  return [...grouped.entries()]
    .sort(([firstRound], [secondRound]) => firstRound - secondRound)
    .map(
      ([roundNumber, roundMatches]) =>
        [
          roundNumber,
          [...roundMatches].sort((first, second) => first.matchNumber - second.matchNumber)
        ] as [number, PlayoffMatch[]]
    );
}

function sortedSeeds(bracket: PlayoffBracket): PlayoffSeed[] {
  return [...bracket.seeds].sort((first, second) => first.seedNumber - second.seedNumber);
}

function participantName(
  userId: string,
  participants: SeasonParticipant[],
  standings: StandingRow[]
): string {
  const standing = standings.find((row) => row.member.id === userId);
  if (standing) {
    return displayUserSummary(standing.member);
  }

  const participant = participants.find((item) => item.user.id === userId);
  return participant ? displayUserSummary(participant.user) : "TBD";
}

function placeholderForSeed(seedNumber: number | null): string {
  return seedNumber ? `Seed ${seedNumber}` : "TBD";
}

function displaySchedulePlayer(player: SchedulePlayer | null): string {
  return player ? displayUserSummary(player) : "TBD";
}

function displayUserSummary(user: SeasonUserSummary | SchedulePlayer): string {
  return user.displayName ?? user.username;
}

function weekLabel(week: MatchWeekView): string {
  return `Week ${week.roundNumber}`;
}

function tableLabel(matchNumber: number): string {
  // Temporary frontend label: backend table assignment logic will later decide which match is the main table.
  return matchNumber === 1 ? "Main table" : `Table ${matchNumber}`;
}

function renderMatchResult(match: ScheduleMatch) {
  if (match.resultSummary?.status === "confirmed") {
    const winnerName =
      match.resultSummary.winnerUserId === match.playerOne?.id
        ? displaySchedulePlayer(match.playerOne)
        : displaySchedulePlayer(match.playerTwo);
    const score = `${match.resultSummary.playerOneGameWins}-${match.resultSummary.playerTwoGameWins}`;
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
  if (match.status === "forfeit" || match.status === "cancelled") {
    return formatLifecyclePhase(match.status);
  }

  return "TBD";
}

function displayMatchTime(match: ScheduleMatch): string {
  if (match.agreedMatchTimeAt) {
    return formatDisplayDateTime(match.agreedMatchTimeAt);
  }

  return "TBD";
}

function formatDisplayWeekRange(value: string): string {
  const start = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(start.getTime())) {
    return value;
  }

  const end = new Date(start);
  end.setUTCDate(start.getUTCDate() + 6);
  const startLabel = formatMonthDay(start);
  const endLabel = formatMonthDay(end);
  return `${startLabel} – ${endLabel}`;
}

function formatMonthDay(value: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    timeZone: "UTC"
  }).format(value);
}

function formatDisplayDateTime(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    timeZone: "UTC",
    weekday: "short"
  }).format(new Date(value));
}

function formatDateValue(value: string | null): string {
  return value ?? "Not set";
}

function formatDateRange(start: string | null, end: string | null): string {
  return `${formatDateValue(start)} to ${formatDateValue(end)}`;
}

function formatLifecyclePhase(value: string): string {
  return value
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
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
