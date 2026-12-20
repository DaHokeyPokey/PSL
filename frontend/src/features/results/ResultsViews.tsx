import {
  AlertCircle,
  Ban,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Clock,
  Flag,
  Lock,
  Pencil,
  RefreshCcw,
  ShieldCheck,
  Undo2,
  XCircle
} from "lucide-react";
import { FormEvent, MouseEvent, ReactNode, Ref, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import { SeasonDeckSummary, loadSeasonDecks } from "../../api/decks";
import {
  AnswerMatchResultPayload,
  DisputeMatchResultPayload,
  EditMatchResultPayload,
  MatchResult,
  ResolveMatchResultPayload,
  ResultSubmission,
  ScheduleMatch,
  SchedulePlayer,
  SeasonDetail,
  StandingRow,
  SubmitMatchResultPayload,
  cancelMatch,
  confirmMatchResult,
  disputeMatchResult,
  editMatchResult,
  forfeitMatch,
  loadMatchResultState,
  loadSeasonStandings,
  resetMatchResult,
  resolveMatchResult,
  submitMatchResult,
  withdrawMatchResult
} from "../../api/seasons";
import { useAuthSession } from "../../app/AuthSessionContext";
import {
  agreedMatchStart,
  formatAgreedMatchTime,
  formatMatchDate,
  formatMatchMoment,
  formatMatchTime,
  isSupportedTimeZone,
  timeZoneLabel
} from "../../app/formatTime";
import { scoreText, winnerFirstScore } from "../../app/matchScore";
import { appNow } from "../../app/sandboxClock";
import { announce, openViewerWindow, useAnnouncements } from "../../app/viewerWindows";
import { playerName } from "../../app/playerName";
import { PlayerAvatar } from "../../components/PlayerAvatar";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { CANNOT_UNDO, type ConfirmActionRequest, type useConfirmAction } from "../../components/useConfirmAction";
import { useIsPhone } from "../../components/useIsPhone";
import { useTimerAt } from "../../components/useTimerAt";
import { type OtherPlayer, describeEntryOpening, describeZones, othersTimes, zonesMoment } from "../schedule/agreedTime";
import { AgreedTimeCard, type AgreedTimeForm, MatchTimePicker } from "../schedule/MatchTimePicker";
import { safeSeasonError } from "../seasons/seasonErrors";
import { ResultDeckCurrentName } from "./ResultDeckName";
import { SubmittedDeckModal } from "./SubmittedDeckModal";

type ScoreChoice = "2-0" | "2-1";
type ResultScorePayload = Required<SubmitMatchResultPayload>;

// The entry changed under this player, or the other player entered first: the page reloads it (#498).
const RELOAD_MESSAGES: Record<string, string> = {
  result_already_entered: "The result was already entered. Confirm or dispute it.",
  result_entry_changed: "The result was changed. Check it again."
};

// How often the server confirms due entries: RESULT_AUTO_CONFIRM_INTERVAL_SECONDS in backend/app/jobs/result_auto_confirm.py.
const AUTO_CONFIRM_JOB_INTERVAL_MS = 5 * 60 * 1000;

// Why an open confirm step closed without running: what its action would send changed elsewhere (#735).
const RESULT_CHANGED = "This result changed. Review its current status.";
const DECK_GONE_ELSEWHERE = "The deck you chose is no longer available. Review your choice and try again.";

// The Result panel's heading, where focus goes when the button that opened a confirm step is gone (#738).
export const MATCH_RESULT_HEADING_ID = "match-result-heading";

// The last deck list that loaded, and whether it was asked for no earlier than the result shown (#735).
interface ShownDecks {
  decks: SeasonDeckSummary[];
  isCurrent: boolean;
}

// The deck a form shows and sends (#735): a deck the loaded list doesn't have was deleted elsewhere, so no deck. A deck
// the result names counts as deleted only by a list as fresh as that result, since an older list may lack it only
// because the deck is newer. Without such a list (or any: still loading, or it failed) the deck stands.
function listedDeckId(seasonDeckId: string, seasonDecks: ShownDecks | null, isNamedByResult = false): string {
  const canTell = seasonDecks !== null && (seasonDecks.isCurrent || !isNamedByResult);
  return canTell && !seasonDecks.decks.some((deck) => deck.id === seasonDeckId) ? "" : seasonDeckId;
}

// The match's week, or its playoff round (#686, #739).
export interface MatchRound {
  // "Week 1", or the playoff round's name.
  label: string;
  // "Sat, Jun 6 – Fri, Jun 12"; null when the round has no dates.
  dates: string | null;
  // The round's first and last days, which bound the agreed date (#737).
  firstDay: string | null;
  lastDay: string | null;
  endsAt: Date | null;
  isPlayoff: boolean;
}

// The page's one confirm step and toast spot (#738).
export type MatchConfirm = Pick<ReturnType<typeof useConfirmAction>, "awaitingRequest" | "cancelAction" | "confirmAction">;

interface MatchResultPanelProps {
  agreedTime: AgreedTimeForm | null;
  backLink: { label: string; to: string };
  confirm: MatchConfirm;
  currentUserId: string | null;
  isResultEntryLocked?: boolean;
  match: ScheduleMatch;
  // Asks the page to reload the match and its result, when an entry's deadline passes (#735).
  onRefresh?: () => void;
  // Gets the saved result after a result action succeeds; the server sets the match's status from it (#649).
  onResultChanged?: (saved: MatchResult) => void;
  // Whether a result form here holds unsaved edits, for the page's one leave warning (#361).
  onUnsavedChange?: (hasUnsavedChanges: boolean) => void;
  // Beside each player in the band: rank and record, or a playoff seed, by user id. A phone shows the first (#792).
  playerNotes: Record<string, string[]>;
  // A playoff slot still empty, named after the match that fills it (#739) with that match's round (#792); "To be
  // decided" when none is given.
  slotNames?: SlotNames;
  // Grows each time the page reloads in the background: the result and the season decks reload too (#735).
  refreshKey?: number;
  round: MatchRound;
  season: SeasonDetail;
}

export type SlotNames = Partial<Record<"playerOne" | "playerTwo", { name: string; round: string }>>;

// A result form reports whether it holds unsaved edits; the panel tracks them by form.
type ReportDirty = (form: string, isDirty: boolean) => void;

function useReportDirty(reportDirty: ReportDirty, form: string, isDirty: boolean) {
  useEffect(() => {
    reportDirty(form, isDirty);
    // A form that closes holds nothing unsaved.
    return () => reportDirty(form, false);
  }, [form, isDirty, reportDirty]);
}

type OpenDeck = (event: MouseEvent<HTMLButtonElement>, submission: ResultSubmission) => void;

// Everything below the page's back link: the match band, the steps, the result and its side cards (#733).
export function MatchResultPanel({
  agreedTime,
  backLink,
  confirm,
  currentUserId,
  isResultEntryLocked = false,
  match,
  onRefresh,
  onResultChanged,
  onUnsavedChange,
  playerNotes,
  refreshKey = 0,
  round,
  season,
  slotNames = {}
}: MatchResultPanelProps) {
  const [dirtyForms, setDirtyForms] = useState<ReadonlySet<string>>(new Set());
  const reportDirty = useCallback((form: string, isDirty: boolean) => {
    setDirtyForms((current) => {
      if (current.has(form) === isDirty) {
        return current;
      }
      const next = new Set(current);
      if (isDirty) {
        next.add(form);
      } else {
        next.delete(form);
      }
      return next;
    });
  }, []);
  const hasUnsavedChanges = dirtyForms.size > 0;
  useEffect(() => {
    onUnsavedChange?.(hasUnsavedChanges);
    return () => onUnsavedChange?.(false);
  }, [hasUnsavedChanges, onUnsavedChange]);
  const session = useAuthSession();
  const isPhone = useIsPhone();
  const isPlayer = isMatchParticipant(match, currentUserId);
  const [result, setResult] = useState<MatchResult | null>(null);
  // Until a read succeeds the result is unknown, not empty: nothing on the page may act on it or describe it (#780).
  const [hasReadResult, setHasReadResult] = useState(false);
  // Why the result can't change, as the server words it (#736).
  const [lockedReason, setLockedReason] = useState<string | null>(null);
  // The players' time zones, as the last read gave them: a result action answers without them, so they stay (D-214).
  const [timeZones, setTimeZones] = useState<Record<string, string | null>>({});
  // A result action's warning, and apart from it the result's load error, which a refresh that loads drops (#735).
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const { awaitingRequest, cancelAction, confirmAction } = confirm;
  const [isLoading, setIsLoading] = useState(true);
  // The action running now, so its button shows a busy label (#738); every action button stays off meanwhile.
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const isMutating = busyAction !== null;
  // Numbers the result and deck list requests in the order they were made, so the deck list shown can tell whether
  // it is as fresh as the result shown (#735).
  const requests = useRef(0);
  const [resultRequestedAt, setResultRequestedAt] = useState(0);
  // The last deck list that loaded; null until one has (#735).
  const [deckList, setDeckList] = useState<{ decks: SeasonDeckSummary[]; requestedAt: number } | null>(null);
  const seasonDecks = useMemo<ShownDecks | null>(
    () => deckList && { decks: deckList.decks, isCurrent: deckList.requestedAt > resultRequestedAt },
    [deckList, resultRequestedAt]
  );
  const [hasDeckLoadError, setHasDeckLoadError] = useState(false);
  // Counts the times this panel's result actions replaced the result, so a reload begun before one never shows an
  // older result. A failed action replaces nothing, so a reload under way still lands and shows what changed.
  const ownActions = useRef(0);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    setLoadError(null);
    const requestedAt = ++requests.current;
    const actionsBefore = ownActions.current;
    void loadMatchResultState(season.id, match.id)
      .then((loaded) => {
        // A result action that answered first is newer.
        if (isMounted && actionsBefore === ownActions.current) {
          setResult(loaded.result);
          setLockedReason(loaded.lockedReason);
          setTimeZones(loaded.timeZones);
          setResultRequestedAt(requestedAt);
          setHasReadResult(true);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setLoadError(safeSeasonError(caught, "We couldn't load this match result."));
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
  }, [loadAttempt, match.id, season.id]);

  const shownRefresh = useRef(refreshKey);
  // A background reload (#735) shows no loading state; while a form holds unsaved input it keeps the result
  // that form was opened for, and the reload runs once the form is saved or closed. It also waits for the first
  // load to settle, so that load can never answer after it and undo it.
  useEffect(() => {
    if (refreshKey === shownRefresh.current || hasUnsavedChanges || isLoading) {
      return;
    }

    let isCurrent = true;
    const actionsBefore = ownActions.current;
    const requestedAt = ++requests.current;
    void loadMatchResultState(season.id, match.id).then(
      (loaded) => {
        if (isCurrent && actionsBefore === ownActions.current) {
          shownRefresh.current = refreshKey;
          setLoadError(null);
          setResult(loaded.result);
          setLockedReason(loaded.lockedReason);
          setTimeZones(loaded.timeZones);
          setResultRequestedAt(requestedAt);
          setHasReadResult(true);
        }
      },
      // Keep what is shown; the next focus tries again.
      () => undefined
    );

    return () => {
      isCurrent = false;
    };
  }, [hasUnsavedChanges, isLoading, match.id, refreshKey, season.id]);

  // At an entry's deadline the server confirms it (#638): the match and its result reload then, and once more one
  // job run later while the result is still pending (#735). The reload at the deadline renders this again, which
  // moves the timer to the follow-up; a settled result has no deadline, so nothing more.
  const deadline = result?.status === "pending" && result.autoConfirmAt ? Date.parse(result.autoConfirmAt) : null;
  useTimerAt(
    deadline === null || appNow() < deadline ? deadline : deadline + AUTO_CONFIRM_JOB_INTERVAL_MS,
    () => onRefresh?.()
  );

  // A season deck made or renamed in another window shows in Deck played (#735).
  const [deckChanges, setDeckChanges] = useState(0);
  useAnnouncements((message) => {
    if ((message.type === "deck-renamed" || message.type === "season-pool-changed") && message.seasonId === season.id) {
      setDeckChanges((count) => count + 1);
    }
  });

  // Only the two players pick a deck, once the match has started (#734).
  useEffect(() => {
    if (!currentUserId || !isPlayer || isResultEntryLocked) {
      setDeckList(null);
      setHasDeckLoadError(false);
      return;
    }

    let isMounted = true;
    setHasDeckLoadError(false);
    const requestedAt = ++requests.current;
    void loadSeasonDecks(season.id, currentUserId)
      .then((loadedDecks) => {
        if (isMounted) {
          setDeckList({ decks: loadedDecks, requestedAt });
        }
      })
      .catch(() => {
        // The same text for every failure: the form still works without a deck.
        if (isMounted) {
          setHasDeckLoadError(true);
        }
      });

    return () => {
      isMounted = false;
    };
    // deckChanges and refreshKey reload the decks in place (#735).
  }, [currentUserId, deckChanges, isPlayer, isResultEntryLocked, refreshKey, season.id]);

  // The result action's confirm step and what it was queued against: the result as shown then, and the season deck
  // it sends. It guards only its own step, so a later step, such as Leave without saving, is never closed for it (#780).
  const queued = useRef<{
    deckId: string | null;
    isDeckNamedByResult: boolean;
    request: ConfirmActionRequest;
    revision: string;
  } | null>(null);
  const entry = pendingEntry(result);
  // Everything an action is decided on: which result and attempt, its outcome and how it was settled, the entry being
  // answered and the lock. A final result corrected to another score, or newly locked, is another result (#780).
  const resultRevision = JSON.stringify([
    result?.id,
    result?.attemptNumber,
    result?.status,
    result?.winnerUserId,
    result?.playerOneGameWins,
    result?.playerTwoGameWins,
    result?.resolvedAt,
    entry?.id,
    entry?.updatedAt,
    lockedReason
  ]);
  // An open confirm step runs only what the player saw when they clicked (#735). Whenever it can run, before its
  // first run and again after a failed one, a newer result since, or a deck list showing that the deck it sends is
  // gone, closes it unrun and says why. A running action is never stopped, and nothing is sent in its place.
  useEffect(() => {
    if (awaitingRequest === null || queued.current?.request !== awaitingRequest) {
      return;
    }
    const { deckId, isDeckNamedByResult, revision } = queued.current;
    if (revision !== resultRevision) {
      cancelAction();
      setError(RESULT_CHANGED);
    } else if (deckId !== null && listedDeckId(deckId, seasonDecks, isDeckNamedByResult) !== deckId) {
      cancelAction();
      setError(DECK_GONE_ELSEWHERE);
    }
  }, [awaitingRequest, cancelAction, resultRevision, seasonDecks]);

  // The Commissioner panel shows to the season's commissioners and admins from every link (#736).
  const canManageResults = canManageSeasonResults(session, season);

  // The in-page deck pop-up, when the deck's own window (#475) was blocked or the screen is narrow.
  const [openDeck, setOpenDeck] = useState<{ playerName: string; submissionId: string; windowBlocked: boolean } | null>(
    null
  );
  const closeDeck = useCallback(() => setOpenDeck(null), []);
  // A forfeit or cancelled match has no deck played, even one a player chose.
  const playedSubmissions =
    result === null || result.status === "forfeit" || result.status === "cancelled" ? [] : result.submissions;
  // The pop-up follows its submission in the current result, so a new result listing the same deck keeps it open.
  const shownDeck = openDeck
    ? (playedSubmissions.find((item) => item.id === openDeck.submissionId)?.submittedDeck ?? null)
    : null;
  // A cancel, forfeit or reset took the open deck away: close the pop-up and focus the Result heading, as its link is gone.
  useEffect(() => {
    if (openDeck && !shownDeck) {
      setOpenDeck(null);
      document.getElementById(MATCH_RESULT_HEADING_ID)?.focus();
    }
  }, [openDeck, shownDeck]);

  const openSubmittedDeck: OpenDeck = (event, submission) => {
    // Safari does not focus a clicked button; the pop-up returns focus to the focused element.
    event.currentTarget.focus();
    const name = playerNameById(match, submission.userId);
    // The window names the player as this page does (#755).
    const outcome = openViewerWindow(
      "deck",
      `/window/seasons/${encodeURIComponent(season.id)}/matches/${encodeURIComponent(match.id)}/decks/${encodeURIComponent(
        submission.id
      )}?${new URLSearchParams({ player: name })}`
    );
    if (outcome !== "window") {
      setOpenDeck({
        playerName: name,
        submissionId: submission.id,
        windowBlocked: outcome === "blocked"
      });
    }
  };

  // Every result action confirms first and says when it worked (#361); a refused one keeps the step open
  // with the reason, and a stale one closes it and reloads as before. A stale one whose reload fails
  // keeps the step open with both reasons, and the form keeps its edits for a retry.
  // onSaved runs only once the confirmed change succeeded, so a form can stay open with its edits until then.
  // message may read the saved result, for an outcome the server chose (#638). sentDeckId is the season deck the
  // action sends, so the step closes if that deck goes away first (#735). busyKey names the button that shows it runs.
  function mutateResult(
    busyKey: string,
    step: Omit<ConfirmActionRequest, "run" | "success">,
    action: () => Promise<MatchResult>,
    message: string | ((saved: MatchResult) => string),
    onSaved?: () => void,
    sentDeckId: string | null = null
  ) {
    const request: ConfirmActionRequest = {
      ...step,
      run: async () => {
        setError(null);
        setLoadError(null);
        setBusyAction(busyKey);
        try {
          const requestedAt = ++requests.current;
          const saved = await action();
          ownActions.current += 1;
          setResult(saved);
          setResultRequestedAt(requestedAt);
          onSaved?.();
          onResultChanged?.(saved);
          // This match's other open pages reload it; one that misses this reloads on its next focus (#735).
          announce({ matchId: match.id, seasonId: season.id, type: "match-result-changed" });
          return typeof message === "string" ? message : message(saved);
        } catch (caught) {
          const reloadMessage = caught instanceof ApiClientError ? RELOAD_MESSAGES[caught.code ?? ""] : undefined;
          if (reloadMessage === undefined) {
            throw new Error(safeSeasonError(caught, "We couldn't update this result."));
          }
          let reloaded: Awaited<ReturnType<typeof loadMatchResultState>>;
          const reloadedAt = ++requests.current;
          try {
            reloaded = await loadMatchResultState(season.id, match.id);
          } catch (reloadError) {
            throw new Error(`${reloadMessage} ${safeSeasonError(reloadError, "We couldn't load this match result.")}`);
          }
          ownActions.current += 1;
          setError(reloadMessage);
          setResult(reloaded.result);
          setLockedReason(reloaded.lockedReason);
          setTimeZones(reloaded.timeZones);
          setResultRequestedAt(reloadedAt);
          return null;
        } finally {
          setBusyAction(null);
        }
      }
    };
    queued.current = {
      deckId: sentDeckId,
      isDeckNamedByResult: sentDeckId !== null && sentDeckId === entry?.seasonDeckId,
      request,
      revision: resultRevision
    };
    confirmAction(request);
  }

  function wonLine(winnerUserId: string | undefined, playerOneGameWins = 0, playerTwoGameWins = 0): string {
    const score = scoreText(`${Math.max(playerOneGameWins, playerTwoGameWins)}-${Math.min(playerOneGameWins, playerTwoGameWins)}`);
    return `${winnerUserId ? playerNameById(match, winnerUserId) : "Nobody"} won ${score}`;
  }

  function resolveStep(payload: ResolveMatchResultPayload): Omit<ConfirmActionRequest, "run" | "success"> {
    const submission = result?.submissions.find((candidate) => candidate.id === payload.submissionId);
    if (submission) {
      return {
        confirmLabel: "Resolve result",
        message: `Resolve this match with ${submissionOwnerName(match, submission)}'s entry: ${formatEntryOutcome(match, submission)}?`,
        title: "Resolve result"
      };
    }
    const corrected = wonLine(payload.winnerUserId, payload.playerOneGameWins, payload.playerTwoGameWins);
    // Replacing a final result is the risky choice (#738).
    if (result && (result.status === "confirmed" || result.status === "forfeit")) {
      return {
        confirmLabel: "Replace result",
        danger: true,
        message: `Replace the final result (${wonLine(
          result.winnerUserId ?? undefined,
          result.playerOneGameWins ?? 0,
          result.playerTwoGameWins ?? 0
        )}) with ${corrected}?`,
        title: "Save corrected result"
      };
    }
    return {
      confirmLabel: "Save corrected result",
      message: `Save the corrected result: ${corrected}?`,
      title: "Save corrected result"
    };
  }

  const actions: ResultActions = {
    busyAction,
    isMutating,
    onCancel: () =>
      mutateResult(
        "cancel",
        {
          cancelLabel: "Keep match",
          confirmLabel: "Cancel match",
          danger: true,
          message: `Cancel this match with no points awarded? ${CANNOT_UNDO}`,
          title: "Cancel match"
        },
        () => cancelMatch(season.id, match.id),
        "Match cancelled."
      ),
    onConfirm: (payload) =>
      mutateResult(
        "confirm",
        { confirmLabel: "Confirm result", message: "Confirm this result? It becomes final.", title: "Confirm result" },
        () => confirmMatchResult(season.id, match.id, payload),
        "Result confirmed.",
        undefined,
        payload.seasonDeckId
      ),
    onDispute: (payload) =>
      mutateResult(
        "dispute",
        {
          confirmLabel: "Submit dispute",
          danger: true,
          message: "Dispute this result? A commissioner resolves it.",
          title: "Submit dispute"
        },
        () => disputeMatchResult(season.id, match.id, payload),
        // Past the deadline the server confirms the entry instead (#638).
        (saved) =>
          saved.status === "confirmed"
            ? "The deadline to dispute had passed, so the result was confirmed automatically."
            : "Dispute submitted.",
        undefined,
        payload.seasonDeckId
      ),
    onEdit: (payload, onSaved) =>
      mutateResult(
        "edit",
        {
          confirmLabel: "Save changes",
          message: `Save your changed result: ${wonLine(payload.winnerUserId, payload.playerOneGameWins, payload.playerTwoGameWins)}?`,
          title: "Save changes"
        },
        () => editMatchResult(season.id, match.id, payload),
        "Result updated.",
        onSaved,
        payload.seasonDeckId
      ),
    onForfeit: (winnerUserId, onSaved) =>
      mutateResult(
        "forfeit",
        {
          confirmLabel: "Record forfeit",
          danger: true,
          message: `Record a forfeit win for ${playerNameById(match, winnerUserId)}? ${CANNOT_UNDO}`,
          title: "Record forfeit"
        },
        () => forfeitMatch(season.id, match.id, { winnerUserId }),
        "Forfeit recorded.",
        onSaved
      ),
    onReset: () =>
      mutateResult(
        "reset",
        {
          confirmLabel: "Reset result",
          danger: true,
          message: `Reset this match's result and clear its entries? ${CANNOT_UNDO}`,
          title: "Reset result"
        },
        () => resetMatchResult(season.id, match.id),
        "Result reset."
      ),
    onResolve: (payload, onSaved) =>
      mutateResult(
        payload.submissionId ? `resolve:${payload.submissionId}` : "correct",
        resolveStep(payload),
        () => resolveMatchResult(season.id, match.id, payload),
        "Result resolved.",
        onSaved
      ),
    onSubmit: (payload) =>
      mutateResult(
        "submit",
        {
          confirmLabel: "Submit result",
          message: `Submit this result: ${wonLine(payload.winnerUserId, payload.playerOneGameWins, payload.playerTwoGameWins)}?`,
          title: "Submit result"
        },
        () => submitMatchResult(season.id, match.id, payload),
        "Result submitted.",
        undefined,
        payload.seasonDeckId
      ),
    onWithdraw: (entryVersion) =>
      mutateResult(
        "withdraw",
        {
          // It can be undone, so it isn't styled as dangerous (#738).
          cancelLabel: "Keep it",
          confirmLabel: "Withdraw result",
          message: "Withdraw your result? You can enter it again.",
          title: "Withdraw result"
        },
        () => withdrawMatchResult(season.id, match.id, entryVersion),
        "Result withdrawn."
      ),
    // Cancel in Edit result asks before it drops the changes, as leaving the page does (#738).
    onDropChanges: (drop) =>
      confirmAction({
        cancelLabel: "Stay",
        confirmLabel: "Leave without saving",
        danger: true,
        message: "You have an unsaved result. Leave without saving?",
        run: () => {
          drop();
          return null;
        },
        title: "Leave without saving?"
      })
  };

  const view: MatchView = {
    agreedTime,
    canSeeEntries: isPlayer || canManageResults,
    currentUserId,
    deckLoadError: hasDeckLoadError,
    entry,
    isLoading,
    isPhone,
    isPlayer,
    isResultEntryLocked,
    isResultKnown: hasReadResult,
    lockedReason,
    match,
    result,
    round,
    season
  };
  // Only a player picks a time, or an admin who isn't playing, until a result is entered (#737).
  const isTimeFixed = hasResultEntered(result, entry);
  const isWaitingForPlayer = !match.playerOne || !match.playerTwo;
  const timeForm = agreedTime && !isTimeFixed && !isWaitingForPlayer ? agreedTime : null;
  const hasAgreedTime = Boolean(match.agreedMatchDate || match.agreedMatchTimeAt);
  // A failed read can't tell whether a result fixed the saved time, so it doesn't open for a change; one being typed
  // while the result loads stays (#780).
  const canChangeSavedTime = hasReadResult || isLoading || !hasAgreedTime || Boolean(agreedTime?.isDirty);
  // Typing never sends: a change to a saved time goes out only once a read showed no result fixing it (#780).
  const canSendTime = hasReadResult || !hasAgreedTime;
  const [isChangingTime, setIsChangingTime] = useState(false);
  // Cancel puts the card back in the picker's place, and focus back on its button.
  const changeTimeButton = useRef<HTMLButtonElement>(null);
  const [isTimeCancelled, setIsTimeCancelled] = useState(false);
  useEffect(() => {
    if (isTimeCancelled) {
      changeTimeButton.current?.focus();
      setIsTimeCancelled(false);
    }
  }, [isTimeCancelled]);
  // Read when the agreement changes: a time being typed keeps the form open through a background reload (#735).
  const latestTimeForm = useRef(agreedTime);
  useEffect(() => {
    latestTimeForm.current = agreedTime;
  });
  // A saved time closes the form opened by Change time.
  useEffect(() => {
    if (!latestTimeForm.current?.isDirty) {
      setIsChangingTime(false);
    }
  }, [match.agreedMatchDate, match.agreedMatchTimeAt]);
  // Once a result is entered the time is fixed (#737): a time being typed is dropped, so leaving doesn't warn about it,
  // and a save or clear still to confirm closes unsent (#780).
  useEffect(() => {
    if (isTimeFixed) {
      latestTimeForm.current?.onFixed();
      setIsChangingTime(false);
    }
  }, [isTimeFixed]);
  const others: OtherPlayer[] = [match.playerOne, match.playerTwo].flatMap((player) =>
    player && player.id !== currentUserId ? [{ name: playerName(player), timeZone: timeZones[player.id] }] : []
  );
  // One Match time panel at a time (#795): the picker, or the agreed card in its place until the match starts. An admin
  // picks the time in the card itself, which managers keep until a result fixes the time.
  const isManager = canManageResults && !isPlayer;
  const isCard =
    !isTimeFixed &&
    !isWaitingForPlayer &&
    (isManager ? isResultEntryLocked || hasReadResult : isResultEntryLocked && hasAgreedTime && !isChangingTime);
  const canPickTime = isPlayer ? !hasAgreedTime || isChangingTime : isChangingTime && canChangeSavedTime;
  const picker =
    timeForm && canPickTime ? (
      <MatchTimePicker
        // The agreed card clears the time too, so only a started match's picker does.
        canClear={isPlayer && hasAgreedTime && !isResultEntryLocked}
        canSend={canSendTime}
        form={timeForm}
        match={match}
        onCancel={
          isChangingTime
            ? () => {
                timeForm.onReset();
                setIsChangingTime(false);
                setIsTimeCancelled(true);
              }
            : undefined
        }
        others={others}
        round={round}
      />
    ) : null;
  // A closed picker's message, such as a save that a changed agreement closed unsent, shows in the panel (#780).
  const timeNotice = picker ? null : (agreedTime?.error ?? null);
  // The steps follow a result that has read, and end with a cancelled or forfeited match (#780); a phone's final result
  // needs none (#792).
  const showsSteps =
    isPlayer &&
    !isWaitingForPlayer &&
    hasReadResult &&
    result?.status !== "cancelled" &&
    result?.status !== "forfeit" &&
    !(isPhone && result?.status === "confirmed");

  // What the agreed card says under the time, by who looks (D-214): the two players see each other's zone, managers both,
  // and other members only their own.
  function agreedHints(): Array<{ isTheirs?: boolean; text: string }> {
    const agreedAt = match.agreedMatchTimeAt ? new Date(match.agreedMatchTimeAt) : null;
    const opening =
      hasAgreedTime && isResultEntryLocked ? describeEntryOpening(agreedAt, match.agreedMatchDate ?? "") : "";
    const setterId = match.agreedMatchTimeSetByUserId;
    const setter = setterId && (setterId === currentUserId ? "you" : setByName(match, setterId).replace("An admin", "an admin"));
    const setBy = hasAgreedTime && setter ? `Set by ${setter}` : "";
    if (!isPlayer && !isManager) {
      const notTold = agreedAt ? "Your time. The players' time zones aren't shown to other members." : opening;
      // The band says who set it, except on a phone.
      return [notTold, isPhone ? setBy : ""].filter(Boolean).map((text) => ({ text }));
    }
    const line = (...parts: string[]) => ({ text: parts.filter(Boolean).join(" · ") });
    if (isManager) {
      return [line(describeZones(others, zonesMoment(match, round))), line(setBy, opening)].filter(({ text }) => text);
    }
    const [opponent] = others;
    if (agreedAt && opponent.timeZone === null) {
      return [line(`${opponent.name} hasn't set a time zone`, setBy)];
    }
    if (agreedAt && opponent.timeZone && isSupportedTimeZone(opponent.timeZone)) {
      const [theirs] = othersTimes(agreedAt, others, { withZone: true });
      return theirs
        ? [{ isTheirs: true, text: `That's ${theirs}` }, line(setBy, opening)]
        : [line(`Same time zone as ${opponent.name}`, setBy)];
    }
    return [line(setBy, opening)];
  }

  const resultPanel = (
    <ResultPanel
      actions={actions}
      error={error ?? loadError}
      hasLoadError={loadError !== null && error === null}
      onOpenDeck={openSubmittedDeck}
      onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
      onRetryDecks={() => setDeckChanges((count) => count + 1)}
      reportDirty={reportDirty}
      seasonDecks={seasonDecks}
      view={view}
    />
  );
  const timePanel = isCard ? (
    <AgreedTimeCard
      canSend={canSendTime}
      changeRef={changeTimeButton}
      form={canChangeSavedTime ? timeForm : null}
      hints={agreedHints()}
      inCatchUp={season.inCatchUp}
      match={match}
      notice={timeNotice}
      onChange={() => setIsChangingTime(true)}
      picker={isManager ? picker : null}
      round={round}
    />
  ) : (
    <MatchTimeCard
      canChange={isPlayer && timeForm !== null && hasAgreedTime && !isChangingTime && canChangeSavedTime}
      changeRef={changeTimeButton}
      isFixed={isTimeFixed}
      // A phone's band has no room for the week once a time is agreed, so a manager who plays keeps its end here.
      isManaged={canManageResults && !(isPhone && isPlayer)}
      isPhone={isPhone}
      isWaitingForPlayer={isWaitingForPlayer}
      match={match}
      notice={timeNotice}
      onChange={() => setIsChangingTime(true)}
      opponent={isPlayer ? others[0] : undefined}
      result={result}
      round={round}
    />
  );
  const isPlayersCard = isPlayer && isCard;
  const sideCards = (
    <>
      {isPlayersCard ? null : timePanel}
      {/* The Commissioner view ends with the match time, as its mockup; a final result keeps its decks in reach (#792). */}
      {canManageResults && result?.status !== "confirmed" ? null : <DecksCard onOpenDeck={openSubmittedDeck} view={view} />}
      {canManageResults || isFinalResult(result) ? null : <HowResultsWork />}
    </>
  );

  return (
    <>
      <MatchBand backLink={backLink} playerNotes={playerNotes} round={round} slotNames={slotNames} view={view} />
      {showsSteps ? <MatchSteps view={view} /> : null}
      <div className="psl-match-grid">
        <div className="psl-match-column">
          {isPlayer && picker ? (
            <AgreeTimeCard inCatchUp={season.inCatchUp} isPhone={isPhone} opponentName={others[0].name} round={round}>
              {picker}
            </AgreeTimeCard>
          ) : isPlayersCard ? (
            timePanel
          ) : null}
          {resultPanel}
          {canManageResults ? sideCards : null}
        </div>
        <div className="psl-match-column">
          {canManageResults ? (
            <CommissionerPanel
              actions={actions}
              reportDirty={reportDirty}
              view={view}
              viewerName={session.status === "authenticated" ? playerName(session.user) : null}
            />
          ) : (
            sideCards
          )}
        </div>
      </div>
      {openDeck && shownDeck ? (
        <SubmittedDeckModal
          deck={shownDeck}
          minimumCardCount={season.deckMinimumSize}
          onClose={closeDeck}
          playerName={openDeck.playerName}
          windowBlocked={openDeck.windowBlocked}
        />
      ) : null}
    </>
  );
}

// What the match's parts read: the match and its result, and who is looking.
interface MatchView {
  agreedTime: AgreedTimeForm | null;
  // The server shows this viewer every pending entry: a player or a manager.
  canSeeEntries: boolean;
  currentUserId: string | null;
  deckLoadError: boolean;
  entry: ResultSubmission | undefined;
  isLoading: boolean;
  // Phones show less of the page than wider screens, as their mockup (#792).
  isPhone: boolean;
  isPlayer: boolean;
  isResultEntryLocked: boolean;
  // A read succeeded, so result is the match's result; until then it is unknown, even when null (#780).
  isResultKnown: boolean;
  lockedReason: string | null;
  match: ScheduleMatch;
  result: MatchResult | null;
  round: MatchRound;
  season: SeasonDetail;
}

interface ResultActions {
  busyAction: string | null;
  isMutating: boolean;
  onCancel: () => void;
  onConfirm: (payload: AnswerMatchResultPayload) => void;
  onDispute: (payload: DisputeMatchResultPayload) => void;
  onDropChanges: (drop: () => void) => void;
  onEdit: (payload: Required<EditMatchResultPayload>, onSaved: () => void) => void;
  onForfeit: (winnerUserId: string, onSaved: () => void) => void;
  onReset: () => void;
  onResolve: (payload: ResolveMatchResultPayload, onSaved?: () => void) => void;
  onSubmit: (payload: ResultScorePayload) => void;
  onWithdraw: (entryVersion: string) => void;
}

// A button that says it runs while its action does (#738).
function ActionButton({
  busyLabel,
  children,
  className = "button",
  disabled,
  describedBy,
  icon,
  isBusy,
  onClick,
  type = "button"
}: {
  busyLabel: string;
  children: string;
  className?: string;
  describedBy?: string;
  disabled: boolean;
  icon?: ReactNode;
  isBusy: boolean;
  onClick?: () => void;
  type?: "button" | "submit";
}) {
  return (
    <button aria-describedby={describedBy} className={className} disabled={disabled} onClick={onClick} type={type}>
      {icon}
      <span>{isBusy ? busyLabel : children}</span>
    </button>
  );
}

type ChipTone = "is-done" | "is-wait" | "is-bad" | "";

// The band's status chip (#649): the result's state, or for the players what comes next.
function matchChip(view: MatchView): [string, ChipTone] | null {
  const { currentUserId, entry, isPlayer, isResultKnown, match, result } = view;
  if (!match.playerOne || !match.playerTwo) {
    return ["Waiting for a player", ""];
  }
  if (!isResultKnown) {
    return null;
  }
  switch (result?.status) {
    case "cancelled":
      return ["Cancelled", ""];
    case "forfeit":
      return ["Forfeit", "is-wait"];
    case "confirmed":
      return ["Final", "is-done"];
    case "disputed":
      return ["Disputed", "is-bad"];
  }
  if (entry && isPlayer && entry.userId !== currentUserId) {
    return ["Your answer", "is-wait"];
  }
  if (!entry && !hasHiddenEntry(view) && !match.agreedMatchDate && !match.agreedMatchTimeAt) {
    return ["Time not set", "is-wait"];
  }
  return ["Waiting for a result", "is-wait"];
}

// The agreed day, "Tue, Dec 15", or the day and the time, "Tue, Dec 15, 8:00 PM", without the zone (#792).
function agreedMoment(match: ScheduleMatch, parts: "day" | "dayTime"): string | null {
  if (match.agreedMatchTimeAt) {
    return formatMatchMoment(match.agreedMatchTimeAt, parts);
  }
  return match.agreedMatchDate ? formatMatchDate(match.agreedMatchDate) : null;
}

// A phone fits about 10 letters of a word beside the score and 13 in the smaller size; with a longer word the players
// stand one above the other, so no name breaks in the middle of a word (#792).
function faceoffFit(names: string[]): "" | " is-stacked" | " is-tight" {
  const longest = Math.max(...names.flatMap((name) => name.split(/\s+/)).map((word) => word.length));
  return longest > 13 ? " is-stacked" : longest > 10 ? " is-tight" : "";
}

function MatchBand({
  backLink,
  playerNotes,
  round,
  slotNames,
  view
}: {
  backLink: { label: string; to: string };
  playerNotes: Record<string, string[]>;
  round: MatchRound;
  slotNames: SlotNames;
  view: MatchView;
}) {
  const { currentUserId, isPhone, match, result, season } = view;
  const chip = matchChip(view);
  const hasScore =
    (result?.status === "confirmed" || result?.status === "forfeit") &&
    result.winnerUserId !== null &&
    result.playerOneGameWins !== null &&
    result.playerTwoGameWins !== null;
  const winnerId = hasScore ? result.winnerUserId : null;
  const isPlayed = hasScore || result?.status === "disputed";
  const agreed = formatAgreedMatchTime(match);
  const setBy = match.agreedMatchTimeSetByUserId ? setByName(match, match.agreedMatchTimeSetByUserId) : null;
  const names = {
    playerOne: match.playerOne ? playerName(match.playerOne) : (slotNames.playerOne?.name ?? "To be decided"),
    playerTwo: match.playerTwo ? playerName(match.playerTwo) : (slotNames.playerTwo?.name ?? "To be decided")
  };
  const status = chip ? (
    <span className={`psl-season-status ${chip[1]}`}>
      {/* The final result's chip carries the mockups' check (#790), and a disputed one their flag (#792). */}
      {chip[1] === "is-done" ? <CheckCircle2 aria-hidden="true" size={16} /> : null}
      {chip[1] === "is-bad" ? <Flag aria-hidden="true" size={16} /> : null}
      {chip[0]}
    </span>
  ) : null;

  function side(slot: "playerOne" | "playerTwo") {
    const isRight = slot === "playerTwo";
    const player = match[slot];
    const name = names[slot];
    const isYou = player !== null && player.id === currentUserId;
    const standing = (player ? playerNotes[player.id] : undefined) ?? [];
    const note = player
      ? [...(isYou ? ["You"] : []), ...standing.slice(0, isPhone ? 1 : undefined)].join(" · ")
      : slotNames[slot]?.round;
    const outcome = winnerId === null || player === null ? "" : player.id === winnerId ? " is-winner" : " is-loser";
    return (
      <div className={`psl-match-player${isRight ? " is-right" : ""}${outcome}`}>
        <PlayerAvatar className="psl-match-avatar" name={player ? name : "?"} src={player?.avatarUrl ?? null} />
        <div className="psl-match-player-name">
          {outcome === " is-winner" ? <span className="psl-match-winner-tag">WINNER</span> : null}
          <b>{name}</b>
          {note ? <small>{note}</small> : null}
        </div>
      </div>
    );
  }

  return (
    // The page's h2 names the band, so the title stays in place from loading to loaded (#687).
    <section aria-labelledby="match-band-heading" className="box psl-match-band">
      <div className="psl-match-crumb">
        <Link className="psl-match-back" state={{ seasonName: season.name }} to={backLink.to}>
          <span aria-hidden="true">‹ </span>
          {backLink.label}
        </Link>
        {isPhone ? null : (
          <>
            <span aria-hidden="true">·</span>
            <span>Match</span>
          </>
        )}
      </div>
      <div className={`psl-match-faceoff${faceoffFit(Object.values(names))}`}>
        {side("playerOne")}
        <div className="psl-match-mid">
          {hasScore ? (
            <span className="psl-match-score">
              {winnerFirstScore(result.winnerUserId, match.playerTwo?.id, result.playerOneGameWins, result.playerTwoGameWins)}
            </span>
          ) : (
            <span className="psl-match-vs">VS</span>
          )}
          {isPhone && !hasScore ? null : status}
        </div>
        {side("playerTwo")}
      </div>
      {isPhone ? (
        // One line for the week and the match time, with the status beside it until there is a score.
        <div className="psl-match-meta">
          <span>
            <b>{round.label}</b>
            {agreed ? ` · ${isPlayed ? `played ${agreedMoment(match, "day")}` : agreed}` : round.dates ? ` · ${round.dates}` : null}
          </span>
          {match.isMainTable ? <span className="psl-season-status">Main table</span> : null}
          {hasScore ? null : status}
        </div>
      ) : (
        <div className="psl-match-meta">
          <span className="psl-match-meta-item">
            <CalendarDays aria-hidden="true" size={16} />
            <span>
              <b>{round.label}</b>
              {round.dates ? ` · ${round.dates}` : null}
            </span>
          </span>
          {match.playerOne && match.playerTwo ? (
            <span className="psl-match-meta-item">
              <Clock aria-hidden="true" size={16} />
              {isPlayed && agreed ? (
                <span>
                  Played <b>{agreed}</b>
                </span>
              ) : (
                <span>
                  Agreed time: <b>{agreed ?? "not set"}</b>
                  {agreed && setBy ? ` · set by ${setBy}` : null}
                </span>
              )}
            </span>
          ) : null}
          {match.isMainTable ? <span className="psl-season-status">Main table</span> : null}
          <span className="psl-match-meta-season">{season.name}</span>
        </div>
      )}
    </section>
  );
}

// The players' steps (#733): agree a time, play, enter the result, the other player confirms.
function MatchSteps({ view }: { view: MatchView }) {
  const { currentUserId, entry, isResultEntryLocked, match, result, round } = view;
  const agreed = agreedMoment(match, "dayTime");
  const hasStarted = !isResultEntryLocked;
  const isFinal = result?.status === "confirmed";
  const isDisputed = result?.status === "disputed";
  const isEntered = entry !== undefined || isFinal || isDisputed;
  const entrant = entry ?? result?.submissions.find((submission) => submission.kind === "entry");
  const viewerOpponent = match.playerOne?.id === currentUserId ? match.playerTwo : match.playerOne;
  // Whoever didn't enter the result confirms it.
  const confirmerId = entrant
    ? entrant.userId === match.playerOne?.id
      ? match.playerTwo?.id
      : match.playerOne?.id
    : viewerOpponent?.id;
  const confirmation = result?.submissions.find((submission) => submission.kind === "confirm");
  const confirmer = confirmerId === currentUserId ? "You" : confirmerId ? playerNameById(match, confirmerId) : "They";
  const settledAt = confirmation?.submittedAt ?? result?.resolvedAt ?? null;

  const steps: Array<{ long: string; note: string; short: string; state: "done" | "now" | "bad" | "" }> = [
    { long: "Agree a time", note: agreed ?? "Not set yet", short: "Time", state: agreed ? "done" : "now" },
    {
      long: "Play",
      note: isFinal && agreed
        ? (agreedMoment(match, "day") ?? "")
        : hasStarted
          ? match.agreedMatchTimeAt
            ? `Started ${formatMatchMoment(match.agreedMatchTimeAt, "time")}`
            : "Started"
          : agreed
            ? "At the agreed time"
            : `Any day in ${round.label}`,
      short: "Play",
      state: hasStarted ? "done" : agreed ? "now" : ""
    },
    {
      long: "Enter the result",
      note: entrant
        ? `${playerNameById(match, entrant.userId)} entered it`
        : hasStarted
          ? "Either of you"
          : "Opens at the match time",
      short: "Result",
      state: isEntered || isFinal ? "done" : hasStarted ? "now" : ""
    },
    isFinal
      ? {
          long: confirmation ? `${playerNameById(match, confirmation.userId)} confirmed` : "Confirmed",
          note: settledAt ? formatMatchMoment(settledAt, "day") : "Final",
          short: "Confirm",
          state: "done"
        }
      : isDisputed
        ? { long: "Disputed", note: "A commissioner decides", short: "Confirm", state: "bad" }
        : {
            long: `${confirmer} ${confirmer === "You" ? "confirm" : "confirms"}`,
            note: confirmer === "You" ? "Or dispute it" : "Or disputes it",
            short: "Confirm",
            state: entry ? "now" : ""
          }
  ];

  return (
    <ol aria-label="Steps" className="psl-match-steps">
      {steps.map((step, index) => (
        <li
          aria-current={step.state === "now" ? "step" : undefined}
          className={step.state ? `is-${step.state}` : undefined}
          key={step.short}
        >
          <i aria-hidden="true">{step.state === "done" ? "✓" : index + 1}</i>
          <span>
            <b>
              <ShortOnPhones short={step.short}>{step.long}</ShortOnPhones>
            </b>
            <small>{step.note}</small>
          </span>
        </li>
      ))}
    </ol>
  );
}

// The next step's panel around a player's time picker.
function AgreeTimeCard({
  children,
  inCatchUp,
  isPhone,
  opponentName,
  round
}: {
  children: ReactNode;
  // The server notifies nobody of a time set while the season catches up.
  inCatchUp: boolean;
  isPhone: boolean;
  opponentName: string;
  round: MatchRound;
}) {
  return (
    <section aria-labelledby="match-agree-heading" className="box psl-match-panel is-next is-picking">
      <div className="psl-match-panel-head">
        <Clock aria-hidden="true" size={16} />
        <h2 className="psl-season-panel-title" id="match-agree-heading">
          Agree a time with {opponentName}
        </h2>
      </div>
      <p className="psl-match-lead">
        {isPhone ? (
          "Result entry opens at the time you agree. Pick a day, then a time."
        ) : (
          <>
            Result entry opens at the time you agree, so <b>set it first</b>. Pick a day in {round.label}, then a time or{" "}
            <b>Just the day</b>.
          </>
        )}
      </p>
      <div className="psl-match-body">{children}</div>
      <p className="psl-match-foot psl-match-hint">
        {`Only you and ${opponentName} can set it. Either of you can change or clear it until a result is entered${
          inCatchUp ? "" : `; ${opponentName} gets a notification`
        }.`}
      </p>
    </section>
  );
}

function ResultPanel({
  actions,
  error,
  hasLoadError,
  onOpenDeck,
  onRetry,
  onRetryDecks,
  reportDirty,
  seasonDecks,
  view
}: {
  actions: ResultActions;
  error: string | null;
  hasLoadError: boolean;
  onOpenDeck: OpenDeck;
  onRetry: () => void;
  onRetryDecks: () => void;
  reportDirty: ReportDirty;
  seasonDecks: ShownDecks | null;
  view: MatchView;
}) {
  const { currentUserId, entry, isLoading, isPlayer, isResultEntryLocked, isResultKnown, lockedReason, match, result } =
    view;
  const isWaitingForPlayer = !match.playerOne || !match.playerTwo;
  // A match player acts on the result once the match time has passed and nothing locks it (#498, #736).
  const canAct = isPlayer && !isResultEntryLocked && !lockedReason && match.status === "scheduled";
  const isOpen = result === null || result.status === "pending";
  const canEnter = canAct && isResultKnown && isOpen && !entry;
  const isAnswerer = canAct && entry !== undefined && entry.userId !== currentUserId;
  const isAuthor = canAct && entry !== undefined && entry.userId === currentUserId;
  // The entry whose Edit or Dispute form is open. The panel marked as the next step waits for this player's answer or
  // shows what they entered, and the form takes its place (#792).
  const [openFormFor, setOpenFormFor] = useState<string | null>(null);
  const isFormOpen = entry !== undefined && openFormFor === entry.id;
  const setIsFormOpen = (isOpenNow: boolean) => setOpenFormFor(isOpenNow && entry ? entry.id : null);
  const isNext = canEnter || ((isAnswerer || isAuthor) && !isFormOpen);
  const title = canEnter
    ? "Enter the result"
    : isAnswerer && entry
      ? `${playerNameById(match, entry.userId)} entered the result`
      : result?.status === "confirmed"
        ? "How it was decided"
        : "Result";
  const tag = isResultKnown ? resultTag(result, entry !== undefined || hasHiddenEntry(view)) : null;
  const deckWarning = view.deckLoadError && !(isAnswerer && isFormOpen) ? (
    <p className="psl-match-inline is-error">
      <AlertCircle aria-hidden="true" size={16} />
      <span>
        {isAnswerer
          ? "We couldn't load your season decks. You can still confirm without one."
          : "We couldn't load your season decks. You can still submit without one."}
      </span>
      <button className="psl-match-link" onClick={onRetryDecks} type="button">
        Try again
      </button>
    </p>
  ) : null;

  let body: ReactNode;
  if (!isResultKnown) {
    // Loading lines, or nothing beside the load error and Try again.
    body = isLoading ? (
      <div aria-hidden="true" className="psl-match-body">
        <span className="psl-skeleton" />
      </div>
    ) : null;
  } else if (isWaitingForPlayer) {
    body = <LockNote title="Result entry opens once both players are known">This playoff match is still waiting for a player.</LockNote>;
  } else if (isAuthor && entry && result) {
    body = (
      <OwnEntry
        actions={actions}
        autoConfirmAt={result.autoConfirmAt}
        deckWarning={deckWarning}
        entry={entry}
        isEditing={isFormOpen}
        match={match}
        onEditingChange={setIsFormOpen}
        onOpenDeck={onOpenDeck}
        reportDirty={reportDirty}
        season={view.season}
        seasonDecks={seasonDecks}
      />
    );
  } else if (isAnswerer && entry && result) {
    body = (
      <EntryAnswer
        actions={actions}
        autoConfirmAt={result.autoConfirmAt}
        deckWarning={deckWarning}
        entry={entry}
        isDisputing={isFormOpen}
        isPhone={view.isPhone}
        match={match}
        onDisputingChange={setIsFormOpen}
        reportDirty={reportDirty}
        season={view.season}
        seasonDecks={seasonDecks}
      />
    );
  } else if (canEnter) {
    body = (
      <>
        <p className="psl-match-lead psl-text-long">
          Either player can enter it. {opponentName(match, currentUserId ?? "")} then confirms it, or disputes it and a
          commissioner decides.
        </p>
        {deckWarning}
        <ResultSubmissionForm
          actions={actions}
          currentUserId={currentUserId}
          match={match}
          onSubmit={actions.onSubmit}
          reportDirty={reportDirty}
          season={view.season}
          seasonDecks={seasonDecks}
        />
      </>
    );
  } else {
    body = <ResultSummary onOpenDeck={onOpenDeck} view={view} />;
  }

  return (
    <section
      aria-labelledby={MATCH_RESULT_HEADING_ID}
      className={`box psl-match-panel${isNext ? " is-next" : ""}`}
    >
      <div className="psl-match-panel-head">
        {canEnter ? <Flag aria-hidden="true" size={16} /> : null}
        <h2 className="psl-season-panel-title" id={MATCH_RESULT_HEADING_ID} tabIndex={-1}>
          {title}
        </h2>
        {/* The next step's title already says what its tag would, so only screen readers get the tag (#792). */}
        {tag ? <span className={`psl-season-status ${tag[1]}${isNext ? " is-sr-only" : ""}`}>{tag[0]}</span> : null}
      </div>
      {error ? (
        <div className="psl-match-inline is-error">
          <AlertCircle aria-hidden="true" size={16} />
          <span>{error}</span>
          {hasLoadError ? (
            <button className="button is-small" onClick={onRetry} type="button">
              Try again
            </button>
          ) : null}
        </div>
      ) : null}
      {body}
      {lockedReason ? <LockNote title="This result can't change">{lockedReason}</LockNote> : null}
    </section>
  );
}

// The Result panel's tag: the result's state, with no tag until it has loaded (#734).
function resultTag(result: MatchResult | null, isEntered: boolean): [string, ChipTone] {
  switch (result?.status) {
    case "cancelled":
      return ["Cancelled", ""];
    case "forfeit":
      return ["Forfeit", "is-wait"];
    case "confirmed":
      return ["Final", "is-done"];
    case "disputed":
      return ["Disputed", "is-bad"];
  }
  return isEntered ? ["Entered", "is-wait"] : ["Not entered", ""];
}

// A pending entry this viewer can't see (#494): the schedule still says one is waiting, with no who or what (#780).
// Players and managers see every pending entry, so for them none means none, even under an older schedule (#780 R8).
function hasHiddenEntry({ canSeeEntries, match, result }: MatchView): boolean {
  return !canSeeEntries && result?.status === "pending" && match.resultSummary?.status === "entered";
}

function LockNote({ children, title }: { children: ReactNode; title: string }) {
  return (
    <div className="psl-match-lock">
      <Lock aria-hidden="true" size={16} />
      <span>
        <b>{title}</b>
        <span>{children}</span>
      </span>
    </div>
  );
}

// The result as it stands, for anyone who has nothing to do on it now.
function ResultSummary({ onOpenDeck, view }: { onOpenDeck: OpenDeck; view: MatchView }) {
  const { agreedTime, currentUserId, entry, isPlayer, lockedReason, match, result, season } = view;
  const isManager = canManageSeasonResultsFor(view);

  if (result?.status === "cancelled") {
    return (
      <div className="psl-match-body">
        <div className="psl-match-entry">
          <span className="psl-match-entry-who">Cancelled</span>
          <span className="psl-match-entry-result is-small">This match was cancelled with no points awarded.</span>
        </div>
      </div>
    );
  }

  if (result?.status === "forfeit") {
    const winner = result.winnerUserId ? playerNameById(match, result.winnerUserId) : "Nobody";
    return (
      <div className="psl-match-body">
        <div className="psl-match-entry is-final">
          <span className="psl-match-entry-who">Forfeit</span>
          <span className="psl-match-entry-result">{winner} wins by forfeit</span>
          <span className="psl-match-entry-who">Recorded as a 2–0 win. No decks for a forfeit.</span>
        </div>
      </div>
    );
  }

  if (result?.status === "confirmed") {
    return <DecisionTrail isPhone={view.isPhone} match={match} result={result} />;
  }

  if (result?.status === "disputed") {
    return (
      <div className="psl-match-body">
        <div className="psl-match-duo">
          {result.submissions.map((submission) => (
            <EntryCard
              currentUserId={currentUserId}
              key={submission.id}
              match={match}
              onOpenDeck={onOpenDeck}
              submission={submission}
              time={formatMatchMoment(submission.submittedAt, isManager ? "dayTime" : "weekdayTime")}
            />
          ))}
        </div>
        {isManager ? (
          <p className="psl-match-hint">Commissioners see both decks during a dispute; players see them once it's final.</p>
        ) : null}
        {lockedReason ? null : (
          <p className="psl-match-inline is-info">
            <ShieldCheck aria-hidden="true" size={16} />
            <span>
              <b>A commissioner will decide.</b>
              {isPlayer
                ? // Catch-up settles regular matches silently; playoff results always notify.
                  view.season.inCatchUp && !view.round.isPlayoff
                  ? " Nothing to do for now."
                  : " You'll get a notification when it's settled; nothing to do for now."
                : null}
            </span>
          </p>
        )}
      </div>
    );
  }

  if (entry && result) {
    // A manager, or a player before the match time or on a locked result, sees the entry waiting for its answer.
    return (
      <div className="psl-match-body">
        <EntryCard currentUserId={currentUserId} match={match} onOpenDeck={onOpenDeck} submission={entry} />
        {lockedReason ? null : (
          <WaitingLead autoConfirmAt={result.autoConfirmAt} confirmer={opponentName(match, entry.userId)} />
        )}
      </div>
    );
  }

  // A member who isn't playing doesn't see the entry, only that there is one (#494, #734).
  if (hasHiddenEntry(view)) {
    return (
      <div className="psl-match-body">
        <div className="psl-match-entry">
          <span className="psl-match-entry-who">
            <Clock aria-hidden="true" size={16} />
            Result entered
          </span>
          <span className="psl-match-entry-result is-small">Waiting for the other player to confirm</span>
          <span className="psl-match-entry-who">The score shows once it's confirmed.</span>
        </div>
      </div>
    );
  }

  if (isPlayer && !lockedReason && view.isResultEntryLocked) {
    const start = agreedMatchStart(match);
    return (
      <LockNote title="Result entry opens at the match time">
        {start
          ? `It opens on ${formatAgreedMatchTime(match)}.`
          : agreedTime
            ? "Set a match time above first."
            : "A match time comes first."}{" "}
        Once the match starts, either of you enters the result here, with the deck you played, and the other confirms or
        disputes it.
      </LockNote>
    );
  }

  return lockedReason ? null : (
    <div className="psl-match-body">
      <p className="psl-match-lead is-flush">
        {season.status === "archived" ? "No result was entered." : "No result entered yet."}
      </p>
    </div>
  );
}

// Whom the entry waits for, and when it confirms without them.
function WaitingLead({ autoConfirmAt, confirmer }: { autoConfirmAt: string | null; confirmer: string }) {
  return (
    <p className="psl-match-lead is-flush">
      Waiting for <b>{confirmer}</b> to confirm.
      {autoConfirmAt ? (
        <>
          {" "}
          It confirms on its own on <b>{formatMatchTime(autoConfirmAt)}</b> unless {confirmer} disputes it.
        </>
      ) : null}
    </p>
  );
}

// "How it was decided" (#692, #733): who entered what, who answered, and how it became final, each with its time. A
// result its player confirmed has full times; the others' are shorter, and so is a phone's whole trail (#792).
function DecisionTrail({ isPhone, match, result }: { isPhone: boolean; match: ScheduleMatch; result: MatchResult }) {
  const entry = result.submissions.find((submission) => submission.kind === "entry");
  const isSettled = result.resolutionSource === "submission_chosen" || result.resolutionSource === "corrected";
  const timeText = (value: string) =>
    isPhone
      ? formatMatchMoment(value, "weekdayTime").replace(",", "")
      : isSettled
        ? formatMatchMoment(value, "weekdayTime")
        : result.resolutionSource === "deadline_confirm"
          ? formatMatchMoment(value, "dayTime")
          : formatMatchTime(value);
  const lines: Array<{ key: string; text: ReactNode; time: string | null; tone: "" | "is-good" | "is-bad" | "is-note" }> = [];
  for (const submission of result.submissions) {
    const name = playerNameById(match, submission.userId);
    if (submission.kind === "entry") {
      lines.push({
        key: submission.id,
        text: (
          <>
            <b>{name}</b> entered{" "}
            {/* The band shows who won, so a phone names only a winner the result didn't keep. */}
            {isPhone && formatEntryOutcome(match, submission) === finalOutcome(match, result) ? (
              submissionScore(match, submission)?.score
            ) : (
              <b>{formatEntryOutcome(match, submission)}</b>
            )}
          </>
        ),
        time: submission.submittedAt,
        tone: ""
      });
    } else {
      lines.push({
        key: submission.id,
        text: (
          <>
            <b>{name}</b> {submission.kind === "confirm" ? "confirmed" : "disputed"}
            {isPhone ? null : " it"}
          </>
        ),
        time: submission.submittedAt,
        tone: submission.kind === "confirm" ? "is-good" : "is-bad"
      });
    }
    if (submission.note) {
      lines.push({ key: `${submission.id}:note`, text: submission.note, time: null, tone: "is-note" });
    }
  }
  if (result.resolutionSource === "deadline_confirm") {
    lines.push({
      key: "resolution",
      text: `Confirmed automatically: ${entry ? opponentName(match, entry.userId) : "the other player"} didn't answer`,
      time: result.resolvedAt,
      tone: "is-good"
    });
  } else if (isSettled) {
    lines.push({
      key: "resolution",
      text: (
        <>
          A commissioner settled it: <b>{finalOutcome(match, result)}</b>
        </>
      ),
      time: result.resolvedAt,
      tone: "is-good"
    });
  } else if (lines.length === 0) {
    lines.push({ key: "final", text: <b>{finalOutcome(match, result)}</b>, time: null, tone: "is-good" });
  }

  return (
    <ul aria-label="How it was decided" className="psl-match-trail">
      {lines.map((line) => (
        <li className={line.tone || undefined} key={line.key}>
          <span aria-hidden="true" className="psl-match-dot" />
          <span>{line.text}</span>
          {line.time ? <small>{timeText(line.time)}</small> : null}
        </li>
      ))}
    </ul>
  );
}

function EntryCard({
  currentUserId,
  match,
  onOpenDeck,
  submission,
  time = formatMatchTime(submission.submittedAt)
}: {
  currentUserId: string | null;
  match: ScheduleMatch;
  onOpenDeck: OpenDeck;
  submission: ResultSubmission;
  time?: string;
}) {
  const who = submission.userId === currentUserId ? "You" : playerNameById(match, submission.userId);
  const verb = submission.kind === "entry" ? "entered" : submission.kind === "confirm" ? "confirmed" : "disputed";
  const isDispute = submission.kind === "dispute";
  return (
    <div className={`psl-match-entry${isDispute ? " is-disputed" : ""}`}>
      <span className="psl-match-entry-who">
        {isDispute ? <Flag aria-hidden="true" size={16} /> : <CheckCircle2 aria-hidden="true" size={16} />}
        {`${who} ${verb} · ${time}`}
      </span>
      <span className="psl-match-entry-result">
        {submission.kind === "confirm" ? "Confirmed" : formatEntryOutcome(match, submission)}
      </span>
      {submission.note ? <span className="psl-match-entry-note">{submission.note}</span> : null}
      {submission.submittedDeck ? (
        <span className="psl-match-entry-who">
          Deck: <DeckLink onOpenDeck={onOpenDeck} submission={submission} />
        </span>
      ) : null}
    </div>
  );
}

function DeckLink({ onOpenDeck, submission }: { onOpenDeck: OpenDeck; submission: ResultSubmission }) {
  const deck = submission.submittedDeck;
  if (!deck) {
    return null;
  }
  return (
    <>
      <button className="psl-result-deck-link" onClick={(event) => onOpenDeck(event, submission)} type="button">
        {deck.seasonDeckName}
      </button>
      <ResultDeckCurrentName currentName={deck.currentDeckName} name={deck.seasonDeckName} prefix="now " />
    </>
  );
}

function OwnEntry({
  actions,
  autoConfirmAt,
  deckWarning,
  entry,
  isEditing,
  match,
  onEditingChange,
  onOpenDeck,
  reportDirty,
  season,
  seasonDecks
}: {
  actions: ResultActions;
  autoConfirmAt: string | null;
  deckWarning: ReactNode;
  entry: ResultSubmission;
  isEditing: boolean;
  match: ScheduleMatch;
  onEditingChange: (isEditing: boolean) => void;
  onOpenDeck: OpenDeck;
  reportDirty: ReportDirty;
  season: SeasonDetail;
  seasonDecks: ShownDecks | null;
}) {
  // Both name the entry as this player saw it, so a newer one from another tab is never overwritten (#811).
  const entryVersion = entry.updatedAt;
  if (isEditing) {
    return (
      <>
        {deckWarning}
        {/* The editor and its edits stay through the confirm step's Cancel or an error; a saved edit closes it.
            A refresh replaces the entry only while the editor holds no edits, and the key then starts the editor
            again from the entry as it is now, so a save never sends the version it replaced (#735). */}
        <ResultSubmissionForm
          actions={actions}
          currentUserId={entry.userId}
          entry={entry}
          key={`${entry.id}:${entry.updatedAt}`}
          match={match}
          onCancel={() => onEditingChange(false)}
          onSubmit={(payload) => actions.onEdit({ ...payload, entryVersion }, () => onEditingChange(false))}
          reportDirty={reportDirty}
          season={season}
          seasonDecks={seasonDecks}
        />
      </>
    );
  }

  return (
    <>
      <div className="psl-match-body">
        <EntryCard currentUserId={entry.userId} match={match} onOpenDeck={onOpenDeck} submission={entry} />
        <WaitingLead autoConfirmAt={autoConfirmAt} confirmer={opponentName(match, entry.userId)} />
      </div>
      <div className="psl-match-actions psl-match-foot">
        <ActionButton
          busyLabel="Editing"
          disabled={actions.isMutating}
          icon={<Pencil aria-hidden="true" size={17} />}
          isBusy={false}
          onClick={() => onEditingChange(true)}
        >
          Edit result
        </ActionButton>
        <ActionButton
          busyLabel="Withdrawing"
          disabled={actions.isMutating}
          icon={<Undo2 aria-hidden="true" size={17} />}
          isBusy={actions.busyAction === "withdraw"}
          onClick={() => actions.onWithdraw(entryVersion)}
        >
          Withdraw
        </ActionButton>
        <span className="psl-match-hint">Withdraw removes your entry; you can enter it again.</span>
      </div>
    </>
  );
}

function EntryAnswer({
  actions,
  autoConfirmAt,
  deckWarning,
  entry,
  isDisputing,
  isPhone,
  match,
  onDisputingChange,
  reportDirty,
  season,
  seasonDecks
}: {
  actions: ResultActions;
  autoConfirmAt: string | null;
  deckWarning: ReactNode;
  entry: ResultSubmission;
  isDisputing: boolean;
  isPhone: boolean;
  match: ScheduleMatch;
  onDisputingChange: (isDisputing: boolean) => void;
  reportDirty: ReportDirty;
  season: SeasonDetail;
  seasonDecks: ShownDecks | null;
}) {
  const [chosenDeckId, setSeasonDeckId] = useState("");
  const seasonDeckId = listedDeckId(chosenDeckId, seasonDecks);
  const [note, setNote] = useState("");
  const noteId = useId();
  // A chosen deck, or a dispute note while disputing, is an unsaved answer.
  useReportDirty(reportDirty, "answer", seasonDeckId !== "" || (isDisputing && note.trim() !== ""));
  // The answer names the entry as this player saw it, so an edit or withdrawal since is refused.
  const answer = { entryVersion: entry.updatedAt, seasonDeckId: seasonDeckId || null };
  const deadline = autoConfirmAt ? formatMatchTime(autoConfirmAt) : null;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        actions.onDispute({ ...answer, note: note.trim() || null });
      }}
    >
      <div className="psl-match-body">
        <div className="psl-match-entry">
          {/* A phone's title names who entered it already. */}
          {isPhone ? null : (
            <span className="psl-match-entry-who">
              {isDisputing ? null : <Flag aria-hidden="true" size={16} />}
              {`${playerNameById(match, entry.userId)} entered`}
              {isDisputing ? null : ` · ${formatMatchTime(entry.submittedAt)}`}
            </span>
          )}
          <span className="psl-match-entry-result">{formatEntryOutcome(match, entry)}</span>
          {entry.note && !isDisputing ? <span className="psl-match-entry-note">{entry.note}</span> : null}
        </div>
        {isDisputing ? null : (
          <>
            <p className="psl-match-lead is-flush">
              {isPhone ? (
                "Confirm it, or dispute it and a commissioner decides."
              ) : (
                <>
                  Is this right? <b>Confirm</b> it, or <b>dispute</b> it and a commissioner decides.
                </>
              )}
              {deadline ? (
                <>
                  {isPhone ? " It confirms" : " If you do nothing it confirms"} on its own on <b>{deadline}</b>.
                </>
              ) : null}
            </p>
            {deckWarning}
            <DeckPlayedField
              label="Deck you played"
              matchId={match.id}
              minimumCardCount={season.deckMinimumSize}
              onChange={setSeasonDeckId}
              seasonDecks={seasonDecks}
              value={seasonDeckId}
            />
          </>
        )}
        {isDisputing ? (
          <div className="psl-match-field">
            <label htmlFor={noteId}>
              What happened? <OptionalMark />
            </label>
            <textarea
              aria-describedby={`${noteId}-help`}
              className="textarea"
              id={noteId}
              maxLength={5000}
              onChange={(event) => setNote(event.target.value)}
              rows={2}
              value={note}
            />
            <span className="psl-match-help" id={`${noteId}-help`}>
              Everyone in the season can read it once you submit.
            </span>
          </div>
        ) : null}
      </div>
      {isDisputing ? (
        <div className="psl-match-actions psl-match-foot">
          <ActionButton
            busyLabel="Submitting dispute"
            className="button is-danger"
            disabled={actions.isMutating}
            icon={<Flag aria-hidden="true" size={17} />}
            isBusy={actions.busyAction === "dispute"}
            type="submit"
          >
            Submit dispute
          </ActionButton>
          <button className="button is-ghost" disabled={actions.isMutating} onClick={() => onDisputingChange(false)} type="button">
            Cancel
          </button>
          <span className="psl-match-hint">A commissioner decides the result.</span>
        </div>
      ) : (
        <div className="psl-match-actions psl-match-foot">
          <ActionButton
            busyLabel="Confirming result"
            className="button is-primary"
            disabled={actions.isMutating}
            icon={<CheckCircle2 aria-hidden="true" size={17} />}
            isBusy={actions.busyAction === "confirm"}
            onClick={() => actions.onConfirm(answer)}
          >
            Confirm result
          </ActionButton>
          <button
            className="button is-danger is-outlined"
            disabled={actions.isMutating}
            onClick={() => onDisputingChange(true)}
            type="button"
          >
            <Flag aria-hidden="true" size={17} />
            <span>Dispute</span>
          </button>
        </div>
      )}
    </form>
  );
}

// "(optional)" reads as a small muted word; screen readers hear it in brackets, as the label always said.
function OptionalMark() {
  return (
    <span className="psl-match-optional">
      <span className="is-sr-only">(</span>optional<span className="is-sr-only">)</span>
    </span>
  );
}

function DeckPlayedField({
  deletedDeckName = null,
  help = null,
  label = "Deck played",
  matchId,
  minimumCardCount,
  onChange,
  savedDeck = null,
  seasonDecks,
  value
}: {
  // The entry's own deck, deleted since: no deck id, so the server keeps what it stored (#511).
  deletedDeckName?: string | null;
  help?: string | null;
  label?: string;
  matchId: string;
  minimumCardCount: number;
  onChange: (seasonDeckId: string) => void;
  // The entry's own deck, kept: offered under its saved name, with its name now beside it once a deck list has it under
  // another (#735, #792).
  savedDeck?: { id: string; name: string | null } | null;
  seasonDecks: ShownDecks | null;
  value: string;
}) {
  const fieldId = `result-deck-${matchId}-${label === "Deck played" ? "entry" : "answer"}`;
  // A deck under the season's minimum is allowed; the field says so (#756).
  const chosen = seasonDecks?.decks.find((deck) => deck.id === value);
  const isShort = chosen !== undefined && chosen.cardCount < minimumCardCount;
  const describedBy = [help ? `${fieldId}-help` : null, isShort ? `${fieldId}-warning` : null].filter(Boolean).join(" ");
  return (
    <div className="psl-match-field">
      <label htmlFor={fieldId}>
        {label} <OptionalMark />
      </label>
      <div className="select is-fullwidth">
        <select
          aria-describedby={describedBy || undefined}
          id={fieldId}
          onChange={(event) => onChange(event.target.value)}
          value={value}
        >
          <option value="">{deletedDeckName === null ? "No deck" : `${deletedDeckName} (deleted)`}</option>
          {(seasonDecks?.decks ?? []).map((deck) => (
            <option key={deck.id} value={deck.id}>
              {deck.id === savedDeck?.id && savedDeck.name && savedDeck.name !== deck.name
                ? `${savedDeck.name} (now ${deck.name})`
                : deck.name}
            </option>
          ))}
          {savedDeck && !seasonDecks?.decks.some((deck) => deck.id === savedDeck.id) ? (
            <option value={savedDeck.id}>{savedDeck.name}</option>
          ) : null}
        </select>
      </div>
      {help ? (
        <span className="psl-match-help psl-text-long" id={`${fieldId}-help`}>
          {help}
        </span>
      ) : null}
      {isShort && chosen ? (
        <span className="psl-match-help is-warning" id={`${fieldId}-warning`}>
          {`${chosen.name} has ${chosen.cardCount} of ${minimumCardCount} cards. Enter it anyway, or pick No deck.`}
        </span>
      ) : null}
    </div>
  );
}

// The winner's two player buttons, with nothing picked until someone picks (#738).
function WinnerField({
  currentUserId,
  legend,
  legendClassName,
  match,
  name,
  onChange,
  value
}: {
  currentUserId: string | null;
  legend: string;
  legendClassName?: string;
  match: ScheduleMatch;
  name: string;
  onChange: (userId: string) => void;
  value: string;
}) {
  const players = [match.playerOne, match.playerTwo].filter((player): player is SchedulePlayer => player !== null);
  return (
    <fieldset className="psl-match-field">
      <legend className={legendClassName}>{legend}</legend>
      <div className="psl-match-winner-pick">
        {players.map((player) => (
          <label className={`psl-match-winner-option${value === player.id ? " is-picked" : ""}`} key={player.id}>
            <input
              checked={value === player.id}
              name={name}
              onChange={() => onChange(player.id)}
              type="radio"
              value={player.id}
            />
            <span>{playerName(player)}</span>
            {player.id === currentUserId ? <small>You</small> : null}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// The 2–0 / 2–1 switch, with nothing picked until someone picks (#738).
function ScoreField({
  legend,
  legendClassName,
  name,
  onChange,
  value
}: {
  legend: ReactNode;
  legendClassName?: string;
  name: string;
  onChange: (score: ScoreChoice) => void;
  value: ScoreChoice | "";
}) {
  return (
    <fieldset className="psl-match-field">
      <legend className={legendClassName}>{legend}</legend>
      <div className="psl-match-score-switch">
        {(["2-0", "2-1"] as const).map((choice) => (
          <label className={value === choice ? "is-picked" : undefined} key={choice}>
            <input checked={value === choice} name={name} onChange={() => onChange(choice)} type="radio" value={choice} />
            <span>{scoreText(choice)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function ResultSubmissionForm({
  actions,
  currentUserId,
  entry,
  match,
  onCancel,
  onSubmit,
  reportDirty,
  season,
  seasonDecks
}: {
  actions: ResultActions;
  currentUserId: string | null;
  // Editing fills the form in with the entry.
  entry?: ResultSubmission;
  match: ScheduleMatch;
  onCancel?: () => void;
  onSubmit: (payload: ResultScorePayload) => void;
  reportDirty: ReportDirty;
  season: SeasonDetail;
  seasonDecks: ShownDecks | null;
}) {
  const formId = useId();
  const defaultWinner = entry?.winnerUserId ?? "";
  const defaultScore: ScoreChoice | "" = entry ? entryScoreChoice(entry) : "";
  const [winnerUserId, setWinnerUserId] = useState(defaultWinner);
  const [score, setScore] = useState<ScoreChoice | "">(defaultScore);
  const [note, setNote] = useState(entry?.note ?? "");
  const [chosenDeckId, setSeasonDeckId] = useState(entry?.seasonDeckId ?? "");
  // The deck shown and sent, and the entry's own, follow one rule, so a deck gone elsewhere never makes an untouched
  // form unsaved (#735).
  const seasonDeckId = listedDeckId(chosenDeckId, seasonDecks, chosenDeckId === entry?.seasonDeckId);
  const entryDeckId = listedDeckId(entry?.seasonDeckId ?? "", seasonDecks, true);
  const isDirty =
    winnerUserId !== defaultWinner ||
    score !== defaultScore ||
    note !== (entry?.note ?? "") ||
    seasonDeckId !== entryDeckId;
  useReportDirty(reportDirty, "entry", isDirty);
  const scoreValues = score ? scoreForWinner(match, winnerUserId, score) : null;
  const busyKey = entry ? "edit" : "submit";

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scoreValues) {
      return;
    }
    onSubmit({
      note: note.trim() || null,
      playerOneGameWins: scoreValues.playerOneGameWins,
      playerTwoGameWins: scoreValues.playerTwoGameWins,
      seasonDeckId: seasonDeckId || null,
      winnerUserId
    });
  }

  return (
    <form onSubmit={handleSubmit}>
      <div className="psl-match-body">
        <WinnerField
          currentUserId={currentUserId}
          legend="Winner"
          match={match}
          name={`${formId}-winner`}
          onChange={setWinnerUserId}
          value={winnerUserId}
        />
        <div className="psl-match-pair">
          <ScoreField
            legend={
              <>
                Score{" "}
                <span className="psl-match-optional psl-text-long">best of three, winner's games first</span>
              </>
            }
            name={`${formId}-score`}
            onChange={setScore}
            value={score}
          />
          <DeckPlayedField
            deletedDeckName={entry && entryDeckId === "" ? entry.seasonDeckName : null}
            help={`Your ${season.name} decks. ${opponentName(match, currentUserId ?? "")} sees it once the result is confirmed.`}
            matchId={match.id}
            minimumCardCount={season.deckMinimumSize}
            onChange={setSeasonDeckId}
            savedDeck={entry && entryDeckId !== "" ? { id: entryDeckId, name: entry.seasonDeckName } : null}
            seasonDecks={seasonDecks}
            value={seasonDeckId}
          />
        </div>
        <div className="psl-match-field">
          <label htmlFor={`${formId}-note`}>
            Note <OptionalMark />
          </label>
          <textarea
            aria-describedby={`${formId}-note-help`}
            className="textarea"
            id={`${formId}-note`}
            maxLength={5000}
            onChange={(event) => setNote(event.target.value)}
            placeholder={`Anything ${opponentName(match, currentUserId ?? "")} or a commissioner should know`}
            rows={2}
            value={note}
          />
          <span className="psl-match-help psl-text-long" id={`${formId}-note-help`}>
            {opponentName(match, currentUserId ?? "")} and the commissioners see it now; everyone in the season once the
            result is confirmed or disputed. Up to 5,000 characters.
          </span>
        </div>
      </div>
      <div className="psl-match-actions psl-match-foot">
        <ActionButton
          busyLabel={entry ? "Saving changes" : "Submitting result"}
          className="button is-primary"
          describedBy={scoreValues ? undefined : `${formId}-pick`}
          disabled={actions.isMutating || !scoreValues}
          icon={<CheckCircle2 aria-hidden="true" size={17} />}
          isBusy={actions.busyAction === busyKey}
          type="submit"
        >
          {entry ? "Save changes" : "Submit result"}
        </ActionButton>
        {onCancel ? (
          <button
            className="button is-ghost"
            disabled={actions.isMutating}
            onClick={() => (isDirty ? actions.onDropChanges(onCancel) : onCancel())}
            type="button"
          >
            Cancel
          </button>
        ) : null}
        {onCancel ? <span className="psl-match-hint">Cancel asks before it drops your changes.</span> : null}
        {scoreValues ? null : (
          <span className="psl-match-hint is-warning" id={`${formId}-pick`}>
            Pick a winner and a score.
          </span>
        )}
      </div>
    </form>
  );
}

function CommissionerPanel({
  actions,
  reportDirty,
  view,
  viewerName
}: {
  actions: ResultActions;
  reportDirty: ReportDirty;
  view: MatchView;
  viewerName: string | null;
}) {
  const { isResultKnown, lockedReason, match, result } = view;
  const formId = useId();
  const [correctionWinnerUserId, setCorrectionWinnerUserId] = useState("");
  const [correctionScore, setCorrectionScore] = useState<ScoreChoice | "">("");
  const [forfeitWinnerUserId, setForfeitWinnerUserId] = useState("");
  const isWaitingForPlayer = !match.playerOne || !match.playerTwo;
  // A pick counts as unsaved only while its controls show; a lock or a missing player hides them (#780).
  const showsActions = !lockedReason && !isWaitingForPlayer && isResultKnown;
  useReportDirty(reportDirty, "correction", showsActions && (correctionWinnerUserId !== "" || correctionScore !== ""));
  useReportDirty(reportDirty, "forfeit", showsActions && forfeitWinnerUserId !== "");
  const correctionScoreValues = correctionScore
    ? scoreForWinner(match, correctionWinnerUserId, correctionScore)
    : null;
  const players = [match.playerOne, match.playerTwo].filter((player): player is SchedulePlayer => player !== null);
  const entries =
    result?.status === "disputed" ? result.submissions.filter((submission) => submission.kind === "entry") : [];

  return (
    <section aria-labelledby="match-commissioner-heading" className="box psl-match-panel is-commissioner">
      <div className="psl-match-panel-head">
        <ShieldCheck aria-hidden="true" size={16} />
        <h2 className="psl-season-panel-title" id="match-commissioner-heading">
          Commissioner
        </h2>
        {viewerName ? <small className="psl-match-panel-note">{viewerName}</small> : null}
      </div>
      {lockedReason ? (
        <LockNote title="This result can't change">{lockedReason}</LockNote>
      ) : isWaitingForPlayer ? null : !isResultKnown ? (
        // Every action here is decided on the result and its lock, so none shows before they read (#780).
        <p className="psl-match-hint">The result actions show once the result loads.</p>
      ) : (
        <>
          {entries.length > 0 ? (
            <div className="psl-match-commissioner-group">
              <span className="psl-match-label">SETTLE THE DISPUTE</span>
              {/* A dispute row has no score, so only an entry is a result to pick (#498). */}
              {entries.map((submission) => (
                <div className="psl-match-actions" key={submission.id}>
                  <ActionButton
                    busyLabel="Resolving"
                    disabled={actions.isMutating}
                    icon={<CheckCircle2 aria-hidden="true" size={17} />}
                    isBusy={actions.busyAction === `resolve:${submission.id}`}
                    onClick={() => actions.onResolve({ submissionId: submission.id })}
                  >
                    {`Resolve with ${submissionOwnerName(match, submission)}'s entry`}
                  </ActionButton>
                  <span className="psl-match-hint">{formatEntryOutcome(match, submission)}</span>
                </div>
              ))}
            </div>
          ) : null}
          <form
            className="psl-match-commissioner-group"
            onSubmit={(event) => {
              event.preventDefault();
              if (!correctionScoreValues) {
                return;
              }
              // A saved correction leaves the form as it started, so nothing is left unsaved.
              actions.onResolve(
                {
                  playerOneGameWins: correctionScoreValues.playerOneGameWins,
                  playerTwoGameWins: correctionScoreValues.playerTwoGameWins,
                  winnerUserId: correctionWinnerUserId
                },
                () => {
                  setCorrectionWinnerUserId("");
                  setCorrectionScore("");
                }
              );
            }}
          >
            <span className="psl-match-label">{entries.length > 0 ? "OR ENTER THE CORRECT RESULT" : "ENTER THE CORRECT RESULT"}</span>
            <WinnerField
              currentUserId={null}
              legend="Correction winner"
              legendClassName="is-sr-only"
              match={match}
              name={`${formId}-correction-winner`}
              onChange={setCorrectionWinnerUserId}
              value={correctionWinnerUserId}
            />
            <div className="psl-match-actions">
              <ScoreField
                legend="Correction score"
                legendClassName="is-sr-only"
                name={`${formId}-correction-score`}
                onChange={setCorrectionScore}
                value={correctionScore}
              />
              <ActionButton
                busyLabel="Saving corrected result"
                className="button is-primary"
                describedBy={correctionScoreValues ? undefined : `${formId}-correction-pick`}
                disabled={actions.isMutating || !correctionScoreValues}
                isBusy={actions.busyAction === "correct"}
                type="submit"
              >
                Save corrected result
              </ActionButton>
            </div>
            {correctionScoreValues ? null : (
              <span className="psl-match-hint is-warning" id={`${formId}-correction-pick`}>
                Pick a winner and a score first.
              </span>
            )}
          </form>
          <div className="psl-match-commissioner-group">
            <span className="psl-match-label">FORFEIT</span>
            <div className="psl-match-actions">
              <div className="select">
                <select
                  aria-label="Forfeit winner"
                  onChange={(event) => setForfeitWinnerUserId(event.target.value)}
                  value={forfeitWinnerUserId}
                >
                  <option value="">Pick the winner</option>
                  {players.map((player) => (
                    <option key={player.id} value={player.id}>
                      {playerName(player)}
                    </option>
                  ))}
                </select>
              </div>
              <ActionButton
                busyLabel="Recording forfeit"
                describedBy={forfeitWinnerUserId ? undefined : `${formId}-forfeit-pick`}
                disabled={actions.isMutating || !forfeitWinnerUserId}
                icon={<Ban aria-hidden="true" size={17} />}
                isBusy={actions.busyAction === "forfeit"}
                onClick={() => actions.onForfeit(forfeitWinnerUserId, () => setForfeitWinnerUserId(""))}
              >
                Record forfeit
              </ActionButton>
            </div>
            {forfeitWinnerUserId ? null : (
              <span className="psl-match-hint is-warning" id={`${formId}-forfeit-pick`}>
                Pick who wins the forfeit first.
              </span>
            )}
          </div>
          <div className="psl-match-danger-zone">
            <div>
              <span>
                <b>Reset result</b>
                <small>{`Clears both entries; ${players.map(playerName).join(" and ")} enter it again.`}</small>
              </span>
              <ActionButton
                busyLabel="Resetting result"
                className="button is-small is-danger is-outlined"
                disabled={actions.isMutating}
                icon={<RefreshCcw aria-hidden="true" size={15} />}
                isBusy={actions.busyAction === "reset"}
                onClick={actions.onReset}
              >
                Reset result
              </ActionButton>
            </div>
            <div>
              <span>
                <b>Cancel match</b>
                <small>No points for either player.</small>
              </span>
              <ActionButton
                busyLabel="Cancelling match"
                className="button is-small is-danger is-outlined"
                disabled={actions.isMutating}
                icon={<XCircle aria-hidden="true" size={15} />}
                isBusy={actions.busyAction === "cancel"}
                onClick={actions.onCancel}
              >
                Cancel match
              </ActionButton>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function MatchTimeCard({
  canChange,
  changeRef,
  isFixed,
  isManaged,
  isPhone,
  isWaitingForPlayer,
  match,
  notice,
  onChange,
  opponent,
  result,
  round
}: {
  canChange: boolean;
  changeRef: Ref<HTMLButtonElement>;
  isFixed: boolean;
  isManaged: boolean;
  isPhone: boolean;
  isWaitingForPlayer: boolean;
  match: ScheduleMatch;
  notice: string | null;
  onChange: () => void;
  // For a player: whose time zone helps agree a time, until a result fixes it (#795).
  opponent: OtherPlayer | undefined;
  result: MatchResult | null;
  round: MatchRound;
}) {
  // A phone's band says when a finished match was played (#792).
  if (isPhone && isFinalResult(result) && !notice) {
    return null;
  }
  const agreed = formatAgreedMatchTime(match);
  const rows: Array<{ isMuted?: boolean; isOnPhones?: boolean; text: string; title: string }> = [
    {
      isMuted: isWaitingForPlayer || !agreed,
      text: isWaitingForPlayer ? "Set once both players are known" : (agreed ?? "Not set"),
      title: "Agreed time"
    }
  ];
  if (agreed && match.agreedMatchTimeSetByUserId) {
    rows.push({ isOnPhones: true, text: setByName(match, match.agreedMatchTimeSetByUserId), title: "Set by" });
  }
  // The Commissioner view shows only the agreement (#792).
  if (!isManaged) {
    rows.push(
      round.isPlayoff
        ? { text: [round.label, round.dates].filter(Boolean).join(" · "), title: "Round" }
        : { text: round.dates ?? "Not set", title: round.label }
    );
    if (round.endsAt && !isFinalResult(result)) {
      rows.push({
        isOnPhones: true,
        text: isPhone ? formatMatchMoment(round.endsAt, "dayTime") : formatMatchTime(round.endsAt),
        title: round.isPlayoff ? "Round ends" : "Week ends"
      });
    }
  }
  if (opponent?.timeZone && isSupportedTimeZone(opponent.timeZone) && !isFixed) {
    rows.push({
      isOnPhones: true,
      text: timeZoneLabel(zonesMoment(match, round), opponent.timeZone),
      title: `${opponent.name}'s time zone`
    });
  }
  // A phone's band shows the week and the agreed time already, so its card keeps the rest, when there is any (#792).
  const phoneRows = isPhone ? rows.filter((row) => row.isOnPhones) : [];
  return (
    <section aria-labelledby="match-time-heading" className="box psl-match-panel">
      <div className="psl-match-panel-head">
        <h2 className="psl-season-panel-title" id="match-time-heading">
          Match time
        </h2>
        {canChange ? (
          <button className="psl-match-link" onClick={onChange} ref={changeRef} type="button">
            Change time
          </button>
        ) : null}
      </div>
      <dl className="psl-match-facts">
        {(phoneRows.length > 0 ? phoneRows : rows).map((row) => (
          <div key={row.title}>
            <dt>{row.title}</dt>
            <dd className={row.isMuted ? "is-muted" : undefined}>{row.text}</dd>
          </div>
        ))}
      </dl>
      {notice ? (
        <p className="psl-match-inline is-error" role="alert">
          <AlertCircle aria-hidden="true" size={16} />
          <span>{notice}</span>
        </p>
      ) : null}
      {isFixed ? <p className="psl-season-panel-foot">The time is fixed once a result is entered.</p> : null}
    </section>
  );
}

// The decks each player played, as the server lets this viewer see them (#452, #494).
function DecksCard({ onOpenDeck, view }: { onOpenDeck: OpenDeck; view: MatchView }) {
  const { currentUserId, entry, isPhone, isPlayer, isResultEntryLocked, isResultKnown, lockedReason, match, result } = view;
  // Until the result reads, nothing here can say whose deck shows or what to pick (#780).
  const hasNoDecks = result?.status === "forfeit" || result?.status === "cancelled";
  if (!isResultKnown || hasNoDecks || !match.playerOne || !match.playerTwo) {
    return null;
  }
  const isFinal = result?.status === "confirmed";
  const canAct = isPlayer && !isResultEntryLocked && !lockedReason && match.status === "scheduled";
  const players = [match.playerOne, match.playerTwo];
  const submissions = result?.submissions ?? [];
  const hasLinks = submissions.some((submission) => submission.submittedDeck);

  function note(player: SchedulePlayer): string {
    const submission = submissions.find((item) => item.userId === player.id);
    if (submission) {
      // A chosen deck stays hidden from this viewer until the result is confirmed.
      return submission.hasDeck ? "Shown when the result is confirmed" : "No deck submitted";
    }
    if (isFinal || result?.status === "disputed") {
      return "No deck submitted";
    }
    if (player.id !== currentUserId) {
      // Once the other player entered the result, this one still has to answer it.
      return submissions.length > 0 ? "Not submitted yet" : "Shown when the result is confirmed";
    }
    if (!canAct) {
      return "You pick it when you enter the result";
    }
    return entry ? "Pick it when you confirm or dispute" : "Pick it in the result form";
  }

  return (
    <section aria-labelledby="match-decks-heading" className="box psl-match-panel">
      <div className="psl-match-panel-head">
        <h2 className="psl-season-panel-title" id="match-decks-heading">
          Decks
        </h2>
        {hasLinks && !isPhone ? <small className="psl-match-panel-note">Open in the deck viewer</small> : null}
      </div>
      <dl className="psl-match-facts">
        {players.map((player) => {
          const submission = submissions.find((item) => item.userId === player.id && item.submittedDeck);
          return (
            <div key={player.id}>
              <dt>{playerName(player)}</dt>
              {submission ? (
                <dd>
                  <DeckLink onOpenDeck={onOpenDeck} submission={submission} />
                </dd>
              ) : (
                <dd className="is-muted">{note(player)}</dd>
              )}
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function HowResultsWork() {
  return (
    <section aria-labelledby="match-how-heading" className="box psl-match-panel">
      <div className="psl-match-panel-head">
        <h2 className="psl-season-panel-title" id="match-how-heading">
          How results work
        </h2>
      </div>
      <p className="psl-match-how">
        Best of three: <b>2–0</b> or <b>2–1</b>. One player enters the result and the other confirms it or disputes it; a
        commissioner settles a dispute. An entry nobody answers <b>confirms on its own</b> at the end of the week, or 48
        hours after it was entered if that's later.
      </p>
    </section>
  );
}

export function SeasonStandingsPanel({ season }: { season: SeasonDetail }) {
  const [standings, setStandings] = useState<StandingRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(season.status !== "draft" && season.userIsParticipant);

  useEffect(() => {
    if (season.status === "draft" || !season.userIsParticipant) {
      setStandings([]);
      setError(null);
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void loadSeasonStandings(season.id)
      .then((loadedStandings) => {
        if (isMounted) {
          setStandings(loadedStandings);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load standings."));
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
    <article className="psl-season-module-card psl-season-standings-card">
      <ClipboardList aria-hidden="true" size={22} />
      <div className="psl-season-standings-content">
        <h3 className="title is-6">Standings</h3>
        {error ? <p>{error}</p> : null}
        {!isLoading && !error && standings.length === 0 ? <p>No standings yet.</p> : null}
        {!isLoading && !error && standings.length > 0 ? <StandingsTable standings={standings} /> : null}
      </div>
    </article>
  );
}

function StandingsTable({ standings }: { standings: StandingRow[] }) {
  return (
    <div className="table-container">
      <table className="table is-fullwidth is-striped psl-standings-table">
        <thead>
          <tr>
            <th scope="col">Rank</th>
            <th scope="col">Member</th>
            <th scope="col">Match record</th>
            <th scope="col">Game wins</th>
            <th scope="col">Total points</th>
            <th scope="col">Power ranking</th>
          </tr>
        </thead>
        <tbody>
          {standings.map((row) => (
            <tr key={row.member.id}>
              <td>{row.rank}</td>
              <td>{playerName(row.member)}</td>
              <td>{row.matchRecord}</td>
              <td>{row.gameWins}</td>
              <td>{row.totalPoints}</td>
              <td>{row.powerRanking}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// As the server allows: the season's commissioner or an Admin. Every member has results.write, so it is not enough (#545).
// The Commissioner portal checks the same (ManageSeasonSection).
function canManageSeasonResults(session: ReturnType<typeof useAuthSession>, season: SeasonDetail): boolean {
  if (season.currentUserRole === "commissioner") {
    return true;
  }
  return session.status === "authenticated" && session.user.roles.includes("admin");
}

// Managers see both decks in a dispute; a player sees only their own.
function canManageSeasonResultsFor({ isPlayer, result, season }: MatchView): boolean {
  return season.currentUserRole === "commissioner" || (!isPlayer && result?.submissions.some((item) => item.submittedDeck) === true);
}

// The time is fixed once anyone entered a result, or it is final (#737).
function hasResultEntered(result: MatchResult | null, entry: ResultSubmission | undefined): boolean {
  return entry !== undefined || (result !== null && result.status !== "pending");
}

function scoreForWinner(
  match: ScheduleMatch,
  winnerUserId: string,
  score: ScoreChoice
): { playerOneGameWins: number; playerTwoGameWins: number } | null {
  const loserWins = score === "2-0" ? 0 : 1;
  if (winnerUserId === match.playerOne?.id) {
    return { playerOneGameWins: 2, playerTwoGameWins: loserWins };
  }
  if (winnerUserId === match.playerTwo?.id) {
    return { playerOneGameWins: loserWins, playerTwoGameWins: 2 };
  }
  return null;
}

function isFinalResult(result: MatchResult | null): boolean {
  return result?.status === "cancelled" || result?.status === "confirmed" || result?.status === "forfeit";
}

function isMatchParticipant(match: ScheduleMatch, userId: string | null): boolean {
  return Boolean(userId && (match.playerOne?.id === userId || match.playerTwo?.id === userId));
}

// "Planeswalker won 2–1", the final result winner first (#676).
function finalOutcome(match: ScheduleMatch, result: MatchResult): string {
  if (!result.winnerUserId || result.playerOneGameWins === null || result.playerTwoGameWins === null) {
    return "No score";
  }
  return `${playerNameById(match, result.winnerUserId)} won ${winnerFirstScore(
    result.winnerUserId,
    match.playerTwo?.id,
    result.playerOneGameWins,
    result.playerTwoGameWins
  )}`;
}

// An entry or a confirmation always carries a score; a dispute carries none.
function submissionScore(match: ScheduleMatch, submission: ResultSubmission): { score: string; winner: string } | null {
  const { playerOneGameWins, playerTwoGameWins, winnerUserId } = submission;
  if (winnerUserId === null || playerOneGameWins === null || playerTwoGameWins === null) {
    return null;
  }
  return {
    score: winnerFirstScore(winnerUserId, match.playerTwo?.id, playerOneGameWins, playerTwoGameWins),
    winner: playerNameById(match, winnerUserId)
  };
}

// "MrGrinch won 2–0", as the entered result reads (#498).
function formatEntryOutcome(match: ScheduleMatch, entry: ResultSubmission): string {
  const score = submissionScore(match, entry);
  return score ? `${score.winner} won ${score.score}` : "No score";
}

// The unanswered entry of a pending result, which the other player confirms or disputes (#498).
function pendingEntry(result: MatchResult | null): ResultSubmission | undefined {
  return result?.status === "pending"
    ? result.submissions.find((submission) => submission.kind === "entry")
    : undefined;
}

function entryScoreChoice(entry: ResultSubmission): ScoreChoice {
  return entry.playerOneGameWins === 1 || entry.playerTwoGameWins === 1 ? "2-1" : "2-0";
}

function opponentName(match: ScheduleMatch, userId: string): string {
  const opponent = match.playerOne?.id === userId ? match.playerTwo : match.playerOne;
  return opponent ? playerName(opponent) : "your opponent";
}

function submissionOwnerName(match: ScheduleMatch, submission: ResultSubmission): string {
  return playerNameById(match, submission.userId);
}

function playerNameById(match: ScheduleMatch, userId: string): string {
  if (match.playerOne?.id === userId) {
    return playerName(match.playerOne);
  }
  if (match.playerTwo?.id === userId) {
    return playerName(match.playerTwo);
  }
  return "Player";
}

// Who set the agreed time: a player, or else an admin, the only other one the server lets set it.
function setByName(match: ScheduleMatch, userId: string): string {
  return match.playerOne?.id === userId || match.playerTwo?.id === userId ? playerNameById(match, userId) : "An admin";
}
