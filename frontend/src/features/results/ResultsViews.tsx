import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ClipboardList,
  Pencil,
  RefreshCcw,
  Save,
  ShieldCheck,
  Undo2,
  XCircle
} from "lucide-react";
import { FormEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiClientError } from "../../api/client";
import { SeasonDeckSummary, loadSeasonDecks } from "../../api/decks";
import {
  AnswerMatchResultPayload,
  DisputeMatchResultPayload,
  MatchResult,
  ResolveMatchResultPayload,
  ResultSubmission,
  ScheduleMatch,
  SeasonDetail,
  StandingRow,
  SubmitMatchResultPayload,
  cancelMatch,
  confirmMatchResult,
  disputeMatchResult,
  editMatchResult,
  forfeitMatch,
  loadMatchResult,
  loadSeasonStandings,
  resetMatchResult,
  resolveMatchResult,
  submitMatchResult,
  withdrawMatchResult
} from "../../api/seasons";
import { useAuthSession } from "../../app/AuthSessionContext";
import { formatMatchTime } from "../../app/formatTime";
import { winnerFirstScore } from "../../app/matchScore";
import { appNow } from "../../app/sandboxClock";
import { announce, openViewerWindow, useAnnouncements } from "../../app/viewerWindows";
import { playerName } from "../../app/playerName";
import { formatLifecyclePhase } from "../seasons/seasonSettings";
import { CANNOT_UNDO, useConfirmAction, type ConfirmActionRequest } from "../../components/useConfirmAction";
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

interface MatchResultPanelProps {
  allowManagerControls?: boolean;
  currentUserId: string | null;
  isResultEntryLocked?: boolean;
  match: ScheduleMatch;
  // Asks the page to reload the match and its result, when an entry's deadline passes (#735).
  onRefresh?: () => void;
  // Gets the saved result after a result action succeeds; the server sets the match's status from it (#649).
  onResultChanged?: (saved: MatchResult) => void;
  // Whether a result form here holds unsaved edits, for the page's one leave warning (#361).
  onUnsavedChange?: (hasUnsavedChanges: boolean) => void;
  // Grows each time the page reloads in the background: the result and the season decks reload too (#735).
  refreshKey?: number;
  season: SeasonDetail;
}

// A result form reports whether it holds unsaved edits; the panel tracks them by form.
type ReportDirty = (form: string, isDirty: boolean) => void;

function useReportDirty(reportDirty: ReportDirty, form: string, isDirty: boolean) {
  useEffect(() => {
    reportDirty(form, isDirty);
    // A form that closes holds nothing unsaved.
    return () => reportDirty(form, false);
  }, [form, isDirty, reportDirty]);
}

export function MatchResultPanel({
  allowManagerControls = true,
  currentUserId,
  isResultEntryLocked = false,
  match,
  onRefresh,
  onResultChanged,
  onUnsavedChange,
  refreshKey = 0,
  season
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
  const [result, setResult] = useState<MatchResult | null>(null);
  // A result action's warning, and apart from it the result's load error, which a refresh that loads drops (#735).
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { cancelAction, confirmAction, confirmElements, isAwaitingConfirm } = useConfirmAction();
  const [isLoading, setIsLoading] = useState(!match.isBye);
  const [isMutating, setIsMutating] = useState(false);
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
  const [deckLoadError, setDeckLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (match.isBye) {
      setIsLoading(false);
      setResult(null);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setLoadError(null);
    const requestedAt = ++requests.current;
    void loadOptionalMatchResult(season.id, match.id)
      .then((loadedResult) => {
        if (isMounted) {
          setResult(loadedResult);
          setResultRequestedAt(requestedAt);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setLoadError(safeSeasonError(caught, "We could not load this match result."));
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
  }, [match.id, match.isBye, season.id]);

  // Counts the times this panel's result actions replaced the result, so a background reload begun before one never
  // shows an older result. A failed action replaces nothing, so a reload under way still lands and shows what changed.
  const ownActions = useRef(0);
  const shownRefresh = useRef(refreshKey);
  // A background reload (#735) shows no loading state; while a form holds unsaved input it keeps the result
  // that form was opened for, and the reload runs once the form is saved or closed. It also waits for the first
  // load to settle, so that load can never answer after it and undo it.
  useEffect(() => {
    if (refreshKey === shownRefresh.current || match.isBye || hasUnsavedChanges || isLoading) {
      return;
    }

    let isCurrent = true;
    const actionsBefore = ownActions.current;
    const requestedAt = ++requests.current;
    void loadOptionalMatchResult(season.id, match.id).then(
      (loadedResult) => {
        if (isCurrent && actionsBefore === ownActions.current) {
          shownRefresh.current = refreshKey;
          setLoadError(null);
          setResult(loadedResult);
          setResultRequestedAt(requestedAt);
        }
      },
      // Keep what is shown; the next focus tries again.
      () => undefined
    );

    return () => {
      isCurrent = false;
    };
  }, [hasUnsavedChanges, isLoading, match.id, match.isBye, refreshKey, season.id]);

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

  useEffect(() => {
    if (!currentUserId || isResultEntryLocked || match.isBye) {
      setDeckList(null);
      setDeckLoadError(null);
      return;
    }

    let isMounted = true;
    setDeckLoadError(null);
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
          setDeckLoadError("We could not load your season decks. You can still submit without one.");
        }
      });

    return () => {
      isMounted = false;
    };
    // deckChanges and refreshKey reload the decks in place (#735).
  }, [currentUserId, deckChanges, isResultEntryLocked, match.isBye, refreshKey, season.id]);

  // What the open confirm step's action was queued against: the result as shown then, and the season deck it sends.
  const queued = useRef<{ deckId: string | null; isDeckNamedByResult: boolean; revision: string } | null>(null);
  const entry = pendingEntry(result);
  const resultRevision = `${result?.status}:${entry?.id}:${entry?.updatedAt}`;
  // An open confirm step runs only what the player saw when they clicked (#735). Whenever it can run, before its
  // first run and again after a failed one, a newer result since, or a deck list showing that the deck it sends is
  // gone, closes it unrun and says why. A running action is never stopped, and nothing is sent in its place.
  useEffect(() => {
    if (!isAwaitingConfirm || queued.current === null) {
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
  }, [cancelAction, isAwaitingConfirm, resultRevision, seasonDecks]);

  const canManageResults = allowManagerControls && canManageSeasonResults(session, season);

  // Every result action confirms first and says when it worked (#361); a refused one keeps the step open
  // with the reason, and a stale one closes it and reloads as before. A stale one whose reload fails
  // keeps the step open with both reasons, and the form keeps its edits for a retry.
  // onSaved runs only once the confirmed change succeeded, so a form can stay open with its edits until then.
  // message may read the saved result, for an outcome the server chose (#638). sentDeckId is the season deck the
  // action sends, so the step closes if that deck goes away first (#735).
  function mutateResult(
    step: Omit<ConfirmActionRequest, "run" | "success">,
    action: () => Promise<MatchResult>,
    message: string | ((saved: MatchResult) => string),
    onSaved?: () => void,
    sentDeckId: string | null = null
  ) {
    queued.current = {
      deckId: sentDeckId,
      isDeckNamedByResult: sentDeckId !== null && sentDeckId === entry?.seasonDeckId,
      revision: resultRevision
    };
    confirmAction({
      ...step,
      run: async () => {
        setError(null);
        setLoadError(null);
        setIsMutating(true);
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
            throw new Error(safeSeasonError(caught, "We could not update this result."));
          }
          let reloaded: MatchResult | null;
          const reloadedAt = ++requests.current;
          try {
            reloaded = await loadOptionalMatchResult(season.id, match.id);
          } catch (reloadError) {
            throw new Error(`${reloadMessage} ${safeSeasonError(reloadError, "We could not load this match result.")}`);
          }
          ownActions.current += 1;
          setError(reloadMessage);
          setResult(reloaded);
          setResultRequestedAt(reloadedAt);
          return null;
        } finally {
          setIsMutating(false);
        }
      }
    });
  }

  function wonLine(winnerUserId: string | undefined, playerOneGameWins = 0, playerTwoGameWins = 0): string {
    const score = `${Math.max(playerOneGameWins, playerTwoGameWins)}-${Math.min(playerOneGameWins, playerTwoGameWins)}`;
    return `${winnerUserId ? playerNameById(match, winnerUserId) : "Nobody"} won ${score}`;
  }

  function resolveStep(payload: ResolveMatchResultPayload) {
    const submission = result?.submissions.find((candidate) => candidate.id === payload.submissionId);
    return submission
      ? {
          confirmLabel: "Resolve result",
          message: `Resolve this match with ${submissionOwnerName(match, submission)}'s submission?`,
          title: "Resolve result"
        }
      : {
          confirmLabel: "Save corrected result",
          message: `Save the corrected result: ${wonLine(payload.winnerUserId, payload.playerOneGameWins, payload.playerTwoGameWins)}?`,
          title: "Save corrected result"
        };
  }

  // Deck used sits above the result and lists the decks from this same result, so it is loaded once (#490).
  const deckUsedPanel = (
    <MatchDeckUsedPanel match={match} matchHasStarted={!isResultEntryLocked} result={result} seasonId={season.id} />
  );

  if (match.isBye) {
    return (
      <>
        {deckUsedPanel}
        <section className="box psl-tool-panel" aria-labelledby="match-result-heading">
          <h2 className="title is-5" id="match-result-heading">
            Result
          </h2>
          <div className="notification is-light">Byes do not have match results.</div>
        </section>
      </>
    );
  }

  return (
    <>
      {deckUsedPanel}
      <section className="box psl-tool-panel" aria-labelledby="match-result-heading">
        <div className="psl-section-header">
          <div>
            <h2 className="title is-5" id="match-result-heading">
              Result
            </h2>
            <p className="subtitle is-6">{resultStatusLabel(result)}</p>
          </div>
          <ResultStatusTag result={result} />
        </div>

        {confirmElements}
        {error || loadError ? <div className="notification is-warning is-light">{error ?? loadError}</div> : null}

        {!isLoading ? (
          <ResultBody
            currentUserId={currentUserId}
            deckLoadError={deckLoadError}
            isMutating={isMutating}
            isResultEntryLocked={isResultEntryLocked}
            match={match}
            onCancel={() =>
              mutateResult(
                {
                  confirmLabel: "Cancel match",
                  danger: true,
                  message: `Cancel this match with no points awarded? ${CANNOT_UNDO}`,
                  title: "Cancel match"
                },
                () => cancelMatch(season.id, match.id),
                "Match cancelled."
              )
            }
            onForfeit={(winnerUserId) =>
              mutateResult(
                {
                  confirmLabel: "Record forfeit",
                  danger: true,
                  message: `Record a forfeit win for ${playerNameById(match, winnerUserId)}? ${CANNOT_UNDO}`,
                  title: "Record forfeit"
                },
                () => forfeitMatch(season.id, match.id, { winnerUserId }),
                "Forfeit recorded."
              )
            }
            onReset={() =>
              mutateResult(
                {
                  confirmLabel: "Reset result",
                  danger: true,
                  message: `Reset this match's result and clear its entries? ${CANNOT_UNDO}`,
                  title: "Reset result"
                },
                () => resetMatchResult(season.id, match.id),
                "Result reset."
              )
            }
            onResolve={(payload, onSaved) =>
              mutateResult(
                resolveStep(payload),
                () => resolveMatchResult(season.id, match.id, payload),
                "Result resolved.",
                onSaved
              )
            }
            onSubmit={(payload) =>
              mutateResult(
                {
                  confirmLabel: "Submit result",
                  message: `Submit this result: ${wonLine(payload.winnerUserId, payload.playerOneGameWins, payload.playerTwoGameWins)}?`,
                  title: "Submit result"
                },
                () => submitMatchResult(season.id, match.id, payload),
                "Result submitted.",
                undefined,
                payload.seasonDeckId
              )
            }
            onEdit={(payload, onSaved) =>
              mutateResult(
                {
                  confirmLabel: "Save changes",
                  message: `Save your changed result: ${wonLine(payload.winnerUserId, payload.playerOneGameWins, payload.playerTwoGameWins)}?`,
                  title: "Save changes"
                },
                () => editMatchResult(season.id, match.id, payload),
                "Result updated.",
                onSaved,
                payload.seasonDeckId
              )
            }
            onWithdraw={() =>
              mutateResult(
                {
                  confirmLabel: "Withdraw result",
                  danger: true,
                  message: "Withdraw your result? You can enter it again.",
                  title: "Withdraw result"
                },
                () => withdrawMatchResult(season.id, match.id),
                "Result withdrawn."
              )
            }
            onConfirm={(payload) =>
              mutateResult(
                { confirmLabel: "Confirm result", message: "Confirm this result? It becomes final.", title: "Confirm result" },
                () => confirmMatchResult(season.id, match.id, payload),
                "Result confirmed.",
                undefined,
                payload.seasonDeckId
              )
            }
            onDispute={(payload) =>
              mutateResult(
                {
                  confirmLabel: "Submit dispute",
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
              )
            }
            reportDirty={reportDirty}
            result={result}
            seasonDecks={seasonDecks}
            showManagerControls={canManageResults}
          />
        ) : null}
      </section>
    </>
  );
}

// The server decides which decks this viewer may see (#452); Deck used shows only what it returns.
function MatchDeckUsedPanel({
  match,
  matchHasStarted,
  result,
  seasonId
}: {
  match: ScheduleMatch;
  matchHasStarted: boolean;
  result: MatchResult | null;
  seasonId: string;
}) {
  // The in-page pop-up, when the deck's own window (#475) was blocked or the screen is narrow.
  const [openDeck, setOpenDeck] = useState<{ playerName: string; submissionId: string; windowBlocked: boolean } | null>(
    null
  );
  const closeDeck = useCallback(() => setOpenDeck(null), []);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // A pending result without a submission this viewer may see counts as no result yet, as in ResultSummary.
  const hasResult = result !== null && (isFinalResult(result) || result.submissions.length > 0);
  // A forfeit or cancelled match has no deck played, even one a player chose.
  const submissions =
    result === null || result.status === "forfeit" || result.status === "cancelled" ? [] : result.submissions;
  // The pop-up follows its submission in the current result, so a new result listing the same deck keeps it open.
  const shownDeck = openDeck
    ? submissions.find((item) => item.id === openDeck.submissionId)?.submittedDeck ?? null
    : null;

  // A cancel, forfeit or reset took the open deck away: close the pop-up and focus the heading, as its link is gone.
  useEffect(() => {
    if (openDeck && !shownDeck) {
      setOpenDeck(null);
      headingRef.current?.focus();
    }
  }, [openDeck, shownDeck]);

  return (
    <section className="box psl-tool-panel" aria-labelledby="match-deck-used-heading">
      <h2 className="title is-5" id="match-deck-used-heading" ref={headingRef} tabIndex={-1}>
        Deck used
      </h2>
      {hasResult ? (
        <ul>
          {[match.playerOne, match.playerTwo].map((player) => {
            if (!player) {
              return null;
            }
            const name = playerName(player);
            const submission = submissions.find((item) => item.userId === player.id);
            const deck = submission?.submittedDeck;
            return (
              <li key={player.id}>
                {name}:{" "}
                {deck && submission ? (
                  <>
                    Deck:{" "}
                    <button
                      className="psl-result-deck-link"
                      onClick={(event) => {
                        // Safari does not focus a clicked button; the pop-up returns focus to the focused element.
                        event.currentTarget.focus();
                        const outcome = openViewerWindow(
                          "deck",
                          `/window/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(
                            match.id
                          )}/decks/${encodeURIComponent(submission.id)}?${new URLSearchParams({ player: name })}`
                        );
                        if (outcome !== "window") {
                          setOpenDeck({
                            playerName: name,
                            submissionId: submission.id,
                            windowBlocked: outcome === "blocked"
                          });
                        }
                      }}
                      type="button"
                    >
                      {deck.seasonDeckName}
                    </button>
                    <ResultDeckCurrentName currentName={deck.currentDeckName} name={deck.seasonDeckName} />
                  </>
                ) : (
                  deckUsedNote(result, submission)
                )}
                {/* The other player's answer to the entry, never a score of their own (#498). */}
                {submission ? ANSWER_LABELS[submission.kind] : null}
              </li>
            );
          })}
        </ul>
      ) : matchHasStarted ? (
        <div className="notification is-light">
          If you played a season deck, you can choose it when you submit your match result.
        </div>
      ) : (
        <div className="notification is-light">Deck used unlocks after the scheduled match time.</div>
      )}
      {openDeck && shownDeck ? (
        <SubmittedDeckModal
          deck={shownDeck}
          onClose={closeDeck}
          playerName={openDeck.playerName}
          windowBlocked={openDeck.windowBlocked}
        />
      ) : null}
    </section>
  );
}

const ANSWER_LABELS: Record<ResultSubmission["kind"], string | null> = {
  confirm: " · Confirmed",
  dispute: " · Disputed",
  entry: null
};

// What Deck used says for a player without a deck this viewer may open.
function deckUsedNote(result: MatchResult | null, submission: ResultSubmission | undefined): string {
  if (!submission) {
    // Only an open result still waits for a player's submission.
    return isFinalResult(result) ? "No deck submitted" : "Not submitted yet";
  }
  // A chosen deck without submittedDeck stays hidden from this viewer until the result is confirmed.
  return submission.hasDeck ? "Shown when the result is confirmed" : "No deck submitted";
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
        {!isLoading && !error && standings.length > 0 ? (
          <StandingsTable standings={standings} />
        ) : null}
      </div>
    </article>
  );
}

function ResultBody({
  currentUserId,
  deckLoadError,
  isMutating,
  isResultEntryLocked,
  match,
  onCancel,
  onConfirm,
  onDispute,
  onEdit,
  onForfeit,
  onReset,
  onResolve,
  onSubmit,
  onWithdraw,
  reportDirty,
  result,
  seasonDecks,
  showManagerControls
}: {
  currentUserId: string | null;
  deckLoadError: string | null;
  isMutating: boolean;
  isResultEntryLocked: boolean;
  match: ScheduleMatch;
  onCancel: () => void;
  onConfirm: (payload: AnswerMatchResultPayload) => void;
  onDispute: (payload: DisputeMatchResultPayload) => void;
  onEdit: (payload: ResultScorePayload, onSaved: () => void) => void;
  onForfeit: (winnerUserId: string) => void;
  onReset: () => void;
  onResolve: (payload: ResolveMatchResultPayload, onSaved?: () => void) => void;
  onSubmit: (payload: ResultScorePayload) => void;
  onWithdraw: () => void;
  reportDirty: ReportDirty;
  result: MatchResult | null;
  seasonDecks: ShownDecks | null;
  showManagerControls: boolean;
}) {
  const isParticipant = isMatchParticipant(match, currentUserId);
  // A match player acts on the result once the match time has passed (#498).
  const canAct = !isResultEntryLocked && match.status === "scheduled" && isParticipant;
  const entry = pendingEntry(result);
  const isOpen = result === null || result.status === "pending";
  const canEnter = canAct && isOpen && !entry;
  const deckWarning = deckLoadError ? <div className="notification is-warning is-light">{deckLoadError}</div> : null;

  return (
    <div className="psl-result-panel">
      {canAct && entry && result ? (
        entry.userId === currentUserId ? (
          <OwnEntry
            autoConfirmAt={result.autoConfirmAt}
            deckWarning={deckWarning}
            entry={entry}
            isSaving={isMutating}
            match={match}
            onEdit={onEdit}
            onWithdraw={onWithdraw}
            reportDirty={reportDirty}
            seasonDecks={seasonDecks}
          />
        ) : (
          <EntryAnswer
            autoConfirmAt={result.autoConfirmAt}
            deckWarning={deckWarning}
            entry={entry}
            isSaving={isMutating}
            match={match}
            onConfirm={onConfirm}
            onDispute={onDispute}
            reportDirty={reportDirty}
            seasonDecks={seasonDecks}
          />
        )
      ) : (
        <ResultSummary currentUserId={currentUserId} match={match} result={result} />
      )}
      {isResultEntryLocked && !isFinalResult(result) ? (
        <div className="notification is-light">Results unlock after the scheduled match time.</div>
      ) : null}
      {canEnter ? deckWarning : null}
      {canEnter ? (
        <ResultSubmissionForm
          isSaving={isMutating}
          match={match}
          onSubmit={onSubmit}
          reportDirty={reportDirty}
          seasonDecks={seasonDecks}
        />
      ) : null}
      {!isParticipant && match.status === "scheduled" && !showManagerControls ? (
        <p>Only match participants can submit results.</p>
      ) : null}
      {showManagerControls ? (
        <ManagerResultControls
          isSaving={isMutating}
          match={match}
          onCancel={onCancel}
          onForfeit={onForfeit}
          onReset={onReset}
          onResolve={onResolve}
          reportDirty={reportDirty}
          result={result}
        />
      ) : null}
    </div>
  );
}

function ResultSummary({
  currentUserId,
  match,
  result
}: {
  currentUserId?: string | null;
  match: ScheduleMatch;
  result: MatchResult | null;
}) {
  if (!result) {
    return <div className="notification is-light">No result submitted yet.</div>;
  }

  if (result.status === "cancelled") {
    return (
      <div className="notification is-light">
        <strong>Cancelled</strong>
        <p>This match was cancelled with no points awarded.</p>
      </div>
    );
  }

  if (result.status === "disputed") {
    return (
      <div className="psl-result-stack">
        <div className="notification is-warning is-light">
          <AlertTriangle aria-hidden="true" size={18} />
          <strong>Result dispute open</strong>
        </div>
        <SubmissionList currentUserId={currentUserId} match={match} submissions={result.submissions} />
      </div>
    );
  }

  if (result.status === "confirmed" || result.status === "forfeit") {
    return (
      <div className="psl-result-stack">
        <div className="notification is-success is-light">
          <CheckCircle2 aria-hidden="true" size={18} />
          <div>
            <strong>{result.status === "forfeit" ? "Forfeit result" : "Final result"}</strong>
            <p>{formatResultScore(match, result)}</p>
          </div>
        </div>
        {result.submissions.length > 0 ? (
          <SubmissionList currentUserId={currentUserId} match={match} submissions={result.submissions} />
        ) : null}
      </div>
    );
  }

  const entry = pendingEntry(result);
  if (entry) {
    // A manager, or a player before the match time, sees the entry waiting for its answer.
    return (
      <EntryNotice autoConfirmAt={result.autoConfirmAt} entry={entry} match={match} viewer="other" />
    );
  }

  return <div className="notification is-light">No result submitted yet.</div>;
}

// The entered result as each viewer reads it while it waits for the other player (#498).
function EntryNotice({
  autoConfirmAt,
  entry,
  match,
  viewer
}: {
  autoConfirmAt: string | null;
  entry: ResultSubmission;
  match: ScheduleMatch;
  viewer: "author" | "answerer" | "other";
}) {
  const outcome = formatEntryOutcome(match, entry);
  const deadline = autoConfirmAt ? formatMatchTime(autoConfirmAt) : null;
  const waiting = `Waiting for ${opponentName(match, entry.userId)} to confirm.${
    deadline ? ` It confirms automatically on ${deadline}, unless they dispute it.` : ""
  }`;
  return (
    <div className="notification is-info is-light">
      <strong>
        {viewer === "author"
          ? `You entered: ${outcome}`
          : `${submissionOwnerName(match, entry)} entered the result: ${outcome}`}
      </strong>
      {entry.note ? <p className="psl-result-note">{entry.note}</p> : null}
      {viewer === "answerer" ? (
        deadline ? (
          <p>{`It confirms automatically on ${deadline}, unless you dispute it.`}</p>
        ) : null
      ) : (
        <p>{waiting}</p>
      )}
    </div>
  );
}

function OwnEntry({
  autoConfirmAt,
  deckWarning,
  entry,
  isSaving,
  match,
  onEdit,
  onWithdraw,
  reportDirty,
  seasonDecks
}: {
  autoConfirmAt: string | null;
  deckWarning: ReactNode;
  entry: ResultSubmission;
  isSaving: boolean;
  match: ScheduleMatch;
  onEdit: (payload: ResultScorePayload, onSaved: () => void) => void;
  onWithdraw: () => void;
  reportDirty: ReportDirty;
  seasonDecks: ShownDecks | null;
}) {
  const [isEditing, setIsEditing] = useState(false);

  if (isEditing) {
    return (
      <>
        {deckWarning}
        {/* The editor and its edits stay through the confirm step's Cancel or an error; a saved edit closes it.
            A refresh replaces the entry only while the editor holds no edits, and the key then starts the editor
            again from the entry as it is now, so a save never sends the version it replaced (#735). */}
        <ResultSubmissionForm
          entry={entry}
          isSaving={isSaving}
          key={`${entry.id}:${entry.updatedAt}`}
          match={match}
          onCancel={() => setIsEditing(false)}
          onSubmit={(payload) => onEdit(payload, () => setIsEditing(false))}
          reportDirty={reportDirty}
          seasonDecks={seasonDecks}
        />
      </>
    );
  }

  return (
    <div className="psl-result-stack">
      <EntryNotice autoConfirmAt={autoConfirmAt} entry={entry} match={match} viewer="author" />
      <div className="buttons">
        <button className="button is-light" disabled={isSaving} onClick={() => setIsEditing(true)} type="button">
          <Pencil aria-hidden="true" size={17} />
          <span>Edit</span>
        </button>
        <button className="button is-light" disabled={isSaving} onClick={onWithdraw} type="button">
          <Undo2 aria-hidden="true" size={17} />
          <span>Withdraw</span>
        </button>
      </div>
    </div>
  );
}

function EntryAnswer({
  autoConfirmAt,
  deckWarning,
  entry,
  isSaving,
  match,
  onConfirm,
  onDispute,
  reportDirty,
  seasonDecks
}: {
  autoConfirmAt: string | null;
  deckWarning: ReactNode;
  entry: ResultSubmission;
  isSaving: boolean;
  match: ScheduleMatch;
  onConfirm: (payload: AnswerMatchResultPayload) => void;
  onDispute: (payload: DisputeMatchResultPayload) => void;
  reportDirty: ReportDirty;
  seasonDecks: ShownDecks | null;
}) {
  const [chosenDeckId, setSeasonDeckId] = useState("");
  const seasonDeckId = listedDeckId(chosenDeckId, seasonDecks);
  const [isDisputing, setIsDisputing] = useState(false);
  const [note, setNote] = useState("");
  // A chosen deck, or a dispute note while disputing, is an unsaved answer.
  useReportDirty(reportDirty, "answer", seasonDeckId !== "" || (isDisputing && note.trim() !== ""));
  // The answer names the entry as this player saw it, so an edit or withdrawal since is refused.
  const answer = { entryVersion: entry.updatedAt, seasonDeckId: seasonDeckId || null };

  return (
    <div className="psl-result-stack">
      <EntryNotice autoConfirmAt={autoConfirmAt} entry={entry} match={match} viewer="answerer" />
      {deckWarning}
      <form
        className="psl-result-form"
        onSubmit={(event) => {
          event.preventDefault();
          onDispute({ ...answer, note: note.trim() || null });
        }}
      >
        <DeckPlayedField matchId={match.id} onChange={setSeasonDeckId} seasonDecks={seasonDecks} value={seasonDeckId} />
        {isDisputing ? (
          <>
            <div className="field">
              <label className="label" htmlFor={`result-dispute-note-${match.id}`}>
                Note (optional)
              </label>
              <textarea
                className="textarea"
                id={`result-dispute-note-${match.id}`}
                maxLength={5000}
                onChange={(event) => setNote(event.target.value)}
                rows={3}
                value={note}
              />
            </div>
            <div className="buttons">
              <button className="button is-warning" disabled={isSaving} type="submit">
                <AlertTriangle aria-hidden="true" size={17} />
                <span>Submit dispute</span>
              </button>
              <button className="button is-light" disabled={isSaving} onClick={() => setIsDisputing(false)} type="button">
                <span>Cancel</span>
              </button>
            </div>
          </>
        ) : (
          <div className="buttons">
            <button className="button is-primary" disabled={isSaving} onClick={() => onConfirm(answer)} type="button">
              <CheckCircle2 aria-hidden="true" size={17} />
              <span>Confirm</span>
            </button>
            <button className="button is-light" disabled={isSaving} onClick={() => setIsDisputing(true)} type="button">
              <AlertTriangle aria-hidden="true" size={17} />
              <span>Dispute</span>
            </button>
          </div>
        )}
      </form>
    </div>
  );
}

function DeckPlayedField({
  deletedDeckName = null,
  matchId,
  onChange,
  savedDeck = null,
  seasonDecks,
  value
}: {
  // The entry's own deck, deleted since: no deck id, so the server keeps what it stored (#511).
  deletedDeckName?: string | null;
  matchId: string;
  onChange: (seasonDeckId: string) => void;
  // The entry's own deck, kept: offered under its saved name until a deck list has it (#735).
  savedDeck?: { id: string; name: string | null } | null;
  seasonDecks: ShownDecks | null;
  value: string;
}) {
  return (
    <div className="field">
      <label className="label" htmlFor={`result-deck-${matchId}`}>
        Deck played (optional)
      </label>
      <div className="select is-fullwidth">
        <select id={`result-deck-${matchId}`} onChange={(event) => onChange(event.target.value)} value={value}>
          <option value="">{deletedDeckName === null ? "No deck" : `${deletedDeckName} (deleted)`}</option>
          {(seasonDecks?.decks ?? []).map((deck) => (
            <option key={deck.id} value={deck.id}>
              {deck.name}
            </option>
          ))}
          {savedDeck && !seasonDecks?.decks.some((deck) => deck.id === savedDeck.id) ? (
            <option value={savedDeck.id}>{savedDeck.name}</option>
          ) : null}
        </select>
      </div>
    </div>
  );
}

function ResultSubmissionForm({
  entry,
  isSaving,
  match,
  onCancel,
  onSubmit,
  reportDirty,
  seasonDecks
}: {
  // Editing fills the form in with the entry.
  entry?: ResultSubmission;
  isSaving: boolean;
  match: ScheduleMatch;
  onCancel?: () => void;
  onSubmit: (payload: ResultScorePayload) => void;
  reportDirty: ReportDirty;
  seasonDecks: ShownDecks | null;
}) {
  const defaultWinner = entry?.winnerUserId ?? match.playerOne?.id ?? "";
  const defaultScore: ScoreChoice = entry ? entryScoreChoice(entry) : "2-0";
  const [winnerUserId, setWinnerUserId] = useState(defaultWinner);
  const [score, setScore] = useState<ScoreChoice>(defaultScore);
  const [note, setNote] = useState(entry?.note ?? "");
  const [chosenDeckId, setSeasonDeckId] = useState(entry?.seasonDeckId ?? "");
  // The deck shown and sent, and the entry's own, follow one rule, so a deck gone elsewhere never makes an untouched
  // form unsaved (#735).
  const seasonDeckId = listedDeckId(chosenDeckId, seasonDecks, chosenDeckId === entry?.seasonDeckId);
  const entryDeckId = listedDeckId(entry?.seasonDeckId ?? "", seasonDecks, true);
  useReportDirty(
    reportDirty,
    "entry",
    winnerUserId !== defaultWinner ||
      score !== defaultScore ||
      note !== (entry?.note ?? "") ||
      seasonDeckId !== entryDeckId
  );

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!winnerUserId) {
      return;
    }
    const scoreValues = scoreForWinner(match, winnerUserId, score);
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
    <form className="psl-result-form" onSubmit={handleSubmit}>
      <DeckPlayedField
        deletedDeckName={entry && entryDeckId === "" ? entry.seasonDeckName : null}
        matchId={match.id}
        onChange={setSeasonDeckId}
        savedDeck={entry && entryDeckId !== "" ? { id: entryDeckId, name: entry.seasonDeckName } : null}
        seasonDecks={seasonDecks}
        value={seasonDeckId}
      />
      <div className="field">
        <label className="label" htmlFor={`result-winner-${match.id}`}>
          Winner
        </label>
        <div className="select is-fullwidth">
          <select
            id={`result-winner-${match.id}`}
            onChange={(event) => setWinnerUserId(event.target.value)}
            value={winnerUserId}
          >
            {match.playerOne ? <option value={match.playerOne.id}>{playerName(match.playerOne)}</option> : null}
            {match.playerTwo ? <option value={match.playerTwo.id}>{playerName(match.playerTwo)}</option> : null}
          </select>
        </div>
      </div>
      <div className="field">
        <label className="label" htmlFor={`result-score-${match.id}`}>
          Score
        </label>
        <div className="select is-fullwidth">
          <select
            id={`result-score-${match.id}`}
            onChange={(event) => setScore(event.target.value as ScoreChoice)}
            value={score}
          >
            <option value="2-0">2-0</option>
            <option value="2-1">2-1</option>
          </select>
        </div>
      </div>
      <div className="field">
        <label className="label" htmlFor={`result-note-${match.id}`}>
          Result note
        </label>
        <textarea
          className="textarea"
          id={`result-note-${match.id}`}
          maxLength={5000}
          onChange={(event) => setNote(event.target.value)}
          rows={3}
          value={note}
        />
      </div>
      <div className="buttons">
        <button className="button is-primary" disabled={isSaving} type="submit">
          <Save aria-hidden="true" size={18} />
          <span>{entry ? "Save changes" : isSaving ? "Submitting result" : "Submit result"}</span>
        </button>
        {onCancel ? (
          <button className="button is-light" disabled={isSaving} onClick={onCancel} type="button">
            <span>Cancel</span>
          </button>
        ) : null}
      </div>
    </form>
  );
}

function ManagerResultControls({
  isSaving,
  match,
  onCancel,
  onForfeit,
  onReset,
  onResolve,
  reportDirty,
  result
}: {
  isSaving: boolean;
  match: ScheduleMatch;
  onCancel: () => void;
  onForfeit: (winnerUserId: string) => void;
  onReset: () => void;
  onResolve: (payload: ResolveMatchResultPayload, onSaved?: () => void) => void;
  reportDirty: ReportDirty;
  result: MatchResult | null;
}) {
  const defaultCorrectionWinner = match.playerOne?.id ?? "";
  const [correctionWinnerUserId, setCorrectionWinnerUserId] = useState(defaultCorrectionWinner);
  const [correctionScore, setCorrectionScore] = useState<ScoreChoice>("2-0");
  useReportDirty(reportDirty, "correction", correctionWinnerUserId !== defaultCorrectionWinner || correctionScore !== "2-0");
  const [forfeitWinnerUserId, setForfeitWinnerUserId] = useState(match.playerOne?.id ?? "");

  const correctionScoreValues = scoreForWinner(match, correctionWinnerUserId, correctionScore);

  return (
    <div className="psl-result-manager">
      <h3 className="title is-6">Commissioner controls</h3>
      {result?.status === "disputed" && result.submissions.length > 0 ? (
        <div className="psl-result-manager-actions">
          {/* A dispute row has no score, so only an entry is a result to pick (#498). */}
          {result.submissions.filter((submission) => submission.kind === "entry").map((submission) => (
            <button
              className="button is-primary is-light"
              disabled={isSaving}
              key={submission.id}
              onClick={() => onResolve({ submissionId: submission.id })}
              type="button"
            >
              <ShieldCheck aria-hidden="true" size={17} />
              <span>Resolve with {submissionOwnerName(match, submission)} submission</span>
            </button>
          ))}
        </div>
      ) : null}
      <form
        className="psl-result-manager-grid"
        onSubmit={(event) => {
          event.preventDefault();
          if (!correctionScoreValues) {
            return;
          }
          // A saved correction leaves the form as it started, so nothing is left unsaved.
          onResolve(
            {
              playerOneGameWins: correctionScoreValues.playerOneGameWins,
              playerTwoGameWins: correctionScoreValues.playerTwoGameWins,
              winnerUserId: correctionWinnerUserId
            },
            () => {
              setCorrectionWinnerUserId(defaultCorrectionWinner);
              setCorrectionScore("2-0");
            }
          );
        }}
      >
        <div className="field">
          <label className="label" htmlFor={`correction-winner-${match.id}`}>
            Correction winner
          </label>
          <div className="select is-fullwidth">
            <select
              id={`correction-winner-${match.id}`}
              onChange={(event) => setCorrectionWinnerUserId(event.target.value)}
              value={correctionWinnerUserId}
            >
              {match.playerOne ? <option value={match.playerOne.id}>{playerName(match.playerOne)}</option> : null}
              {match.playerTwo ? <option value={match.playerTwo.id}>{playerName(match.playerTwo)}</option> : null}
            </select>
          </div>
        </div>
        <div className="field">
          <label className="label" htmlFor={`correction-score-${match.id}`}>
            Correction score
          </label>
          <div className="select is-fullwidth">
            <select
              id={`correction-score-${match.id}`}
              onChange={(event) => setCorrectionScore(event.target.value as ScoreChoice)}
              value={correctionScore}
            >
              <option value="2-0">2-0</option>
              <option value="2-1">2-1</option>
            </select>
          </div>
        </div>
        <button className="button is-light" disabled={isSaving} type="submit">
          <CheckCircle2 aria-hidden="true" size={17} />
          <span>Save corrected result</span>
        </button>
      </form>
      <div className="psl-result-manager-actions">
        <label className="psl-inline-select-label" htmlFor={`forfeit-winner-${match.id}`}>
          <span>Forfeit winner</span>
          <span className="select">
            <select
              id={`forfeit-winner-${match.id}`}
              onChange={(event) => setForfeitWinnerUserId(event.target.value)}
              value={forfeitWinnerUserId}
            >
              {match.playerOne ? <option value={match.playerOne.id}>{playerName(match.playerOne)}</option> : null}
              {match.playerTwo ? <option value={match.playerTwo.id}>{playerName(match.playerTwo)}</option> : null}
            </select>
          </span>
        </label>
        <button
          className="button is-light"
          disabled={isSaving || !forfeitWinnerUserId}
          onClick={() => onForfeit(forfeitWinnerUserId)}
          type="button"
        >
          <Ban aria-hidden="true" size={17} />
          <span>Record forfeit</span>
        </button>
        <button className="button is-light" disabled={isSaving} onClick={onReset} type="button">
          <RefreshCcw aria-hidden="true" size={17} />
          <span>Reset result</span>
        </button>
        <button className="button is-light" disabled={isSaving} onClick={onCancel} type="button">
          <XCircle aria-hidden="true" size={17} />
          <span>Cancel match</span>
        </button>
      </div>
    </div>
  );
}

function SubmissionList({
  currentUserId,
  match,
  submissions
}: {
  currentUserId?: string | null;
  match: ScheduleMatch;
  submissions: ResultSubmission[];
}) {
  // The decks played show in Deck used above, not under each submission (#490).
  return (
    <div className="psl-result-submission-list">
      {submissions.map((submission) => {
        const ownerName = submissionOwnerName(match, submission);
        const isOwn = submission.userId === currentUserId;
        // A confirmation or a dispute answers the entry; it shows as such, not as a score (#498).
        const isEntry = submission.kind === "entry";
        return (
          <article className="psl-result-submission" key={submission.id}>
            <div>
              <h3>
                {isEntry ? (isOwn ? "Your submitted result" : `${ownerName} submitted`) : isOwn ? "You" : ownerName}
              </h3>
              <p>
                {isEntry
                  ? formatSubmissionScore(match, submission)
                  : submission.kind === "confirm"
                    ? "Confirmed"
                    : "Disputed"}
              </p>
            </div>
            {submission.note ? <p className="psl-result-note">{submission.note}</p> : null}
          </article>
        );
      })}
    </div>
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

function ResultStatusTag({ result }: { result: MatchResult | null }) {
  const label = resultStatusLabel(result);
  const className =
    result?.status === "confirmed" || result?.status === "forfeit"
      ? "tag is-success is-light"
      : result?.status === "disputed"
        ? "tag is-warning is-light"
        : result?.status === "cancelled"
          ? "tag is-dark is-light"
          : "tag is-info is-light";
  return <span className={className}>{label}</span>;
}

// As the server allows: the season's commissioner or an Admin. Every member has results.write, so it is not enough (#545).
function canManageSeasonResults(
  session: ReturnType<typeof useAuthSession>,
  season: SeasonDetail
): boolean {
  if (season.currentUserRole === "commissioner") {
    return true;
  }
  return session.status === "authenticated" && session.user.roles.includes("admin");
}

async function loadOptionalMatchResult(
  seasonId: string,
  matchId: string
): Promise<MatchResult | null> {
  try {
    return await loadMatchResult(seasonId, matchId);
  } catch (caught) {
    if (caught instanceof ApiClientError && caught.code === "result_not_found") {
      return null;
    }
    throw caught;
  }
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
  return (
    result?.status === "cancelled" || result?.status === "confirmed" || result?.status === "forfeit"
  );
}

function isMatchParticipant(match: ScheduleMatch, userId: string | null): boolean {
  return Boolean(userId && (match.playerOne?.id === userId || match.playerTwo?.id === userId));
}

function resultStatusLabel(result: MatchResult | null): string {
  if (!result) {
    return "Not submitted";
  }
  return formatLifecyclePhase(result.status);
}

function formatResultScore(match: ScheduleMatch, result: MatchResult): string {
  if (result.status === "cancelled") {
    return "Cancelled";
  }
  if (
    !result.winnerUserId ||
    result.playerOneGameWins === null ||
    result.playerTwoGameWins === null
  ) {
    return "Pending";
  }
  return `${playerNameById(match, result.winnerUserId)} wins ${winnerFirstScore(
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

function formatSubmissionScore(match: ScheduleMatch, submission: ResultSubmission): string {
  const score = submissionScore(match, submission);
  return score ? `${score.winner} wins ${score.score}` : "No score";
}

// "MrGrinch won 2-0", as the entered result reads (#498).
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
