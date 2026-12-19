import { AlertCircle, CalendarDays, Info } from "lucide-react";
import { useCallback, useContext, useEffect, useReducer, useRef, useState } from "react";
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
  loadSeasonStandings,
  setScheduleAgreedTime
} from "../../api/seasons";
import { NavbarTitleContext } from "../../app/AppShell";
import { useAuthSession } from "../../app/AuthSessionContext";
import { scoreText } from "../../app/matchScore";
import { slotPlayerName } from "../../app/playerName";
import { formatLifecyclePhase } from "../seasons/seasonSettings";
import {
  addDays,
  agreedMatchStart,
  formatAgreedMatchTime,
  formatMatchDate,
  formatMatchTime,
  leagueTime
} from "../../app/formatTime";
import { appNow } from "../../app/sandboxClock";
import { announce, useAnnouncements } from "../../app/viewerWindows";
import { PlayerAvatar } from "../../components/PlayerAvatar";
import { type ConfirmActionRequest, useConfirmAction } from "../../components/useConfirmAction";
import { useTimerAt } from "../../components/useTimerAt";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import {
  MATCH_RESULT_HEADING_ID,
  MatchResultPanel,
  type MatchRound,
  type SlotNames
} from "../results/ResultsViews";
import { safeSeasonError } from "../seasons/seasonErrors";
import { NO_PICK, type OtherPlayer, checkPick, describeAgreed, othersTimes, pickedDay, savedPick } from "./agreedTime";
import { MatchLoading, MatchShell } from "./MatchShell";
import type { AgreedTimeForm } from "./MatchTimePicker";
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

const LOAD_ERROR = "We couldn't load this match.";
const AGREEMENT_CHANGED = "The agreed time changed. Check it before you change it.";

export function SeasonMatchPage() {
  const { matchId, seasonId } = useParams();
  const location = useLocation();
  const setNavbarTitle = useContext(NavbarTitleContext);
  const session = useAuthSession();
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const isAdmin = session.status === "authenticated" && session.user.roles.includes("admin");
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [schedule, setSchedule] = useState<SeasonSchedule | null>(null);
  const [match, setMatch] = useState<ScheduleMatch | null>(null);
  // Each playoff player's seed, by user id; null for a regular-season match.
  const [seeds, setSeeds] = useState<Record<string, number> | null>(null);
  // A playoff slot still empty, named after the match that fills it (#739).
  const [slotNames, setSlotNames] = useState<SlotNames>({});
  // Each player's rank and record, by user id, beside their name (#733).
  const [standingNotes, setStandingNotes] = useState<Record<string, string[]>>({});
  // The day picked, and the optional time on it (D-155).
  const [agreedPick, setAgreedPick] = useState(NO_PICK);
  const [agreedTimeError, setAgreedTimeError] = useState<string | null>(null);
  const [error, setError] = useState<{ isSeasonGone: boolean; message: string } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [agreedTimeAction, setAgreedTimeAction] = useState<"clear" | "save" | null>(null);
  // One confirm step and toast for the page (#738); a step whose button went away returns focus to the Result heading.
  const { awaitingRequest, cancelAction, confirmAction, confirmElements } = useConfirmAction({
    fallbackFocus: () => document.getElementById(MATCH_RESULT_HEADING_ID)
  });
  // Set while a result form below holds unsaved edits.
  const [hasUnsavedResult, setHasUnsavedResult] = useState(false);
  // A picked but unsaved agreed day or time, or a typed result, warns before leaving (#361). Just the day with no day picks
  // nothing.
  const savedAgreement = savedPick(match);
  const isAgreedTimeTyped =
    match !== null &&
    (pickedDay(agreedPick) !== pickedDay(savedAgreement) || (agreedPick.time ?? "") !== (savedAgreement.time ?? ""));
  const leaveWarning = useUnsavedChangesWarning(
    isAgreedTimeTyped || hasUnsavedResult,
    "this form",
    hasUnsavedResult
      ? "You have an unsaved result. Leave without saving?"
      : "You have an unsaved agreed time. Leave without saving?"
  );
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
    setAgreedPick(savedPick(shown));
    setAgreedTimeError(null);
  }

  useEffect(() => {
    if (!seasonId || !matchId) {
      setError({ isSeasonGone: false, message: "This link is missing its season or match." });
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
        setSeeds(loaded.seeds);
        setSlotNames(loaded.slotNames);
        showAgreed(loaded.match);
      })
      .catch((caught) => {
        if (isMounted) {
          const isSeasonGone = caught instanceof ApiClientError && caught.code === "season_not_found";
          setError({ isSeasonGone, message: isSeasonGone ? safeSeasonError(caught, LOAD_ERROR) : LOAD_ERROR });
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
  }, [loadAttempt, matchId, seasonId]);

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
        setSeeds(loaded.seeds);
        setSlotNames(loaded.slotNames);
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

  // The open Save or Clear time step and the agreement it was opened against: once the page shows another agreement,
  // it would overwrite one the player hasn't seen, so it closes unsent and says why (#780). Once a result fixed the
  // time it closes too, also when that happened while it ran and it comes back for a retry after a failure.
  const timeStep = useRef<{ agreement: string; isFixed: boolean; request: ConfirmActionRequest } | null>(null);
  const agreementShown = match ? `${match.agreedMatchDate}|${match.agreedMatchTimeAt}` : "";
  useEffect(() => {
    const step = timeStep.current;
    if (awaitingRequest === null || awaitingRequest !== step?.request) {
      return;
    }
    if (step.isFixed) {
      cancelAction();
    } else if (step.agreement !== agreementShown) {
      cancelAction();
      setAgreedTimeError(AGREEMENT_CHANGED);
    }
  }, [agreementShown, awaitingRequest, cancelAction]);

  // A regular-season match shows each player's rank and record, again after a result changes them.
  const isRegularSeasonMatch = Boolean(match && !match.isBye && schedule?.matches.some((item) => item.id === match.id));
  const resultChanges = match?.status;
  useEffect(() => {
    if (!seasonId || !isRegularSeasonMatch) {
      setStandingNotes({});
      return;
    }
    let isMounted = true;
    loadSeasonStandings(seasonId).then(
      (standings) => {
        if (isMounted) {
          setStandingNotes(
            Object.fromEntries(
              standings.map((row) => [row.member.id, [ordinal(row.rank), scoreText(row.matchRecord)]])
            )
          );
        }
      },
      // The names show without them.
      () => undefined
    );
    return () => {
      isMounted = false;
    };
  }, [isRegularSeasonMatch, refreshKey, resultChanges, seasonId]);

  useEffect(() => {
    if (!season?.name) {
      return;
    }

    setNavbarTitle(season.name);
    return () => setNavbarTitle(null);
  }, [season?.name, setNavbarTitle]);

  const backToCommissioner = new URLSearchParams(location.search).get("from") === "commissioner";
  const backLink = {
    label: backToCommissioner ? "Back to Commissioner portal" : "Back to season",
    to: backToCommissioner ? "/commissioner" : `/seasons/${encodeURIComponent(seasonId ?? "")}`
  };

  if (isLoading && !season) {
    return (
      <MatchShell busy title="Match details">
        <MatchLoading />
      </MatchShell>
    );
  }

  if (error || !season || !schedule) {
    return (
      <MatchShell title="Match details">
        <div className="box psl-match-panel is-message">
          <p className="psl-match-inline is-error">
            <AlertCircle aria-hidden="true" size={16} />
            <span>{error?.message ?? LOAD_ERROR}</span>
            {error?.isSeasonGone || !seasonId || !matchId ? null : (
              <button className="button is-small" onClick={() => setLoadAttempt((attempt) => attempt + 1)} type="button">
                Try again
              </button>
            )}
          </p>
          {error?.isSeasonGone ? <Link className="psl-match-back" to="/">Home</Link> : <BackLink link={backLink} season={season} />}
        </div>
      </MatchShell>
    );
  }

  if (!match) {
    return (
      <MatchShell title="Match details">
        <div className="box psl-match-panel is-message">
          <p className="psl-match-inline is-info">
            <Info aria-hidden="true" size={16} />
            <span>{`This match isn't in ${season.name}'s schedule. It may have been replaced.`}</span>
          </p>
          <BackLink link={backLink} season={season} />
        </div>
      </MatchShell>
    );
  }

  const round = matchRound(match, season, seeds !== null);

  if (match.isBye) {
    const name = slotPlayerName(match.byePlayer);
    return (
      <MatchShell title={`${name} has a bye`}>
        <section aria-labelledby="match-band-heading" className="box psl-match-band psl-match-bye">
          <div className="psl-match-player">
            <PlayerAvatar className="psl-match-avatar" name={name} src={match.byePlayer?.avatarUrl ?? null} />
            <div className="psl-match-player-name">
              <b aria-hidden="true">{`${name} has a bye`}</b>
              <small>{round.dates ? `${round.label} · ${round.dates}` : round.label}</small>
            </div>
          </div>
          <p className="psl-match-lead is-flush">
            No match, time or result this week. <BackLink link={backLink} season={season} />
          </p>
        </section>
      </MatchShell>
    );
  }

  const playerNotes: Record<string, string[]> = seeds
    ? Object.fromEntries(Object.entries(seeds).map(([userId, seed]) => [userId, [`Seed ${seed}`]]))
    : standingNotes;
  const isPlayer = Boolean(
    currentUserId && (match.playerOne?.id === currentUserId || match.playerTwo?.id === currentUserId)
  );
  const opponent = match.playerOne?.id === currentUserId ? match.playerTwo : match.playerOne;
  const opponentName = opponent ? slotPlayerName(opponent) : "Your opponent";
  // Catch-up changes are silent: the server notifies nobody.
  const [notice, notified] = season.inCatchUp
    ? ["", ""]
    : isPlayer
      ? [` ${opponentName} gets a notification.`, ` ${opponentName} was notified.`]
      : [" Both players get a notification.", " Both players were notified."];

  function saveAgreedTime(others: OtherPlayer[]) {
    if (!seasonId || !match) {
      return;
    }
    const day = pickedDay(agreedPick);
    const { moment, problem } = checkPick(agreedPick, match.agreedMatchTimeAt, round);
    if (problem !== null) {
      return;
    }
    const agreedText = moment ? formatMatchTime(moment) : describeAgreed(null, day);
    const theirTimes = moment ? othersTimes(moment, others, { withZone: false }).join(", ") : "";
    const forOthers = theirTimes ? ` (${theirTimes})` : "";
    writeAgreedTime(
      "save",
      {
        confirmLabel: "Save agreed time",
        message: (
          <>
            {moment ? "Save the agreed time: " : "Save the agreed day: "}
            <b className="psl-match-agreed-text">{agreedText}</b>
            {forOthers}?
            {moment ? null : " Result entry opens at the start of the day, New York time."}
            {notice}
          </>
        ),
        title: "Save agreed time"
      },
      moment?.toISOString() ?? null,
      moment ? null : day,
      `Agreed time saved: ${agreedText}${forOthers}.${notified}`
    );
  }

  function clearAgreedTime() {
    writeAgreedTime(
      "clear",
      {
        cancelLabel: "Keep time",
        confirmLabel: "Clear time",
        message: "Clear the agreed time? Result entry stays closed until a new one is set.",
        title: "Clear the agreed time"
      },
      null,
      null,
      "Agreed time cleared."
    );
  }

  function writeAgreedTime(
    action: "clear" | "save",
    step: Pick<ConfirmActionRequest, "cancelLabel" | "confirmLabel" | "message" | "title">,
    agreedAt: string | null,
    agreedDate: string | null,
    success: string
  ) {
    if (!seasonId || !match) {
      return;
    }
    const savedMatchId = match.id;
    setAgreedTimeError(null);
    const request: ConfirmActionRequest = {
      ...step,
      run: async () => {
        setAgreedTimeAction(action);
        try {
          const updatedMatch = await setScheduleAgreedTime(seasonId, savedMatchId, agreedAt, agreedDate);
          // Only the agreement changed: a playoff match keeps its bracket round and result status (#739).
          const agreement = {
            agreedMatchDate: updatedMatch.agreedMatchDate,
            agreedMatchTimeAt: updatedMatch.agreedMatchTimeAt,
            agreedMatchTimeSetByUserId: updatedMatch.agreedMatchTimeSetByUserId
          };
          setMatch((current) => (current?.id === savedMatchId ? { ...current, ...agreement } : current));
          showAgreed({ ...match, ...agreement });
          ownSaves.current += 1;
          // This match's other open pages reload it; one that misses this reloads on its next focus.
          announce({ matchId: savedMatchId, seasonId, type: "match-result-changed" });
        } catch (caught) {
          // A result entered elsewhere fixed the time (#737): show it, and close the step, as it can't succeed (#780).
          if (caught instanceof ApiClientError && caught.code === "agreed_time_fixed") {
            setAgreedTimeError(safeSeasonError(caught, "The match time can't change once a result is entered."));
            refresh();
            return null;
          }
          throw new Error(safeSeasonError(caught, "We couldn't save the agreed time."));
        } finally {
          setAgreedTimeAction(null);
        }
      },
      success
    };
    timeStep.current = { agreement: agreementShown, isFixed: false, request };
    confirmAction(request);
  }

  // A player sets the time; so does an admin who isn't playing, in the Match time panel (#737, #795).
  const agreedTime: AgreedTimeForm | null =
    isPlayer || isAdmin
      ? {
          error: agreedTimeError,
          isDirty: isAgreedTimeTyped,
          isClearing: agreedTimeAction === "clear",
          isSaving: agreedTimeAction === "save",
          onClear: clearAgreedTime,
          onFixed: () => {
            if (timeStep.current) {
              timeStep.current.isFixed = true;
            }
            if (awaitingRequest !== null && awaitingRequest === timeStep.current?.request) {
              cancelAction();
            }
            showAgreed(match);
          },
          onPick: ({ day, time }) => {
            setAgreedPick((current) => ({
              leagueDay: day ?? current.leagueDay,
              time: time === undefined ? current.time : time,
              viewerDay: day ?? current.viewerDay
            }));
            setAgreedTimeError(null);
          },
          onReset: () => showAgreed(match),
          onSave: saveAgreedTime,
          pick: agreedPick
        }
      : null;

  return (
    <MatchShell
      title={`${slotName(match.playerOne, slotNames.playerOne?.name)} vs ${slotName(match.playerTwo, slotNames.playerTwo?.name)}`}
    >
      {confirmElements}
      {/* The key remounts it for another match, so the last match's result and deck pop-up never show under it. */}
      <MatchResultPanel
        agreedTime={agreedTime}
        backLink={backLink}
        confirm={{ awaitingRequest, cancelAction, confirmAction }}
        currentUserId={currentUserId}
        isResultEntryLocked={!hasMatchStarted(agreedMatchStart(match))}
        key={`${season.id}:${match.id}`}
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
        playerNotes={playerNotes}
        refreshKey={refreshKey}
        round={round}
        season={season}
        slotNames={slotNames}
      />
      {/* Last, so Back or a link opens it over a result's confirm step or deck pop-up (#361). */}
      {leaveWarning}
    </MatchShell>
  );
}

// Takes the season's name along when it is known, so the Season page's title shows it before its fetches.
function BackLink({ link, season }: { link: { label: string; to: string }; season: SeasonDetail | null }) {
  const content = (
    <>
      <span aria-hidden="true">‹ </span>
      {link.label}
    </>
  );
  return season ? (
    <Link className="psl-match-back" state={{ seasonName: season.name }} to={link.to}>
      {content}
    </Link>
  ) : (
    <Link className="psl-match-back" to={link.to}>
      {content}
    </Link>
  );
}

// A playoff player still to come (#739): named after the match that fills the slot, else "To be decided".
function slotName(player: ScheduleMatch["playerOne"], filledBy: string | undefined): string {
  return player ? slotPlayerName(player) : (filledBy ?? "To be decided");
}

// The match's week, or for a playoff match its round, with the dates it runs (#686, #739).
function matchRound(match: ScheduleMatch, season: SeasonDetail, isPlayoff: boolean): MatchRound {
  // A playoff round runs a week, from the playoff start (backend playoffs.py, _round_start_date).
  const firstDay =
    match.roundStartDate ??
    (isPlayoff && season.playoffStartDate ? addDays(season.playoffStartDate, 7 * (match.roundNumber - 1)) : null);
  const lastDay = firstDay ? addDays(firstDay, 6) : null;
  return {
    dates: firstDay && lastDay ? `${formatMatchDate(firstDay)} – ${formatMatchDate(lastDay)}` : null,
    endsAt: lastDay ? leagueTime(lastDay, "23:59") : null,
    firstDay,
    isPlayoff,
    label: isPlayoff ? match.roundLabel : formatScheduleWeekLabel(match.roundLabel),
    lastDay
  };
}

const ORDINAL_SUFFIXES: Partial<Record<Intl.LDMLPluralRule, string>> = { few: "rd", one: "st", two: "nd" };

// 1st, 2nd, 3rd, 4th.
function ordinal(value: number): string {
  return `${value}${ORDINAL_SUFFIXES[new Intl.PluralRules("en", { type: "ordinal" }).select(value)] ?? "th"}`;
}

// The match page's season, published schedule and match: a regular-season match, or else a bracket match with its
// players' seeds.
async function loadMatchPage(seasonId: string, matchId: string) {
  const [season, schedule] = await Promise.all([loadSeason(seasonId), loadSeasonSchedule(seasonId, "published")]);
  const regular = schedule.matches.find((item) => item.id === matchId);
  if (regular) {
    return { match: regular, schedule, season, seeds: null, slotNames: {} };
  }
  const playoff = await loadPlayoffScheduleMatch(seasonId, matchId);
  return {
    match: playoff?.match ?? null,
    schedule,
    season,
    seeds: playoff?.seeds ?? null,
    slotNames: playoff?.slotNames ?? {}
  };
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
): Promise<{ match: ScheduleMatch; seeds: Record<string, number>; slotNames: SlotNames } | null> {
  try {
    const [bracket, participants] = await Promise.all([
      loadPlayoffBracket(seasonId),
      loadSeasonParticipants(seasonId)
    ]);
    const playoffMatch = bracket.matches.find((match) => match.matchId === matchId);
    if (!playoffMatch) {
      return null;
    }
    const seeds: Record<string, number> = {};
    for (const [userId, seed] of [
      [playoffMatch.playerOneUserId, playoffMatch.playerOneSeedNumber],
      [playoffMatch.playerTwoUserId, playoffMatch.playerTwoSeedNumber]
    ] as const) {
      if (userId && seed !== null) {
        seeds[userId] = seed;
      }
    }
    const slotNames: SlotNames = {
      playerOne: feederName(bracket.matches, playoffMatch, "player_one", participants.items),
      playerTwo: feederName(bracket.matches, playoffMatch, "player_two", participants.items)
    };
    return { match: scheduleMatchFromPlayoffMatch(playoffMatch, participants.items), seeds, slotNames };
  } catch (caught) {
    if (caught instanceof ApiClientError && caught.code === "playoff_not_found") {
      return null;
    }
    throw caught;
  }
}

// "Winner of A vs B" for the match whose winner fills this slot, or "Loser of A vs B" for the third-place match, and the
// round that match is in (#792); undefined when no match feeds it or that match's players aren't known yet.
function feederName(
  bracketMatches: PlayoffMatch[],
  target: PlayoffMatch,
  slot: "player_one" | "player_two",
  participants: SeasonParticipant[]
): SlotNames["playerOne"] {
  for (const source of bracketMatches) {
    const outcome =
      source.winnerToMatchId === target.id && source.winnerToSlot === slot
        ? "Winner"
        : source.loserToMatchId === target.id && source.loserToSlot === slot
          ? "Loser"
          : null;
    if (outcome) {
      const playerOne = playerFromUserId(source.playerOneUserId, participants);
      const playerTwo = playerFromUserId(source.playerTwoUserId, participants);
      return playerOne && playerTwo
        ? { name: `${outcome} of ${slotPlayerName(playerOne)} vs ${slotPlayerName(playerTwo)}`, round: source.label }
        : undefined;
    }
  }
  return undefined;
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
    // The bracket's result status, as on the weekly board, so the page reads a playoff match like any other (#739).
    resultSummary: match.resultStatus
      ? {
          displayText: "",
          playerOneGameWins: null,
          playerTwoGameWins: null,
          status: match.resultStatus,
          winnerUserId: match.winnerUserId
        }
      : null,
    roundLabel: match.label,
    roundNumber: match.roundNumber,
    // The page works the round's dates out from the playoff start.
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

function hasMatchStarted(start: Date | null): boolean {
  return start !== null && !Number.isNaN(start.getTime()) && start.getTime() <= appNow();
}
