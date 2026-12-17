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
import { FormEvent, MouseEvent, ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import { SeasonDeckSummary, loadSeasonDecks } from "../../api/decks";
import {
  AnswerMatchResultPayload,
  DisputeMatchResultPayload,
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
  formatMatchTime,
  leagueDaysSpan,
  viewerWallClock
} from "../../app/formatTime";
import { scoreText, winnerFirstScore } from "../../app/matchScore";
import { appNow } from "../../app/sandboxClock";
import { announce, openViewerWindow, useAnnouncements } from "../../app/viewerWindows";
import { playerName } from "../../app/playerName";
import { PlayerAvatar } from "../../components/PlayerAvatar";
import { CANNOT_UNDO, type ConfirmActionRequest, type useConfirmAction } from "../../components/useConfirmAction";
import { useTimerAt } from "../../components/useTimerAt";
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
  // When the round ends, in the viewer's zone.
  endsAt: string | null;
}

// The page's agreed-time form (#737); the panel shows it to a player, or to an admin in the Commissioner panel.
export interface AgreedTimeForm {
  date: string;
  error: string | null;
  // The date or time differs from the saved agreement.
  isDirty: boolean;
  isClearing: boolean;
  isSaving: boolean;
  onClear: () => void;
  onDateChange: (value: string) => void;
  // A result fixed the time (#737): puts the saved date and time back and closes a save or clear still to confirm.
  onFixed: () => void;
  // Puts the saved date and time back, when a player closes the form unsaved.
  onReset: () => void;
  onSave: () => void;
  onTimeChange: (value: string) => void;
  time: string;
  zoneName: string;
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
  // Beside each player in the band: rank and record, or a playoff seed, by user id.
  playerNotes: Record<string, string>;
  // A playoff slot still empty, named after the match that fills it (#739); "To be decided" when none is given.
  slotNames?: SlotNames;
  // Grows each time the page reloads in the background: the result and the season decks reload too (#735).
  refreshKey?: number;
  round: MatchRound;
  season: SeasonDetail;
}

export type SlotNames = Partial<Record<"playerOne" | "playerTwo", string>>;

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
  const isPlayer = isMatchParticipant(match, currentUserId);
  const [result, setResult] = useState<MatchResult | null>(null);
  // Until a read succeeds the result is unknown, not empty: nothing on the page may act on it or describe it (#780).
  const [hasReadResult, setHasReadResult] = useState(false);
  // Why the result can't change, as the server words it (#736).
  const [lockedReason, setLockedReason] = useState<string | null>(null);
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
    onWithdraw: () =>
      mutateResult(
        "withdraw",
        {
          // It can be undone, so it isn't styled as dangerous (#738).
          cancelLabel: "Keep it",
          confirmLabel: "Withdraw result",
          message: "Withdraw your result? You can enter it again.",
          title: "Withdraw result"
        },
        () => withdrawMatchResult(season.id, match.id),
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
    isPlayer,
    isResultEntryLocked,
    isResultKnown: hasReadResult,
    lockedReason,
    match,
    result,
    round,
    season
  };
  // Only a player picks a time, until a result is entered; an admin who isn't playing gets it in the panel (#737).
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
  const showTimeCard = isPlayer && timeForm !== null && (!hasAgreedTime || isChangingTime);
  const adminTimeForm = canManageResults && !isPlayer && canChangeSavedTime ? timeForm : null;
  // The steps follow a result that has read, and end with a cancelled or forfeited match (#780).
  const showsSteps =
    isPlayer && !isWaitingForPlayer && hasReadResult && result?.status !== "cancelled" && result?.status !== "forfeit";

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
  const sideCards = (
    <>
      <MatchTimeCard
        canChange={isPlayer && timeForm !== null && hasAgreedTime && !isChangingTime && canChangeSavedTime}
        isFixed={isTimeFixed}
        isWaitingForPlayer={isWaitingForPlayer}
        match={match}
        // A closed time form's message, such as a save that a changed agreement closed unsent, shows here (#780).
        notice={showTimeCard || adminTimeForm ? null : (agreedTime?.error ?? null)}
        onChange={() => setIsChangingTime(true)}
        result={result}
        round={round}
      />
      <DecksCard onOpenDeck={openSubmittedDeck} view={view} />
      {isFinalResult(result) ? null : <HowResultsWork />}
    </>
  );

  return (
    <>
      <MatchBand backLink={backLink} playerNotes={playerNotes} round={round} slotNames={slotNames} view={view} />
      {showsSteps ? <MatchSteps view={view} /> : null}
      <div className="psl-match-grid">
        <div className="psl-match-column">
          {showTimeCard && timeForm ? (
            <AgreeTimeCard
              canSend={canSendTime}
              form={timeForm}
              isChanging={isChangingTime}
              match={match}
              onClose={() => {
                timeForm.onReset();
                setIsChangingTime(false);
              }}
              round={round}
              viewerId={currentUserId}
            />
          ) : null}
          {resultPanel}
          {canManageResults ? sideCards : null}
        </div>
        <div className="psl-match-column">
          {canManageResults ? (
            <CommissionerPanel
              actions={actions}
              adminTimeForm={adminTimeForm}
              canSendTime={canSendTime}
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
  onEdit: (payload: ResultScorePayload, onSaved: () => void) => void;
  onForfeit: (winnerUserId: string, onSaved: () => void) => void;
  onReset: () => void;
  onResolve: (payload: ResolveMatchResultPayload, onSaved?: () => void) => void;
  onSubmit: (payload: ResultScorePayload) => void;
  onWithdraw: () => void;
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

function MatchBand({
  backLink,
  playerNotes,
  round,
  slotNames,
  view
}: {
  backLink: { label: string; to: string };
  playerNotes: Record<string, string>;
  round: MatchRound;
  slotNames: SlotNames;
  view: MatchView;
}) {
  const { currentUserId, match, result, season } = view;
  const chip = matchChip(view);
  const hasScore =
    (result?.status === "confirmed" || result?.status === "forfeit") &&
    result.winnerUserId !== null &&
    result.playerOneGameWins !== null &&
    result.playerTwoGameWins !== null;
  const winnerId = hasScore ? result.winnerUserId : null;
  const agreed = formatAgreedMatchTime(match);
  const setBy = match.agreedMatchTimeSetByUserId ? setByName(match, match.agreedMatchTimeSetByUserId) : null;

  function side(player: SchedulePlayer | null, isRight: boolean) {
    const name = player ? playerName(player) : ((isRight ? slotNames.playerTwo : slotNames.playerOne) ?? "To be decided");
    const note = player ? playerNotes[player.id] : undefined;
    const isYou = player !== null && player.id === currentUserId;
    const outcome = winnerId === null || player === null ? "" : player.id === winnerId ? " is-winner" : " is-loser";
    return (
      <div className={`psl-match-player${isRight ? " is-right" : ""}${outcome}`}>
        <PlayerAvatar className="psl-match-avatar" name={player ? name : "?"} src={player?.avatarUrl ?? null} />
        <div className="psl-match-player-name">
          {outcome === " is-winner" ? <span className="psl-match-winner-tag">WINNER</span> : null}
          <b>{name}</b>
          {isYou || note ? <small>{[isYou ? "You" : null, note].filter(Boolean).join(" · ")}</small> : null}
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
        <span aria-hidden="true">·</span>
        <span>Match</span>
      </div>
      <div className="psl-match-faceoff">
        {side(match.playerOne, false)}
        <div className="psl-match-mid">
          {hasScore ? (
            <span className="psl-match-score">
              {winnerFirstScore(result.winnerUserId, match.playerTwo?.id, result.playerOneGameWins, result.playerTwoGameWins)}
            </span>
          ) : (
            <span className="psl-match-vs">VS</span>
          )}
          {chip ? (
            <span className={`psl-season-status ${chip[1]}`}>
              {/* The final result's chip carries the mockups' check (#790). */}
              {chip[1] === "is-done" ? <CheckCircle2 aria-hidden="true" size={16} /> : null}
              {chip[0]}
            </span>
          ) : null}
        </div>
        {side(match.playerTwo, true)}
      </div>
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
            {hasScore && agreed ? (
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
    </section>
  );
}

// The players' steps (#733): agree a time, play, enter the result, the other player confirms.
function MatchSteps({ view }: { view: MatchView }) {
  const { currentUserId, entry, isResultEntryLocked, match, result, round } = view;
  const agreed = formatAgreedMatchTime(match);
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
      note: hasStarted ? "Started" : agreed ? "At the agreed time" : `Any day in ${round.label}`,
      short: "Play",
      state: hasStarted ? "done" : agreed ? "now" : ""
    },
    {
      long: "Enter the result",
      note: entrant
        ? `${entrant.userId === currentUserId ? "You" : playerNameById(match, entrant.userId)} entered it`
        : hasStarted
          ? "Either of you"
          : "Opens at the match time",
      short: "Result",
      state: isEntered || isFinal ? "done" : hasStarted ? "now" : ""
    },
    isFinal
      ? {
          long: confirmation ? `${playerNameById(match, confirmation.userId)} confirmed` : "Confirmed",
          note: settledAt ? formatMatchTime(settledAt) : "Final",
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
              <span className="psl-match-step-long">{step.long}</span>
              <span aria-hidden="true" className="psl-match-step-short">
                {step.short}
              </span>
            </b>
            <small>{step.note}</small>
          </span>
        </li>
      ))}
    </ol>
  );
}

function AgreeTimeCard({
  canSend,
  form,
  isChanging,
  match,
  onClose,
  round,
  viewerId
}: {
  canSend: boolean;
  form: AgreedTimeForm;
  isChanging: boolean;
  match: ScheduleMatch;
  onClose: () => void;
  round: MatchRound;
  viewerId: string | null;
}) {
  const opponent = match.playerOne?.id === viewerId ? match.playerTwo : match.playerOne;
  const opponentName = opponent ? playerName(opponent) : "your opponent";
  return (
    <section aria-labelledby="match-agree-heading" className="box psl-match-panel is-next">
      <div className="psl-match-panel-head">
        <Clock aria-hidden="true" size={18} />
        <h2 className="psl-match-panel-title" id="match-agree-heading">
          Agree a time with {opponentName}
        </h2>
      </div>
      <p className="psl-match-lead">
        Result entry opens at the time you agree, so <b>set it first</b>. Pick a day in {round.label}. The time is optional:
        with a date alone, entry opens at the start of that day (New York time).
      </p>
      <AgreedTimeFields canSend={canSend} form={form} onCancel={isChanging ? onClose : undefined} round={round} />
      <p className="psl-match-foot psl-match-hint">
        Only you, {opponentName} or an admin can set it. Either of you can change or clear it until a result is
        entered; {opponentName} gets a notification.
      </p>
    </section>
  );
}

// The days the date input offers (#780): the week's New York days for a date alone, and every day in the viewer's zone
// that a moment of the week falls on, for a time; saving checks which applies.
function weekInputDays(firstDay: string, lastDay: string): [string, string] {
  const [start, end] = leagueDaysSpan(firstDay, lastDay);
  const viewerFirst = viewerWallClock(start.toISOString()).slice(0, 10);
  const viewerLast = viewerWallClock(new Date(end.getTime() - 1).toISOString()).slice(0, 10);
  return [viewerFirst < firstDay ? viewerFirst : firstDay, viewerLast > lastDay ? viewerLast : lastDay];
}

function AgreedTimeFields({
  canSend,
  form,
  onCancel,
  round
}: {
  canSend: boolean;
  form: AgreedTimeForm;
  onCancel?: () => void;
  round: MatchRound;
}) {
  const id = useId();
  const isBusy = form.isSaving || form.isClearing;
  const [minDay, maxDay] = round.firstDay && round.lastDay ? weekInputDays(round.firstDay, round.lastDay) : [];
  return (
    <form
      className="psl-match-time-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) {
          form.onSave();
        }
      }}
    >
      <div className="psl-match-field psl-match-date-field">
        <label htmlFor={`${id}-date`}>Match date</label>
        <input
          className="input"
          id={`${id}-date`}
          max={maxDay}
          min={minDay}
          onChange={(event) => form.onDateChange(event.target.value)}
          type="date"
          value={form.date}
        />
        {round.dates ? <span className="psl-match-help">New York week: {round.dates}</span> : null}
      </div>
      <div className="psl-match-field psl-match-time-field">
        <label htmlFor={`${id}-time`}>
          Time <span className="psl-match-optional">optional · {form.zoneName}</span>
        </label>
        <input
          aria-describedby={form.error ? `${id}-error` : undefined}
          aria-invalid={Boolean(form.error)}
          className="input"
          id={`${id}-time`}
          onChange={(event) => form.onTimeChange(event.target.value)}
          type="time"
          value={form.time}
        />
      </div>
      <div className="psl-match-actions">
        <ActionButton
          busyLabel="Saving agreed time"
          className="button is-primary"
          disabled={isBusy || !canSend || (!form.date && !form.time)}
          icon={<CheckCircle2 aria-hidden="true" size={17} />}
          isBusy={form.isSaving}
          type="submit"
        >
          Save agreed time
        </ActionButton>
        {form.date || form.time ? (
          <ActionButton busyLabel="Clearing time" disabled={isBusy || !canSend} isBusy={form.isClearing} onClick={form.onClear}>
            Clear time
          </ActionButton>
        ) : null}
        {onCancel ? (
          <button className="button is-ghost" disabled={isBusy} onClick={onCancel} type="button">
            Cancel
          </button>
        ) : null}
      </div>
      {canSend ? null : <p className="psl-match-hint">You can save it once the result loads.</p>}
      {form.error ? (
        <p className="psl-match-inline is-error" id={`${id}-error`} role="alert">
          <AlertCircle aria-hidden="true" size={16} />
          <span>{form.error}</span>
        </p>
      ) : null}
    </form>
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
  const title = canEnter
    ? "Enter the result"
    : isAnswerer && entry
      ? `${playerNameById(match, entry.userId)} entered the result`
      : result?.status === "confirmed"
        ? "How it was decided"
        : "Result";
  const tag = isResultKnown ? resultTag(result, entry !== undefined || hasHiddenEntry(view)) : null;
  const deckWarning = view.deckLoadError ? (
    <p className="psl-match-inline is-error">
      <AlertCircle aria-hidden="true" size={16} />
      <span>
        {isAnswerer
          ? "We couldn't load your season decks. You can still confirm without one."
          : "We couldn't load your season decks. You can still submit without one."}
      </span>
      <button className="button is-small is-ghost" onClick={onRetryDecks} type="button">
        Try again
      </button>
    </p>
  ) : null;

  let body: ReactNode;
  if (!isResultKnown) {
    // Loading lines, or nothing beside the load error and Try again.
    body = isLoading ? (
      <div aria-hidden="true" className="psl-match-body">
        <div className="psl-match-skeleton" />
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
        match={match}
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
        match={match}
        reportDirty={reportDirty}
        season={view.season}
        seasonDecks={seasonDecks}
      />
    );
  } else if (canEnter) {
    body = (
      <>
        <p className="psl-match-lead">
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
      className={`box psl-match-panel${canEnter || isAnswerer ? " is-next" : ""}`}
    >
      <div className="psl-match-panel-head">
        <h2 className="psl-match-panel-title" id={MATCH_RESULT_HEADING_ID} tabIndex={-1}>
          {title}
        </h2>
        {tag ? <span className={`psl-season-status ${tag[1]}`}>{tag[0]}</span> : null}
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
      <Lock aria-hidden="true" size={18} />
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
          <span className="psl-match-entry-text">This match was cancelled with no points awarded.</span>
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
    return <DecisionTrail match={match} result={result} />;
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
              {isPlayer ? " You'll get a notification when it's settled; nothing to do for now." : null}
            </span>
          </p>
        )}
      </div>
    );
  }

  if (entry && result) {
    // A manager, or a player before the match time or on a locked result, sees the entry waiting for its answer.
    const deadline = result.autoConfirmAt ? formatMatchTime(result.autoConfirmAt) : null;
    const confirmer = opponentName(match, entry.userId);
    return (
      <div className="psl-match-body">
        <EntryCard currentUserId={currentUserId} match={match} onOpenDeck={onOpenDeck} submission={entry} />
        {lockedReason ? null : (
          <p className="psl-match-lead is-flush">
            Waiting for <b>{confirmer}</b> to confirm.
            {deadline ? (
              <>
                {" "}
                It confirms on its own on <b>{deadline}</b> unless {confirmer} disputes it.
              </>
            ) : null}
          </p>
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
            <Clock aria-hidden="true" size={15} />
            Result entered
          </span>
          <span className="psl-match-entry-text">Waiting for the other player to confirm</span>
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
            ? "Set a match date above first."
            : "A match date comes first."}{" "}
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

// "How it was decided" (#692, #733): who entered what, who answered, and how it became final, each with its time.
function DecisionTrail({ match, result }: { match: ScheduleMatch; result: MatchResult }) {
  const lines: Array<{ key: string; text: ReactNode; time: string | null; tone: "" | "is-good" | "is-bad" | "is-note" }> = [];
  for (const submission of result.submissions) {
    const name = playerNameById(match, submission.userId);
    if (submission.kind === "entry") {
      lines.push({
        key: submission.id,
        text: (
          <>
            <b>{name}</b> entered <b>{formatEntryOutcome(match, submission)}</b>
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
            <b>{name}</b> {submission.kind === "confirm" ? "confirmed it" : "disputed it"}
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
  const entry = result.submissions.find((submission) => submission.kind === "entry");
  if (result.resolutionSource === "deadline_confirm") {
    lines.push({
      key: "resolution",
      text: `Confirmed automatically: ${entry ? opponentName(match, entry.userId) : "the other player"} didn't answer`,
      time: result.resolvedAt,
      tone: "is-good"
    });
  } else if (result.resolutionSource === "submission_chosen" || result.resolutionSource === "corrected") {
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
          {line.time ? <small>{formatMatchTime(line.time)}</small> : null}
        </li>
      ))}
    </ul>
  );
}

function EntryCard({
  currentUserId,
  match,
  onOpenDeck,
  submission
}: {
  currentUserId: string | null;
  match: ScheduleMatch;
  onOpenDeck?: OpenDeck;
  submission: ResultSubmission;
}) {
  const who = submission.userId === currentUserId ? "You" : playerNameById(match, submission.userId);
  const verb = submission.kind === "entry" ? "entered" : submission.kind === "confirm" ? "confirmed" : "disputed";
  const isDispute = submission.kind === "dispute";
  return (
    <div className={`psl-match-entry${isDispute ? " is-disputed" : ""}`}>
      <span className="psl-match-entry-who">
        {isDispute ? <Flag aria-hidden="true" size={15} /> : <CheckCircle2 aria-hidden="true" size={15} />}
        {`${who} ${verb} · ${formatMatchTime(submission.submittedAt)}`}
      </span>
      <span className="psl-match-entry-result">
        {submission.kind === "confirm" ? "Confirmed" : formatEntryOutcome(match, submission)}
      </span>
      {submission.note ? <span className="psl-match-entry-note">{submission.note}</span> : null}
      {submission.submittedDeck && onOpenDeck ? (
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
      <ResultDeckCurrentName currentName={deck.currentDeckName} name={deck.seasonDeckName} />
    </>
  );
}

function OwnEntry({
  actions,
  autoConfirmAt,
  deckWarning,
  entry,
  match,
  onOpenDeck,
  reportDirty,
  season,
  seasonDecks
}: {
  actions: ResultActions;
  autoConfirmAt: string | null;
  deckWarning: ReactNode;
  entry: ResultSubmission;
  match: ScheduleMatch;
  onOpenDeck: OpenDeck;
  reportDirty: ReportDirty;
  season: SeasonDetail;
  seasonDecks: ShownDecks | null;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const confirmer = opponentName(match, entry.userId);
  const deadline = autoConfirmAt ? formatMatchTime(autoConfirmAt) : null;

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
          onCancel={() => setIsEditing(false)}
          onSubmit={(payload) => actions.onEdit(payload, () => setIsEditing(false))}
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
        <p className="psl-match-lead is-flush">
          {deadline
            ? `Waiting for ${confirmer} to confirm. It confirms on its own on ${deadline} unless ${confirmer} disputes it.`
            : `Waiting for ${confirmer} to confirm.`}
        </p>
      </div>
      <div className="psl-match-actions psl-match-foot">
        <ActionButton
          busyLabel="Editing"
          disabled={actions.isMutating}
          icon={<Pencil aria-hidden="true" size={17} />}
          isBusy={false}
          onClick={() => setIsEditing(true)}
        >
          Edit result
        </ActionButton>
        <ActionButton
          busyLabel="Withdrawing"
          disabled={actions.isMutating}
          icon={<Undo2 aria-hidden="true" size={17} />}
          isBusy={actions.busyAction === "withdraw"}
          onClick={actions.onWithdraw}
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
  match,
  reportDirty,
  season,
  seasonDecks
}: {
  actions: ResultActions;
  autoConfirmAt: string | null;
  deckWarning: ReactNode;
  entry: ResultSubmission;
  match: ScheduleMatch;
  reportDirty: ReportDirty;
  season: SeasonDetail;
  seasonDecks: ShownDecks | null;
}) {
  const [chosenDeckId, setSeasonDeckId] = useState("");
  const seasonDeckId = listedDeckId(chosenDeckId, seasonDecks);
  const [isDisputing, setIsDisputing] = useState(false);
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
        <EntryCard currentUserId={null} match={match} submission={entry} />
        {isDisputing ? null : (
          <p className="psl-match-lead is-flush">
            Is this right? <b>Confirm</b> it, or <b>dispute</b> it and a commissioner decides.
            {deadline ? (
              <>
                {" "}
                If you do nothing it confirms on its own on <b>{deadline}</b>.
              </>
            ) : null}
          </p>
        )}
        {deckWarning}
        <DeckPlayedField
          label="Deck you played"
          matchId={match.id}
          minimumCardCount={season.deckMinimumSize}
          onChange={setSeasonDeckId}
          seasonDecks={seasonDecks}
          value={seasonDeckId}
        />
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
              rows={3}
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
          <button className="button is-ghost" disabled={actions.isMutating} onClick={() => setIsDisputing(false)} type="button">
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
            onClick={() => setIsDisputing(true)}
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
  label?: string;
  matchId: string;
  minimumCardCount: number;
  onChange: (seasonDeckId: string) => void;
  // The entry's own deck, kept: offered under its saved name until a deck list has it (#735).
  savedDeck?: { id: string; name: string | null } | null;
  seasonDecks: ShownDecks | null;
  value: string;
}) {
  const fieldId = `result-deck-${matchId}-${label === "Deck played" ? "entry" : "answer"}`;
  // A deck under the season's minimum is allowed; the field says so (#756).
  const chosen = seasonDecks?.decks.find((deck) => deck.id === value);
  const isShort = chosen !== undefined && chosen.cardCount < minimumCardCount;
  return (
    <div className="psl-match-field">
      <label htmlFor={fieldId}>
        {label} <OptionalMark />
      </label>
      <div className="select is-fullwidth">
        <select
          aria-describedby={isShort ? `${fieldId}-warning` : undefined}
          id={fieldId}
          onChange={(event) => onChange(event.target.value)}
          value={value}
        >
          <option value="">{deletedDeckName === null ? "No deck" : `${deletedDeckName} (deleted)`}</option>
          {(seasonDecks?.decks ?? []).map((deck) => (
            <option key={deck.id} value={deck.id}>
              {`${deck.name} · ${deck.cardCount} / ${minimumCardCount} cards`}
            </option>
          ))}
          {savedDeck && !seasonDecks?.decks.some((deck) => deck.id === savedDeck.id) ? (
            <option value={savedDeck.id}>{savedDeck.name}</option>
          ) : null}
        </select>
      </div>
      {isShort && chosen ? (
        <span className="psl-match-help is-warning" id={`${fieldId}-warning`}>
          {`${chosen.name} has ${chosen.cardCount} of ${minimumCardCount} cards. Enter it anyway, or pick No deck.`}
        </span>
      ) : null}
    </div>
  );
}

// Two player buttons and a 2-0 / 2-1 switch, with nothing picked until someone picks (#738).
function WinnerAndScore({
  currentUserId,
  idPrefix,
  legends,
  match,
  onScoreChange,
  onWinnerChange,
  score,
  winnerUserId
}: {
  currentUserId: string | null;
  idPrefix: string;
  legends: { score: ReactNode; winner: string; scoreClassName?: string; winnerClassName?: string };
  match: ScheduleMatch;
  onScoreChange: (score: ScoreChoice) => void;
  onWinnerChange: (userId: string) => void;
  score: ScoreChoice | "";
  winnerUserId: string;
}) {
  const players = [match.playerOne, match.playerTwo].filter((player): player is SchedulePlayer => player !== null);
  return (
    <>
      <fieldset className="psl-match-field">
        <legend className={legends.winnerClassName}>{legends.winner}</legend>
        <div className="psl-match-winner-pick">
          {players.map((player) => (
            <label className={`psl-match-winner-option${winnerUserId === player.id ? " is-picked" : ""}`} key={player.id}>
              <input
                checked={winnerUserId === player.id}
                name={`${idPrefix}-winner`}
                onChange={() => onWinnerChange(player.id)}
                type="radio"
                value={player.id}
              />
              <span>{playerName(player)}</span>
              {player.id === currentUserId ? <small>You</small> : null}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="psl-match-field">
        <legend className={legends.scoreClassName}>{legends.score}</legend>
        <div className="psl-match-score-switch">
          {(["2-0", "2-1"] as const).map((choice) => (
            <label className={score === choice ? "is-picked" : undefined} key={choice}>
              <input
                checked={score === choice}
                name={`${idPrefix}-score`}
                onChange={() => onScoreChange(choice)}
                type="radio"
                value={choice}
              />
              <span>{scoreText(choice)}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </>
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
        <WinnerAndScore
          currentUserId={currentUserId}
          idPrefix={formId}
          legends={{
            score: (
              <>
                Score <span className="psl-match-optional">best of three, winner's games first</span>
              </>
            ),
            winner: "Winner"
          }}
          match={match}
          onScoreChange={setScore}
          onWinnerChange={setWinnerUserId}
          score={score}
          winnerUserId={winnerUserId}
        />
        <DeckPlayedField
          deletedDeckName={entry && entryDeckId === "" ? entry.seasonDeckName : null}
          matchId={match.id}
          minimumCardCount={season.deckMinimumSize}
          onChange={setSeasonDeckId}
          savedDeck={entry && entryDeckId !== "" ? { id: entryDeckId, name: entry.seasonDeckName } : null}
          seasonDecks={seasonDecks}
          value={seasonDeckId}
        />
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
            rows={3}
            value={note}
          />
          <span className="psl-match-help" id={`${formId}-note-help`}>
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
  adminTimeForm,
  canSendTime,
  reportDirty,
  view,
  viewerName
}: {
  actions: ResultActions;
  adminTimeForm: AgreedTimeForm | null;
  canSendTime: boolean;
  reportDirty: ReportDirty;
  view: MatchView;
  viewerName: string | null;
}) {
  const { isResultKnown, lockedReason, match, result, round } = view;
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
        <ShieldCheck aria-hidden="true" size={18} />
        <h2 className="psl-match-panel-title" id="match-commissioner-heading">
          Commissioner
        </h2>
        {viewerName ? <small className="psl-match-panel-note">{viewerName}</small> : null}
      </div>
      {adminTimeForm ? (
        <div className="psl-match-commissioner-group">
          <span className="psl-match-label">MATCH TIME</span>
          <AgreedTimeFields canSend={canSendTime} form={adminTimeForm} round={round} />
          <span className="psl-match-hint">Admins can set the time for both players; both get a notification.</span>
        </div>
      ) : null}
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
            <WinnerAndScore
              currentUserId={null}
              idPrefix={`${formId}-correction`}
              legends={{
                score: "Correction score",
                scoreClassName: "is-sr-only",
                winner: "Correction winner",
                winnerClassName: "is-sr-only"
              }}
              match={match}
              onScoreChange={setCorrectionScore}
              onWinnerChange={setCorrectionWinnerUserId}
              score={correctionScore}
              winnerUserId={correctionWinnerUserId}
            />
            <div className="psl-match-actions">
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
                className="button is-danger is-outlined"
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
  isFixed,
  isWaitingForPlayer,
  match,
  notice,
  onChange,
  result,
  round
}: {
  canChange: boolean;
  isFixed: boolean;
  isWaitingForPlayer: boolean;
  match: ScheduleMatch;
  notice: string | null;
  onChange: () => void;
  result: MatchResult | null;
  round: MatchRound;
}) {
  const agreed = formatAgreedMatchTime(match);
  const setBy = match.agreedMatchTimeSetByUserId ? setByName(match, match.agreedMatchTimeSetByUserId) : null;
  return (
    <section aria-labelledby="match-time-heading" className="box psl-match-panel">
      <div className="psl-match-panel-head">
        <h2 className="psl-match-panel-title" id="match-time-heading">
          Match time
        </h2>
        {canChange ? (
          <button className="psl-match-link" onClick={onChange} type="button">
            Change time
          </button>
        ) : null}
      </div>
      <dl className="psl-match-facts">
        <div>
          <dt>Agreed time</dt>
          {isWaitingForPlayer ? (
            <dd className="is-muted">Set once both players are known</dd>
          ) : agreed ? (
            <dd>{agreed}</dd>
          ) : (
            <dd className="is-muted">Not set</dd>
          )}
        </div>
        {agreed && setBy ? (
          <div>
            <dt>Set by</dt>
            <dd>{setBy}</dd>
          </div>
        ) : null}
        <div>
          <dt>{round.label}</dt>
          <dd>{round.dates ?? "Not set"}</dd>
        </div>
        {round.endsAt && !isFinalResult(result) ? (
          <div>
            <dt>{round.label.startsWith("Week") ? "Week ends" : "Round ends"}</dt>
            <dd>{round.endsAt}</dd>
          </div>
        ) : null}
      </dl>
      {notice ? (
        <p className="psl-match-inline is-error" role="alert">
          <AlertCircle aria-hidden="true" size={16} />
          <span>{notice}</span>
        </p>
      ) : null}
      {isFixed ? <p className="psl-match-foot psl-match-hint">The time is fixed once a result is entered.</p> : null}
    </section>
  );
}

// The decks each player played, as the server lets this viewer see them (#452, #494).
function DecksCard({ onOpenDeck, view }: { onOpenDeck: OpenDeck; view: MatchView }) {
  const { currentUserId, entry, isPlayer, isResultEntryLocked, isResultKnown, lockedReason, match, result } = view;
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
        <h2 className="psl-match-panel-title" id="match-decks-heading">
          Decks
        </h2>
        {hasLinks ? <small className="psl-match-panel-note">Open in the deck viewer</small> : null}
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
        <h2 className="psl-match-panel-title" id="match-how-heading">
          How results work
        </h2>
      </div>
      <p className="psl-match-lead">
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
