import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ClipboardList,
  RefreshCcw,
  Save,
  ShieldCheck,
  XCircle
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";

import { ApiClientError } from "../../api/client";
import { SeasonDeckSummary, loadSeasonDecks } from "../../api/decks";
import {
  MatchResult,
  ResolveMatchResultPayload,
  ResultSubmission,
  ScheduleMatch,
  SeasonDetail,
  StandingRow,
  cancelMatch,
  forfeitMatch,
  loadMatchResult,
  loadSeasonStandings,
  resetMatchResult,
  resolveMatchResult,
  submitMatchResult
} from "../../api/seasons";
import { useAuthSession } from "../../app/AuthSessionContext";
import { openViewerWindow } from "../../app/viewerWindows";
import { playerName } from "../../app/playerName";
import { formatLifecyclePhase } from "../seasons/seasonSettings";
import { ToastNotification } from "../../components/ToastNotification";
import { hasPermission } from "../../auth/permissions";
import { safeSeasonError } from "../seasons/seasonErrors";
import { SubmittedDeckModal } from "./SubmittedDeckModal";

type ScoreChoice = "2-0" | "2-1";

interface MatchResultPanelProps {
  allowManagerControls?: boolean;
  currentUserId: string | null;
  isResultEntryLocked?: boolean;
  match: ScheduleMatch;
  season: SeasonDetail;
}

export function MatchResultPanel({
  allowManagerControls = true,
  currentUserId,
  isResultEntryLocked = false,
  match,
  season
}: MatchResultPanelProps) {
  const session = useAuthSession();
  const [result, setResult] = useState<MatchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(!match.isBye);
  const [isMutating, setIsMutating] = useState(false);
  const [seasonDecks, setSeasonDecks] = useState<SeasonDeckSummary[]>([]);
  const [deckLoadError, setDeckLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (match.isBye) {
      setIsLoading(false);
      setResult(null);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void loadOptionalMatchResult(season.id, match.id)
      .then((loadedResult) => {
        if (isMounted) {
          setResult(loadedResult);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load this match result."));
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

  useEffect(() => {
    if (!currentUserId || isResultEntryLocked || match.isBye) {
      setSeasonDecks([]);
      setDeckLoadError(null);
      return;
    }

    let isMounted = true;
    setDeckLoadError(null);
    void loadSeasonDecks(season.id, currentUserId)
      .then((loadedDecks) => {
        if (isMounted) {
          setSeasonDecks(loadedDecks);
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
  }, [currentUserId, isResultEntryLocked, match.isBye, season.id]);

  const canManageResults = allowManagerControls && canManageSeasonResults(session, season);

  async function mutateResult(action: () => Promise<MatchResult>, message: string) {
    setError(null);
    setSuccess(null);
    setIsMutating(true);
    try {
      setResult(await action());
      setSuccess(message);
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not update this result."));
    } finally {
      setIsMutating(false);
    }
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

        {success ? (
          <ToastNotification onDismiss={() => setSuccess(null)} tone="success">
            {success}
          </ToastNotification>
        ) : null}
        {error ? <div className="notification is-warning is-light">{error}</div> : null}

        {!isLoading ? (
          <ResultBody
            currentUserId={currentUserId}
            deckLoadError={deckLoadError}
            isMutating={isMutating}
            isResultEntryLocked={isResultEntryLocked}
            match={match}
            onCancel={() =>
              mutateResult(() => cancelMatch(season.id, match.id), "Match cancelled.")
            }
            onForfeit={(winnerUserId) =>
              mutateResult(
                () => forfeitMatch(season.id, match.id, { winnerUserId }),
                "Forfeit recorded."
              )
            }
            onReset={() =>
              mutateResult(() => resetMatchResult(season.id, match.id), "Result reset.")
            }
            onResolve={(payload) =>
              mutateResult(
                () => resolveMatchResult(season.id, match.id, payload),
                "Result resolved."
              )
            }
            onSubmit={(payload) =>
              mutateResult(
                () => submitMatchResult(season.id, match.id, payload),
                "Result submitted."
              )
            }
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
                          )}/decks/${encodeURIComponent(submission.id)}`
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
                    {/* The deck as it is called now, after a rename (#466); a deck that is gone has no current name. */}
                    {deck.currentDeckName !== null && deck.currentDeckName !== deck.seasonDeckName ? (
                      <>
                        {" "}
                        <small className="psl-result-note">(now {deck.currentDeckName})</small>
                      </>
                    ) : null}
                  </>
                ) : (
                  deckUsedNote(result, submission)
                )}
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

// What Deck used says for a player without a deck this viewer may open.
function deckUsedNote(result: MatchResult | null, submission: ResultSubmission | undefined): string {
  if (!submission) {
    // Only an open result still waits for a player's submission.
    return isFinalResult(result) ? "No deck submitted" : "Not submitted yet";
  }
  // A chosen deck without submittedDeck stays hidden from this viewer until the result is confirmed.
  return submission.seasonDeckId ? "Shown when the result is confirmed" : "No deck submitted";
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
  onForfeit,
  onReset,
  onResolve,
  onSubmit,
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
  onForfeit: (winnerUserId: string) => void;
  onReset: () => void;
  onResolve: (payload: ResolveMatchResultPayload) => void;
  onSubmit: (payload: {
    note: string | null;
    playerOneGameWins: number;
    playerTwoGameWins: number;
    seasonDeckId: string | null;
    winnerUserId: string;
  }) => void;
  result: MatchResult | null;
  seasonDecks: SeasonDeckSummary[];
  showManagerControls: boolean;
}) {
  const ownSubmission = result?.submissions.find((submission) => submission.userId === currentUserId);
  const canSubmit =
    !isResultEntryLocked &&
    Boolean(currentUserId) &&
    match.status === "scheduled" &&
    !ownSubmission &&
    !isFinalResult(result) &&
    isMatchParticipant(match, currentUserId);

  return (
    <div className="psl-result-panel">
      <ResultSummary currentUserId={currentUserId} match={match} result={result} />
      {ownSubmission ? (
        <div className="notification is-info is-light">Your submitted result is locked.</div>
      ) : null}
      {isResultEntryLocked && !isFinalResult(result) ? (
        <div className="notification is-light">Results unlock after the scheduled match time.</div>
      ) : null}
      {deckLoadError && canSubmit ? <div className="notification is-warning is-light">{deckLoadError}</div> : null}
      {canSubmit ? (
        <ResultSubmissionForm
          isSaving={isMutating}
          match={match}
          onSubmit={onSubmit}
          seasonDecks={seasonDecks}
        />
      ) : null}
      {!canSubmit && !ownSubmission && match.status === "scheduled" && !showManagerControls ? (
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

  if (result.submissions.length > 0) {
    return (
      <div className="psl-result-stack">
        <div className="notification is-info is-light">Waiting for opponent submission.</div>
        <SubmissionList currentUserId={currentUserId} match={match} submissions={result.submissions} />
      </div>
    );
  }

  return <div className="notification is-light">No result submitted yet.</div>;
}

function ResultSubmissionForm({
  isSaving,
  match,
  onSubmit,
  seasonDecks
}: {
  isSaving: boolean;
  match: ScheduleMatch;
  onSubmit: (payload: {
    note: string | null;
    playerOneGameWins: number;
    playerTwoGameWins: number;
    seasonDeckId: string | null;
    winnerUserId: string;
  }) => void;
  seasonDecks: SeasonDeckSummary[];
}) {
  const defaultWinner = match.playerOne?.id ?? "";
  const [winnerUserId, setWinnerUserId] = useState(defaultWinner);
  const [score, setScore] = useState<ScoreChoice>("2-0");
  const [note, setNote] = useState("");
  const [seasonDeckId, setSeasonDeckId] = useState("");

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
      <div className="field">
        <label className="label" htmlFor={`result-deck-${match.id}`}>
          Deck played (optional)
        </label>
        <div className="select is-fullwidth">
          <select
            id={`result-deck-${match.id}`}
            onChange={(event) => setSeasonDeckId(event.target.value)}
            value={seasonDeckId}
          >
            <option value="">No deck</option>
            {seasonDecks.map((deck) => (
              <option key={deck.id} value={deck.id}>
                {deck.name}
              </option>
            ))}
          </select>
        </div>
      </div>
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
      <button className="button is-primary" disabled={isSaving} type="submit">
        <Save aria-hidden="true" size={18} />
        <span>{isSaving ? "Submitting result" : "Submit result"}</span>
      </button>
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
  result
}: {
  isSaving: boolean;
  match: ScheduleMatch;
  onCancel: () => void;
  onForfeit: (winnerUserId: string) => void;
  onReset: () => void;
  onResolve: (payload: ResolveMatchResultPayload) => void;
  result: MatchResult | null;
}) {
  const [correctionWinnerUserId, setCorrectionWinnerUserId] = useState(match.playerOne?.id ?? "");
  const [correctionScore, setCorrectionScore] = useState<ScoreChoice>("2-0");
  const [forfeitWinnerUserId, setForfeitWinnerUserId] = useState(match.playerOne?.id ?? "");

  const correctionScoreValues = scoreForWinner(match, correctionWinnerUserId, correctionScore);

  return (
    <div className="psl-result-manager">
      <h3 className="title is-6">Commissioner controls</h3>
      {result?.status === "disputed" && result.submissions.length > 0 ? (
        <div className="psl-result-manager-actions">
          {result.submissions.map((submission) => (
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
          onResolve({
            playerOneGameWins: correctionScoreValues.playerOneGameWins,
            playerTwoGameWins: correctionScoreValues.playerTwoGameWins,
            winnerUserId: correctionWinnerUserId
          });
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
        return (
          <article className="psl-result-submission" key={submission.id}>
            <div>
              <h4>{submission.userId === currentUserId ? "Your submitted result" : `${ownerName} submitted`}</h4>
              <p>{formatSubmissionScore(match, submission)}</p>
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

function canManageSeasonResults(
  session: ReturnType<typeof useAuthSession>,
  season: SeasonDetail
): boolean {
  if (season.currentUserRole === "commissioner") {
    return true;
  }
  if (session.status !== "authenticated") {
    return false;
  }
  return (
    session.user.roles.includes("admin") || hasPermission(session.user.permissions, "results.write")
  );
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
    match,
    result.winnerUserId,
    result.playerOneGameWins,
    result.playerTwoGameWins
  )}`;
}

function formatSubmissionScore(match: ScheduleMatch, submission: ResultSubmission): string {
  return `${playerNameById(match, submission.winnerUserId)} wins ${winnerFirstScore(
    match,
    submission.winnerUserId,
    submission.playerOneGameWins,
    submission.playerTwoGameWins
  )}`;
}

function winnerFirstScore(
  match: ScheduleMatch,
  winnerUserId: string,
  playerOneGameWins: number,
  playerTwoGameWins: number
): string {
  return winnerUserId === match.playerTwo?.id
    ? `${playerTwoGameWins}-${playerOneGameWins}`
    : `${playerOneGameWins}-${playerTwoGameWins}`;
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
