import { CalendarDays, Clock } from "lucide-react";
import { FormEvent, useCallback, useContext, useEffect, useReducer, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  PlayoffMatch,
  SeasonDetail,
  SeasonMatchResultStatus,
  SeasonMatchStatus,
  SeasonParticipant,
  SeasonSchedule,
  ScheduleMatch,
  loadPlayoffBracket,
  loadSeason,
  loadSeasonParticipants,
  loadSeasonSchedule,
  setScheduleAgreedTime
} from "../../api/seasons";
import { NavbarTitleContext } from "../../app/AppShell";
import { useAuthSession } from "../../app/AuthSessionContext";
import { slotPlayerName } from "../../app/playerName";
import { formatLifecyclePhase } from "../seasons/seasonSettings";
import {
  addDays,
  agreedMatchStart,
  formatAgreedMatchTime,
  formatMatchTime,
  formatOptionalDate,
  leagueTime,
  timeZoneName,
  viewerTime,
  viewerWallClock
} from "../../app/formatTime";
import { appDate, appNow } from "../../app/sandboxClock";
import { announce, useAnnouncements } from "../../app/viewerWindows";
import { useConfirmAction } from "../../components/useConfirmAction";
import { useTimerAt } from "../../components/useTimerAt";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { MatchResultPanel } from "../results/ResultsViews";
import { safeSeasonError } from "../seasons/seasonErrors";
import { formatScheduleWeekLabel } from "./ScheduleWeekTable";

export function MemberSchedulePanel({
  currentUserId,
  season
}: {
  currentUserId: string | null;
  season: SeasonDetail;
}) {
  const [schedule, setSchedule] = useState<SeasonSchedule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(season.status !== "draft" && season.userIsParticipant);

  useEffect(() => {
    if (season.status === "draft" || !season.userIsParticipant) {
      setSchedule(null);
      setError(null);
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void loadOptionalSchedule(season.id, "published")
      .then((loadedSchedule) => {
        if (isMounted) {
          setSchedule(loadedSchedule);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load the published schedule."));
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
  }, [season.id, season.status, season.userIsParticipant]);

  return (
    <section className="psl-season-module-card psl-season-schedule-card" aria-labelledby="member-schedule-heading">
      <CalendarDays aria-hidden="true" size={22} />
      <div className="psl-season-schedule-content">
        <h3 className="title is-6" id="member-schedule-heading">
          Schedule
        </h3>
        {isLoading ? null : error ? (
          <p>{error}</p>
        ) : schedule ? (
          <ScheduleTable currentUserId={currentUserId} schedule={schedule} />
        ) : season.status === "draft" ? (
          <p>Schedule will appear after publish.</p>
        ) : (
          <p>No published schedule yet.</p>
        )}
      </div>
    </section>
  );
}

// The match status the server sets along with each result status (backend seasons/results.py): a result
// action shows its new status without reloading the match (#649).
const MATCH_STATUS_BY_RESULT: Record<SeasonMatchResultStatus, SeasonMatchStatus> = {
  cancelled: "cancelled",
  confirmed: "completed",
  disputed: "scheduled",
  forfeit: "forfeit",
  pending: "scheduled"
};

export function SeasonMatchPage() {
  const { matchId, seasonId } = useParams();
  const location = useLocation();
  const setNavbarTitle = useContext(NavbarTitleContext);
  const session = useAuthSession();
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [schedule, setSchedule] = useState<SeasonSchedule | null>(null);
  const [match, setMatch] = useState<ScheduleMatch | null>(null);
  // The agreed date, and the optional time on it (D-155).
  const [agreedDateInput, setAgreedDateInput] = useState("");
  const [agreedTimeInput, setAgreedTimeInput] = useState("");
  const [agreedTimeError, setAgreedTimeError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();
  // Set while a result form below holds unsaved edits.
  const [hasUnsavedResult, setHasUnsavedResult] = useState(false);
  // A typed but unsaved agreed date or time, or result, warns before leaving (#361).
  const [savedDate, savedTime] = agreedInputs(match);
  const isAgreedTimeTyped = match !== null && (agreedDateInput !== savedDate || agreedTimeInput !== savedTime);
  const leaveWarning = useUnsavedChangesWarning(isAgreedTimeTyped || hasUnsavedResult, "this form");
  // Read when a background reload lands, so an agreed time being typed stays (#735).
  const isAgreedTimeTypedRef = useRef(isAgreedTimeTyped);
  useEffect(() => {
    isAgreedTimeTypedRef.current = isAgreedTimeTyped;
  });
  // Counts this page's own saves, so a background reload begun before one never shows older data.
  const ownSaves = useRef(0);
  const shownRefresh = useRef(0);
  const [refreshKey, refresh] = useMatchRefresh(seasonId, matchId);
  // Shows the page again when the match starts, so result entry opens without a reload (#735).
  const [, showAgain] = useReducer((count: number) => count + 1, 0);
  useTimerAt(match ? (agreedMatchStart(match)?.getTime() ?? null) : null, showAgain);

  function showAgreed(shown: ScheduleMatch | null) {
    const [date, time] = agreedInputs(shown);
    setAgreedDateInput(date);
    setAgreedTimeInput(time);
  }

  useEffect(() => {
    if (!seasonId || !matchId) {
      setError("This match link is incomplete.");
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void loadMatchPage(seasonId, matchId)
      .then((loaded) => {
        if (!isMounted) {
          return;
        }
        setSeason(loaded.season);
        setSchedule(loaded.schedule);
        setMatch(loaded.match);
        showAgreed(loaded.match);
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load this match."));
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
  }, [matchId, seasonId]);

  // A background reload (#735) shows no loading state and loses nothing being typed: while a result form holds
  // unsaved input the match it was opened for stays, and the reload runs once that form is saved or closed. It also
  // waits for the first load to settle, so that load can never answer after it and undo it.
  useEffect(() => {
    if (!seasonId || !matchId || refreshKey === shownRefresh.current || hasUnsavedResult || isLoading) {
      return;
    }

    let isCurrent = true;
    const savesBefore = ownSaves.current;
    void loadMatchPage(seasonId, matchId).then(
      (loaded) => {
        if (!isCurrent || savesBefore !== ownSaves.current) {
          return;
        }
        shownRefresh.current = refreshKey;
        // The match loaded, so a failed first load's error no longer holds.
        setError(null);
        setSeason(loaded.season);
        setSchedule(loaded.schedule);
        setMatch(loaded.match);
        if (!isAgreedTimeTypedRef.current) {
          showAgreed(loaded.match);
        }
      },
      // Keep what is shown; the next focus tries again.
      () => undefined
    );

    return () => {
      isCurrent = false;
    };
  }, [hasUnsavedResult, isLoading, matchId, refreshKey, seasonId]);

  useEffect(() => {
    if (!season?.name) {
      return;
    }

    setNavbarTitle(season.name);
    return () => setNavbarTitle(null);
  }, [season?.name, setNavbarTitle]);

  function handleSaveAgreedTime(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!seasonId || !match) {
      return;
    }

    setError(null);
    setAgreedTimeError(null);
    // An empty date clears the agreed date and time; the time is optional (D-155).
    const enteredDate = agreedDateInput.trim();
    const enteredTime = enteredDate ? agreedTimeInput.trim() : "";
    const enteredMoment = enteredTime ? agreedMoment(`${enteredDate}T${enteredTime}`, match.agreedMatchTimeAt) : null;
    // A time in the hour the clocks skip is refused.
    if (enteredMoment && Number.isNaN(enteredMoment.getTime())) {
      setAgreedTimeError(
        `That time doesn't exist in ${timeZoneName(appDate())} because the clocks change. Pick another time.`
      );
      return;
    }
    // The date input shows a timed agreement's date in the viewer's zone. With only the time cleared, the agreement
    // keeps its New York date, which locks the Weekly Add; a date the player changed is sent as typed.
    const agreedDate =
      !enteredMoment && match.agreedMatchTimeAt && enteredDate === agreedInputs(match)[0]
        ? (match.agreedMatchDate ?? enteredDate)
        : enteredDate;
    const matchId = match.id;
    const agreedText = enteredMoment
      ? formatMatchTime(enteredMoment.toISOString())
      : formatAgreedMatchTime({ agreedMatchDate: agreedDate || null, agreedMatchTimeAt: null });
    confirmAction({
      confirmLabel: "Save agreed time",
      message: agreedText ? `Save agreed time: ${agreedText}?` : "Clear the agreed time?",
      run: async () => {
        setIsSaving(true);
        try {
          const updatedMatch = await setScheduleAgreedTime(
            seasonId,
            matchId,
            enteredMoment?.toISOString() ?? null,
            agreedDate && !enteredMoment ? agreedDate : null
          );
          setMatch(updatedMatch);
          showAgreed(updatedMatch);
          ownSaves.current += 1;
          // This match's other open pages reload it; one that misses this reloads on its next focus.
          announce({ matchId, seasonId, type: "match-result-changed" });
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "We could not save the agreed match time."));
        } finally {
          setIsSaving(false);
        }
      },
      success: "Agreed time saved.",
      title: "Save agreed time"
    });
  }

  if (!season && !error) {
    return (
      <section aria-busy={isLoading} className="section psl-page-section">
        <div className="psl-match-shell">
          <div className="psl-section-header">
            <div>
              <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Match</p>
              <h2 className="title is-3">Match details</h2>
            </div>
          </div>
          <section className="box psl-tool-panel" />
        </div>
      </section>
    );
  }

  if (error || !season || !schedule) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-warning is-light">
          {error ?? "We could not load this match."}
        </div>
      </section>
    );
  }

  if (!match) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-warning is-light">Match not found.</div>
      </section>
    );
  }

  const matchTitle = matchDisplayLabel(match);
  const backToCommissioner = new URLSearchParams(location.search).get("from") === "commissioner";
  const backLinkTarget = backToCommissioner ? "/commissioner" : `/seasons/${encodeURIComponent(season.id)}`;
  const backLinkLabel = backToCommissioner ? "Back to Commissioner portal" : "Back to season";
  const matchHasStarted = hasMatchStarted(agreedMatchStart(match));
  // A bracket match is not in the published regular schedule, before or after a save (#686).
  const isRegularSeasonMatch = schedule.matches.some((item) => item.id === match.id);
  // The input takes the viewer's zone, so name the zone of the time entered (EST or EDT), or of now while empty.
  const enteredTime = agreedMoment(`${agreedDateInput}T${agreedTimeInput}`, match.agreedMatchTimeAt);
  const agreedTimeZoneName = timeZoneName(Number.isNaN(enteredTime.getTime()) ? appDate() : enteredTime);
  const canEditAgreedTime =
    !match.isBye &&
    Boolean(
      currentUserId &&
        (match.playerOne?.id === currentUserId || match.playerTwo?.id === currentUserId)
    );

  return (
    <section className="section psl-page-section">
      <div className="psl-match-shell">
        <div className="psl-section-header">
          <div>
            <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Match</p>
            <h2 className="title is-3">{matchTitle}</h2>
            <p className="subtitle is-6">{season.name}</p>
          </div>
          <Link className="button is-light" state={{ seasonName: season.name }} to={backLinkTarget}>
            {backLinkLabel}
          </Link>
        </div>

        {confirmElements}
        {error ? <div className="notification is-warning is-light">{error}</div> : null}

        <section className="box psl-tool-panel" aria-labelledby="match-details-heading">
          <h2 className="title is-5" id="match-details-heading">
            {formatScheduleWeekLabel(match.roundLabel)}
          </h2>
          <div className="psl-match-detail-grid">
            <ScheduleDetail label="Status" value={formatLifecyclePhase(match.status)} />
            <ScheduleDetail
              label={isRegularSeasonMatch ? "Week start" : "Round start"}
              value={formatOptionalDate(match.roundStartDate)}
            />
            <ScheduleDetail label="Agreed time" value={formatAgreedMatchTime(match) ?? "Not set"} />
          </div>
        </section>

        <section className="box psl-tool-panel" aria-labelledby="agreed-time-heading">
          <h2 className="title is-5" id="agreed-time-heading">
            Match date and time
          </h2>
          {match.roundStartDate ? <p>{formatMatchWindow(match.roundStartDate)}</p> : null}
          {canEditAgreedTime ? (
            <form className="psl-inline-search" onSubmit={handleSaveAgreedTime}>
              <div className="field">
                <label className="label" htmlFor="agreed-match-date">
                  Agreed match date
                </label>
                <input
                  className="input"
                  id="agreed-match-date"
                  onChange={(event) => setAgreedDateInput(event.target.value)}
                  type="date"
                  value={agreedDateInput}
                />
              </div>
              <div className="field is-flex-grow-1">
                <label className="label" htmlFor="agreed-match-time">
                  Agreed match time ({agreedTimeZoneName}, optional)
                </label>
                <input
                  aria-describedby={agreedTimeError ? "agreed-match-time-error" : undefined}
                  aria-invalid={Boolean(agreedTimeError)}
                  className="input"
                  id="agreed-match-time"
                  onChange={(event) => setAgreedTimeInput(event.target.value)}
                  type="time"
                  value={agreedTimeInput}
                />
                {agreedTimeError ? (
                  <p className="help is-danger" id="agreed-match-time-error">
                    {agreedTimeError}
                  </p>
                ) : null}
              </div>
              <div className="field psl-inline-search-action">
                <button className="button is-primary" disabled={isSaving} type="submit">
                  <Clock aria-hidden="true" size={18} />
                  <span>{isSaving ? "Saving agreed time" : "Save agreed time"}</span>
                </button>
              </div>
            </form>
          ) : (
            <p>Only match participants can edit the agreed time.</p>
          )}
        </section>

        {/* MatchResultPanel puts Deck used above the result, from the result it loads (#490).
            The key remounts it for another match, so the last match's result and deck pop-up never show under it. */}
        <MatchResultPanel
          allowManagerControls={backToCommissioner}
          key={`${season.id}:${match.id}`}
          currentUserId={currentUserId}
          isResultEntryLocked={!matchHasStarted}
          match={match}
          onRefresh={refresh}
          // A result saved after leaving for another match on this page must not change that match.
          onResultChanged={(saved) => {
            ownSaves.current += 1;
            setMatch((current) =>
              current?.id === saved.matchId ? { ...current, status: MATCH_STATUS_BY_RESULT[saved.status] } : current
            );
          }}
          onUnsavedChange={setHasUnsavedResult}
          refreshKey={refreshKey}
          season={season}
        />
      </div>
      {/* Last, so Back or a link opens it over a result's confirm step or deck pop-up (#361). */}
      {leaveWarning}
    </section>
  );
}

// The match page's season, published schedule and match: a regular-season match, or else a bracket match.
async function loadMatchPage(seasonId: string, matchId: string) {
  const [season, schedule] = await Promise.all([loadSeason(seasonId), loadSeasonSchedule(seasonId, "published")]);
  const match =
    schedule.matches.find((item) => item.id === matchId) ?? (await loadPlayoffScheduleMatch(seasonId, matchId));
  return { match, schedule, season };
}

// Counts the times the match page reloads in the background (#735): the tab comes back into focus or into view,
// or another PSL window changed this match. refresh() counts one more.
function useMatchRefresh(seasonId: string | undefined, matchId: string | undefined): [number, () => void] {
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((key) => key + 1), []);

  useEffect(() => {
    function refreshWhenShown() {
      if (document.visibilityState === "visible") {
        refresh();
      }
    }

    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refreshWhenShown);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refreshWhenShown);
    };
  }, [refresh]);

  useAnnouncements((message) => {
    if (message.type === "match-result-changed" && message.seasonId === seasonId && message.matchId === matchId) {
      refresh();
    }
  });

  return [refreshKey, refresh];
}

function ScheduleTable({
  currentUserId,
  schedule
}: {
  currentUserId?: string | null;
  schedule: SeasonSchedule;
}) {
  const groupedMatches = groupMatchesByRound(schedule.matches);
  return (
    <div className="psl-schedule-round-list">
      {groupedMatches.map(([roundNumber, matches]) => (
        <article className="psl-schedule-round" key={roundNumber}>
          <h4 className="title is-6">{formatScheduleWeekLabel(matches[0]?.roundLabel ?? `Week ${roundNumber}`)}</h4>
          <div className="psl-schedule-match-list">
            {matches.map((match) => (
              <ScheduleMatchRow
                currentUserId={currentUserId}
                key={match.id}
                linkToMatch={schedule.status === "published"}
                match={match}
                seasonId={schedule.seasonId}
              />
            ))}
          </div>
        </article>
      ))}
    </div>
  );
}

function ScheduleMatchRow({
  currentUserId,
  linkToMatch,
  match,
  seasonId
}: {
  currentUserId?: string | null;
  linkToMatch: boolean;
  match: ScheduleMatch;
  seasonId: string;
}) {
  const isOwnMatch =
    !match.isBye &&
    Boolean(
      currentUserId &&
        (match.playerOne?.id === currentUserId || match.playerTwo?.id === currentUserId)
    );
  const matchLabel = matchDisplayLabel(match);
  return (
    <article className={`psl-schedule-match ${isOwnMatch ? "is-own-match" : ""}`}>
      <div>
        <p className="psl-schedule-match-title">{matchLabel}</p>
        <p>
          Status: {formatLifecyclePhase(match.status)}
          {match.isBye ? "" : ` · Agreed time: ${formatAgreedMatchTime(match) ?? "Not set"}`}
        </p>
      </div>
      <div className="psl-schedule-match-actions">
        {isOwnMatch ? <span className="tag is-success is-light">Your match</span> : null}
        {!match.isBye && linkToMatch ? (
          <Link
            aria-label={`Open match ${matchLabel}`}
            className="button is-small is-light"
            to={`/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(
              match.id
            )}`}
          >
            Open match
          </Link>
        ) : null}
      </div>
    </article>
  );
}

function ScheduleDetail({ label, value }: { label: string; value: string }) {
  return (
    <div className="psl-commissioner-metric">
      <p className="heading">{label}</p>
      <p>{value}</p>
    </div>
  );
}

async function loadOptionalSchedule(
  seasonId: string,
  view: "draft" | "published"
): Promise<SeasonSchedule | null> {
  try {
    return await loadSeasonSchedule(seasonId, view);
  } catch (error) {
    if (error instanceof ApiClientError && error.code === "schedule_not_found") {
      return null;
    }
    throw error;
  }
}

async function loadPlayoffScheduleMatch(
  seasonId: string,
  matchId: string
): Promise<ScheduleMatch | null> {
  try {
    const [bracket, participants] = await Promise.all([
      loadPlayoffBracket(seasonId),
      loadSeasonParticipants(seasonId)
    ]);
    const playoffMatch = bracket.matches.find((match) => match.matchId === matchId);
    return playoffMatch ? scheduleMatchFromPlayoffMatch(playoffMatch, participants.items) : null;
  } catch (caught) {
    if (caught instanceof ApiClientError && caught.code === "playoff_not_found") {
      return null;
    }
    throw caught;
  }
}

function scheduleMatchFromPlayoffMatch(
  match: PlayoffMatch,
  participants: SeasonParticipant[]
): ScheduleMatch {
  return {
    agreedMatchTimeAt: match.agreedMatchTimeAt,
    agreedMatchDate: match.agreedMatchDate,
    agreedMatchTimeSetByUserId: match.agreedMatchTimeSetByUserId,
    byePlayer: null,
    id: match.matchId ?? match.id,
    isBye: false,
    playerOne: playerFromUserId(match.playerOneUserId, participants),
    playerTwo: playerFromUserId(match.playerTwoUserId, participants),
    resultSummary: null,
    roundLabel: match.label,
    roundNumber: match.roundNumber,
    roundStartDate: null,
    status: match.winnerUserId ? "completed" : "scheduled"
  };
}

function playerFromUserId(
  userId: string | null,
  participants: SeasonParticipant[]
): ScheduleMatch["playerOne"] {
  if (!userId) {
    return null;
  }
  const participant = participants.find((item) => item.user.id === userId);
  if (!participant) {
    return {
      avatarUrl: null,
      displayName: null,
      id: userId,
      username: "player"
    };
  }
  return {
    avatarUrl: participant.user.avatarUrl,
    displayName: participant.user.displayName,
    id: participant.user.id,
    username: participant.user.username
  };
}

function groupMatchesByRound(matches: ScheduleMatch[]): Array<[number, ScheduleMatch[]]> {
  const grouped = new Map<number, ScheduleMatch[]>();
  for (const match of matches) {
    grouped.set(match.roundNumber, [...(grouped.get(match.roundNumber) ?? []), match]);
  }
  return [...grouped.entries()].sort(([first], [second]) => first - second);
}

function matchDisplayLabel(match: ScheduleMatch): string {
  if (match.isBye) {
    return `Bye: ${slotPlayerName(match.byePlayer)}`;
  }
  return `${slotPlayerName(match.playerOne)} vs ${slotPlayerName(match.playerTwo)}`;
}

// The round's week runs Saturday 12:00 AM to Friday 11:59 PM on the league's New York calendar.
function formatMatchWindow(roundStartDate: string): string {
  const start = formatMatchTime(leagueTime(roundStartDate, "00:00"));
  const end = formatMatchTime(leagueTime(addDays(roundStartDate, 6), "23:59"));
  return `Match window: ${start} to ${end}`;
}

// The input shows and takes wall-clock time in the viewer's zone (the profile's, or the browser's).
function toDatetimeLocalValue(value: string | null): string {
  return value ? viewerWallClock(value) : "";
}

// The date and time inputs for a match's agreement: an agreed time splits into its date and wall-clock time in the
// viewer's zone; a date agreed without a time fills only the date (D-155).
function agreedInputs(match: ScheduleMatch | null): [string, string] {
  if (match?.agreedMatchTimeAt) {
    const wallClock = toDatetimeLocalValue(match.agreedMatchTimeAt);
    return [wallClock.slice(0, 10), wallClock.slice(11)];
  }
  return [match?.agreedMatchDate ?? "", ""];
}

// The moment the input means. While unchanged it is the stored moment, which may be the second of a
// repeated hour; an hour the clocks skip, or an empty input, gives an invalid Date.
function agreedMoment(input: string, storedAt: string | null): Date {
  return storedAt && input === toDatetimeLocalValue(storedAt) ? new Date(storedAt) : viewerTime(input);
}

function hasMatchStarted(start: Date | null): boolean {
  return start !== null && !Number.isNaN(start.getTime()) && start.getTime() <= appNow();
}
