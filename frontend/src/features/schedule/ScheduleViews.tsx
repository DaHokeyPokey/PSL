import { CalendarDays, Clock } from "lucide-react";
import { FormEvent, useContext, useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  PlayoffMatch,
  SeasonDetail,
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
  formatMatchTime,
  formatOptionalDate,
  leagueTime,
  timeZoneName,
  viewerTime,
  viewerWallClock
} from "../../app/formatTime";
import { appDate, appNow } from "../../app/sandboxClock";
import { useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { MatchResultPanel } from "../results/ResultsViews";
import { safeSeasonError } from "../seasons/seasonErrors";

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

export function SeasonMatchPage() {
  const { matchId, seasonId } = useParams();
  const location = useLocation();
  const setNavbarTitle = useContext(NavbarTitleContext);
  const session = useAuthSession();
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [schedule, setSchedule] = useState<SeasonSchedule | null>(null);
  const [match, setMatch] = useState<ScheduleMatch | null>(null);
  const [agreedTimeInput, setAgreedTimeInput] = useState("");
  const [agreedTimeError, setAgreedTimeError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();
  // Set while a result form below holds unsaved edits.
  const [hasUnsavedResult, setHasUnsavedResult] = useState(false);
  // A typed but unsaved agreed time or result warns before leaving (#361).
  const leaveWarning = useUnsavedChangesWarning(
    (match !== null && agreedTimeInput !== toDatetimeLocalValue(match.agreedMatchTimeAt)) || hasUnsavedResult,
    "this form"
  );

  useEffect(() => {
    if (!seasonId || !matchId) {
      setError("Match route is missing required context.");
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void Promise.all([loadSeason(seasonId), loadSeasonSchedule(seasonId, "published")])
      .then(async ([loadedSeason, loadedSchedule]) => {
        let loadedMatch = loadedSchedule.matches.find((item) => item.id === matchId) ?? null;
        if (!loadedMatch) {
          loadedMatch = await loadPlayoffScheduleMatch(seasonId, matchId);
        }
        if (!isMounted) {
          return;
        }
        setSeason(loadedSeason);
        setSchedule(loadedSchedule);
        setMatch(loadedMatch);
        setAgreedTimeInput(toDatetimeLocalValue(loadedMatch?.agreedMatchTimeAt ?? null));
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
    const enteredValue = agreedTimeInput.trim();
    const enteredMoment = agreedMoment(enteredValue, match.agreedMatchTimeAt);
    // Only an empty input clears the agreed time; a time in the hour the clocks skip is refused.
    if (enteredValue && Number.isNaN(enteredMoment.getTime())) {
      setAgreedTimeError(
        `That time doesn't exist in ${timeZoneName(appDate())} because the clocks change. Pick another time.`
      );
      return;
    }
    const matchId = match.id;
    confirmAction({
      confirmLabel: "Save agreed time",
      message: enteredValue
        ? `Save agreed time: ${formatMatchTime(enteredMoment.toISOString())}?`
        : "Clear the agreed time?",
      run: async () => {
        setIsSaving(true);
        try {
          const updatedMatch = await setScheduleAgreedTime(seasonId, matchId, enteredValue ? enteredMoment.toISOString() : null);
          setMatch(updatedMatch);
          setAgreedTimeInput(toDatetimeLocalValue(updatedMatch.agreedMatchTimeAt));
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
              <h1 className="title is-3">Match details</h1>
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
  const matchHasStarted = hasMatchStarted(match.agreedMatchTimeAt);
  // The input takes the viewer's zone, so name the zone of the time entered (EST or EDT), or of now while empty.
  const enteredTime = agreedMoment(agreedTimeInput, match.agreedMatchTimeAt);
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
            <h1 className="title is-3">{matchTitle}</h1>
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
            {match.roundLabel}
          </h2>
          <div className="psl-match-detail-grid">
            <ScheduleDetail label="Status" value={formatLifecyclePhase(match.status)} />
            <ScheduleDetail label="Round start" value={formatOptionalDate(match.roundStartDate)} />
            <ScheduleDetail label="Agreed time" value={formatDateTime(match.agreedMatchTimeAt)} />
          </div>
        </section>

        <section className="box psl-tool-panel" aria-labelledby="agreed-time-heading">
          <h2 className="title is-5" id="agreed-time-heading">
            Match date and time
          </h2>
          {match.roundStartDate ? <p>{formatMatchWindow(match.roundStartDate)}</p> : null}
          {canEditAgreedTime ? (
            <form className="psl-inline-search" onSubmit={handleSaveAgreedTime}>
              <div className="field is-flex-grow-1">
                <label className="label" htmlFor="agreed-match-time">
                  Agreed match time ({agreedTimeZoneName})
                </label>
                <input
                  aria-describedby={agreedTimeError ? "agreed-match-time-error" : undefined}
                  aria-invalid={Boolean(agreedTimeError)}
                  className="input"
                  id="agreed-match-time"
                  onChange={(event) => setAgreedTimeInput(event.target.value)}
                  type="datetime-local"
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
          onUnsavedChange={setHasUnsavedResult}
          season={season}
        />
      </div>
      {/* Last, so Back or a link opens it over a result's confirm step or deck pop-up (#361). */}
      {leaveWarning}
    </section>
  );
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
          <h4 className="title is-6">{matches[0]?.roundLabel ?? `Round ${roundNumber}`}</h4>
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
          {match.isBye ? "" : ` · Agreed time: ${formatDateTime(match.agreedMatchTimeAt)}`}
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

function formatDateTime(value: string | null): string {
  return value ? formatMatchTime(value) : "Not set";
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

// The moment the input means. While unchanged it is the stored moment, which may be the second of a
// repeated hour; an hour the clocks skip, or an empty input, gives an invalid Date.
function agreedMoment(input: string, storedAt: string | null): Date {
  return storedAt && input === toDatetimeLocalValue(storedAt) ? new Date(storedAt) : viewerTime(input);
}

function hasMatchStarted(value: string | null): boolean {
  if (!value) {
    return false;
  }
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.getTime() <= appNow();
}
