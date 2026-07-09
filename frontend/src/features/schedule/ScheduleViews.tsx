import {
  CalendarDays,
  CheckCircle2,
  Clock,
  Plus,
  Rocket,
  Save,
  Shuffle,
  Trash2,
  Wand2,
  XCircle
} from "lucide-react";
import { FormEvent, useContext, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  PlayoffMatch,
  SeasonDetail,
  SeasonParticipant,
  SeasonSchedule,
  ScheduleMatch,
  ScheduleValidation,
  generateDraftSchedule,
  loadPlayoffBracket,
  loadSeason,
  loadSeasonParticipants,
  loadSeasonSchedule,
  publishSeasonSchedule,
  replaceDraftSchedule,
  setScheduleAgreedTime,
  shuffleDraftSchedule
} from "../../api/seasons";
import { NavbarTitleContext } from "../../app/AppShell";
import { useAuthSession } from "../../app/AuthSessionContext";
import { ToastNotification } from "../../components/ToastNotification";
import { MatchResultPanel } from "../results/ResultsViews";
import { safeSeasonError } from "../seasons/seasonErrors";

type DraftRowKind = "bye" | "match";

interface DraftRow {
  byeUserId: string;
  id: string;
  kind: DraftRowKind;
  playerOneUserId: string;
  playerTwoUserId: string;
  roundNumber: string;
}

interface LocalValidation {
  blockers: string[];
  expectedPairings: number;
  expectedRounds: number;
  isValid: boolean;
}

export function CommissionerScheduleSection({
  participants,
  season
}: {
  participants: SeasonParticipant[];
  season: SeasonDetail;
}) {
  const [draftSchedule, setDraftSchedule] = useState<SeasonSchedule | null>(null);
  const [publishedSchedule, setPublishedSchedule] = useState<SeasonSchedule | null>(null);
  const [draftRows, setDraftRows] = useState<DraftRow[]>([]);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);

  const activeParticipants = useMemo(
    () => participants.filter((participant) => participant.status === "active"),
    [participants]
  );
  const localValidation = useMemo(
    () => validateManualDraftRows(draftRows, activeParticipants),
    [activeParticipants, draftRows]
  );
  const canReplaceDraft = draftSchedule === null || replaceExisting;
  const publishValidation = draftSchedule?.validation ?? localValidation;
  const publishReady = Boolean(draftSchedule && publishValidation.isValid);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void Promise.all([
      loadOptionalSchedule(season.id, "draft"),
      loadOptionalSchedule(season.id, "published")
    ])
      .then(([loadedDraft, loadedPublished]) => {
        if (!isMounted) {
          return;
        }
        setDraftSchedule(loadedDraft);
        setPublishedSchedule(loadedPublished);
        setDraftRows(loadedDraft ? draftRowsFromSchedule(loadedDraft) : []);
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load schedules."));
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
  }, [season.id]);

  async function handleGenerateDraft() {
    await mutateSchedule(async () => {
      const schedule = await generateDraftSchedule(season.id, draftSchedule !== null);
      updateDraft(schedule);
      setSuccess("Draft schedule generated.");
    });
  }

  async function handleShuffleDraft() {
    await mutateSchedule(async () => {
      const schedule = await shuffleDraftSchedule(season.id, draftSchedule !== null);
      updateDraft(schedule);
      setSuccess("Draft schedule shuffled.");
    });
  }

  async function handleSaveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!localValidation.isValid) {
      setError("Fix schedule validation blockers before saving the draft.");
      setSuccess(null);
      return;
    }

    await mutateSchedule(async () => {
      const schedule = await replaceDraftSchedule(season.id, {
        byes: draftRows
          .filter((row) => row.kind === "bye")
          .map((row) => ({
            roundNumber: Number(row.roundNumber),
            userId: row.byeUserId
          })),
        matches: draftRows
          .filter((row) => row.kind === "match")
          .map((row) => ({
            playerOneUserId: row.playerOneUserId,
            playerTwoUserId: row.playerTwoUserId,
            roundNumber: Number(row.roundNumber)
          })),
        replaceExisting: draftSchedule !== null
      });
      updateDraft(schedule);
      setSuccess("Manual draft saved.");
    });
  }

  async function handlePublishSchedule() {
    await mutateSchedule(async () => {
      const schedule = await publishSeasonSchedule(season.id);
      setPublishedSchedule(schedule);
      setDraftSchedule(null);
      setDraftRows([]);
      setReplaceExisting(false);
      setSuccess("Schedule published.");
    });
  }

  async function mutateSchedule(action: () => Promise<void>) {
    setError(null);
    setSuccess(null);
    setIsMutating(true);
    try {
      await action();
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not update the schedule."));
    } finally {
      setIsMutating(false);
    }
  }

  function updateDraft(schedule: SeasonSchedule) {
    setDraftSchedule(schedule);
    setDraftRows(draftRowsFromSchedule(schedule));
    setReplaceExisting(false);
  }

  function updateRow(rowId: string, patch: Partial<DraftRow>) {
    setDraftRows((current) =>
      current.map((row) => (row.id === rowId ? { ...row, ...patch } : row))
    );
  }

  function addRow(kind: DraftRowKind) {
    setDraftRows((current) => [
      ...current,
      {
        byeUserId: "",
        id: `manual-${Date.now()}-${current.length}`,
        kind,
        playerOneUserId: "",
        playerTwoUserId: "",
        roundNumber: String(nextRoundNumber(current))
      }
    ]);
  }

  function removeRow(rowId: string) {
    setDraftRows((current) => current.filter((row) => row.id !== rowId));
  }

  return (
    <div className="psl-commissioner-section-stack">
      <section className="psl-commissioner-panel" aria-labelledby="schedule-management-heading">
        <div className="psl-section-header">
          <div>
            <h2 className="title is-4" id="schedule-management-heading">
              Schedule management
            </h2>
            <p className="subtitle is-6">Draft, validate, publish, and review season matches.</p>
          </div>
          <span className={`tag ${publishReady ? "is-success is-light" : "is-warning is-light"}`}>
            {publishReady ? "Publish ready" : "Draft not publish ready"}
          </span>
        </div>

        {error ? <div className="notification is-warning is-light">{error}</div> : null}
        {success ? (
          <ToastNotification onDismiss={() => setSuccess(null)} tone="success">
            {success}
          </ToastNotification>
        ) : null}

        <div className="psl-schedule-action-row">
          <button
            className="button is-primary"
            disabled={isLoading || isMutating || !canReplaceDraft}
            onClick={handleGenerateDraft}
            type="button"
          >
            <Wand2 aria-hidden="true" size={18} />
            <span>Generate draft</span>
          </button>
          <button
            className="button is-light"
            disabled={isLoading || isMutating || !canReplaceDraft}
            onClick={handleShuffleDraft}
            type="button"
          >
            <Shuffle aria-hidden="true" size={18} />
            <span>Shuffle draft</span>
          </button>
          <button
            className="button is-primary"
            disabled={isLoading || isMutating || !publishReady}
            onClick={handlePublishSchedule}
            type="button"
          >
            <Rocket aria-hidden="true" size={18} />
            <span>Publish schedule</span>
          </button>
        </div>

        {draftSchedule ? (
          <label className="checkbox psl-schedule-replace-check">
            <input
              checked={replaceExisting}
              onChange={(event) => setReplaceExisting(event.target.checked)}
              type="checkbox"
            />{" "}
            Confirm draft replacement. Generating or shuffling replaces the current draft.
          </label>
        ) : null}

        {draftSchedule?.warnings.length ? (
          <div className="notification is-warning is-light">
            {draftSchedule.warnings.map(formatValidationBlocker).join(" ")}
          </div>
        ) : null}
      </section>

      <section className="psl-commissioner-panel" aria-labelledby="manual-schedule-heading">
        <div className="psl-section-header">
          <div>
            <h2 className="title is-5" id="manual-schedule-heading">
              Manual editor
            </h2>
            <p className="subtitle is-6">Changes stay draft-only until publish.</p>
          </div>
          <div className="buttons">
            <button className="button is-light" onClick={() => addRow("match")} type="button">
              <Plus aria-hidden="true" size={18} />
              <span>Add match</span>
            </button>
            <button className="button is-light" onClick={() => addRow("bye")} type="button">
              <Plus aria-hidden="true" size={18} />
              <span>Add bye</span>
            </button>
          </div>
        </div>

        <ScheduleValidationPanel validation={localValidation} />

        <form onSubmit={handleSaveDraft}>
          <div className="psl-schedule-editor-list">
            {draftRows.length === 0 ? (
              <div className="notification is-light">No draft rows yet.</div>
            ) : (
              draftRows.map((row, index) => (
                <DraftRowEditor
                  index={index}
                  key={row.id}
                  onRemove={() => removeRow(row.id)}
                  onUpdate={(patch) => updateRow(row.id, patch)}
                  participants={activeParticipants}
                  row={row}
                />
              ))
            )}
          </div>
          <button
            className="button is-primary mt-3"
            disabled={isMutating || !localValidation.isValid || draftRows.length === 0}
            type="submit"
          >
            <Save aria-hidden="true" size={18} />
            <span>Save manual draft</span>
          </button>
        </form>
      </section>

      <section className="psl-commissioner-panel" aria-labelledby="draft-schedule-heading">
        <h2 className="title is-5" id="draft-schedule-heading">
          Draft schedule
        </h2>
        {draftSchedule ? (
          <ScheduleTable schedule={draftSchedule} />
        ) : (
          <div className="notification is-light">No draft schedule exists.</div>
        )}
      </section>

      <section className="psl-commissioner-panel" aria-labelledby="published-schedule-heading">
        <h2 className="title is-5" id="published-schedule-heading">
          Published schedule
        </h2>
        {publishedSchedule ? (
          <ScheduleTable schedule={publishedSchedule} />
        ) : (
          <div className="notification is-light">No published schedule exists.</div>
        )}
      </section>
    </div>
  );
}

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
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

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

  async function handleSaveAgreedTime(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!seasonId || !match) {
      return;
    }

    setError(null);
    setSuccess(null);
    setIsSaving(true);
    try {
      const updatedMatch = await setScheduleAgreedTime(
        seasonId,
        match.id,
        toApiDatetime(agreedTimeInput)
      );
      setMatch(updatedMatch);
      setAgreedTimeInput(toDatetimeLocalValue(updatedMatch.agreedMatchTimeAt));
      setSuccess("Agreed time saved.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not save the agreed match time."));
    } finally {
      setIsSaving(false);
    }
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

        {success ? (
          <ToastNotification onDismiss={() => setSuccess(null)} tone="success">
            {success}
          </ToastNotification>
        ) : null}
        {error ? <div className="notification is-warning is-light">{error}</div> : null}

        <section className="box psl-tool-panel" aria-labelledby="match-details-heading">
          <h2 className="title is-5" id="match-details-heading">
            {match.roundLabel}
          </h2>
          <div className="psl-match-detail-grid">
            <ScheduleDetail label="Status" value={formatLifecyclePhase(match.status)} />
            <ScheduleDetail label="Round start" value={formatDateValue(match.roundStartDate)} />
            <ScheduleDetail label="Agreed time" value={formatDateTime(match.agreedMatchTimeAt)} />
          </div>
        </section>

        <section className="box psl-tool-panel" aria-labelledby="agreed-time-heading">
          <h2 className="title is-5" id="agreed-time-heading">
            Match date and time
          </h2>
          {canEditAgreedTime ? (
            <form className="psl-inline-search" onSubmit={handleSaveAgreedTime}>
              <div className="field is-flex-grow-1">
                <label className="label" htmlFor="agreed-match-time">
                  Agreed match time
                </label>
                <input
                  className="input"
                  id="agreed-match-time"
                  onChange={(event) => setAgreedTimeInput(event.target.value)}
                  type="datetime-local"
                  value={agreedTimeInput}
                />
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

        <MatchDeckUsedPanel matchHasStarted={matchHasStarted} />

        <MatchResultPanel
          allowManagerControls={backToCommissioner}
          currentUserId={currentUserId}
          isResultEntryLocked={!matchHasStarted}
          match={match}
          season={season}
        />
      </div>
    </section>
  );
}

function DraftRowEditor({
  index,
  onRemove,
  onUpdate,
  participants,
  row
}: {
  index: number;
  onRemove: () => void;
  onUpdate: (patch: Partial<DraftRow>) => void;
  participants: SeasonParticipant[];
  row: DraftRow;
}) {
  return (
    <article className="psl-schedule-editor-row" aria-label={`Draft row ${index + 1}`}>
      <div className="field">
        <label className="label" htmlFor={`${row.id}-kind`}>
          Type
        </label>
        <div className="select is-fullwidth">
          <select
            id={`${row.id}-kind`}
            onChange={(event) => onUpdate({ kind: event.target.value as DraftRowKind })}
            value={row.kind}
          >
            <option value="match">Match</option>
            <option value="bye">Bye</option>
          </select>
        </div>
      </div>
      <div className="field">
        <label className="label" htmlFor={`${row.id}-round`}>
          Round
        </label>
        <input
          className="input"
          id={`${row.id}-round`}
          min={1}
          onChange={(event) => onUpdate({ roundNumber: event.target.value })}
          type="number"
          value={row.roundNumber}
        />
      </div>
      {row.kind === "match" ? (
        <>
          <ParticipantSelect
            id={`${row.id}-player-one`}
            label="Player one"
            onChange={(playerOneUserId) => onUpdate({ playerOneUserId })}
            participants={participants}
            value={row.playerOneUserId}
          />
          <ParticipantSelect
            id={`${row.id}-player-two`}
            label="Player two"
            onChange={(playerTwoUserId) => onUpdate({ playerTwoUserId })}
            participants={participants}
            value={row.playerTwoUserId}
          />
        </>
      ) : (
        <ParticipantSelect
          id={`${row.id}-bye-player`}
          label="Bye player"
          onChange={(byeUserId) => onUpdate({ byeUserId })}
          participants={participants}
          value={row.byeUserId}
        />
      )}
      <div className="field psl-schedule-row-action">
        <button className="button is-danger is-light" onClick={onRemove} type="button">
          <Trash2 aria-hidden="true" size={16} />
          <span>Remove</span>
        </button>
      </div>
    </article>
  );
}

function ParticipantSelect({
  id,
  label,
  onChange,
  participants,
  value
}: {
  id: string;
  label: string;
  onChange: (value: string) => void;
  participants: SeasonParticipant[];
  value: string;
}) {
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className="select is-fullwidth">
        <select id={id} onChange={(event) => onChange(event.target.value)} value={value}>
          <option value="">Select participant</option>
          {participants.map((participant) => (
            <option key={participant.user.id} value={participant.user.id}>
              {participantLabel(participant)}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function ScheduleValidationPanel({ validation }: { validation: LocalValidation | ScheduleValidation }) {
  const Icon = validation.isValid ? CheckCircle2 : XCircle;
  return (
    <div className="psl-schedule-validation" aria-label="Schedule validation">
      <div className={validation.isValid ? "has-text-success" : "has-text-danger"}>
        <Icon aria-hidden="true" size={18} />
        <strong>{validation.isValid ? "No validation blockers" : "Validation blockers"}</strong>
      </div>
      <p>
        Expected rounds: {validation.expectedRounds}. Expected pairings:{" "}
        {validation.expectedPairings}.
      </p>
      {validation.blockers.length === 0 ? (
        <p>No schedule blockers.</p>
      ) : (
        <ul>
          {validation.blockers.map((blocker) => (
            <li key={blocker}>{formatValidationBlocker(blocker)}</li>
          ))}
        </ul>
      )}
    </div>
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

function MatchDeckUsedPanel({ matchHasStarted }: { matchHasStarted: boolean }) {
  return (
    <section className="box psl-tool-panel" aria-labelledby="match-deck-used-heading">
      <h2 className="title is-5" id="match-deck-used-heading">
        Deck used
      </h2>
      {matchHasStarted ? (
        <div className="notification is-light">
          Choose the season deck you used when you submit your match result.
        </div>
      ) : (
        <div className="notification is-light">Deck used unlocks after the scheduled match time.</div>
      )}
    </section>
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
    agreedMatchTimeAt: null,
    agreedMatchTimeSetByUserId: null,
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
      displayName: null,
      id: userId,
      username: "player"
    };
  }
  return {
    displayName: participant.user.displayName,
    id: participant.user.id,
    username: participant.user.username
  };
}

function draftRowsFromSchedule(schedule: SeasonSchedule): DraftRow[] {
  return schedule.matches.map((match, index) => ({
    byeUserId: match.byePlayer?.id ?? "",
    id: match.id || `draft-row-${index}`,
    kind: match.isBye ? "bye" : "match",
    playerOneUserId: match.playerOne?.id ?? "",
    playerTwoUserId: match.playerTwo?.id ?? "",
    roundNumber: String(match.roundNumber)
  }));
}

function validateManualDraftRows(
  rows: DraftRow[],
  participants: SeasonParticipant[]
): LocalValidation {
  const participantIds = participants.map((participant) => participant.user.id);
  const participantIdSet = new Set(participantIds);
  const expectedPairings = (participantIds.length * Math.max(0, participantIds.length - 1)) / 2;
  const expectedRounds =
    participantIds.length <= 1
      ? 0
      : participantIds.length % 2 === 0
        ? participantIds.length - 1
        : participantIds.length;
  const blockers = new Set<string>();
  const bookingsByRound = new Map<number, Set<string>>();
  const byesByRound = new Map<number, string[]>();
  const pairCounts = new Map<string, number>();

  if (participantIds.length < 2) {
    blockers.add("At least two active participants are required.");
  }

  for (const row of rows) {
    const roundNumber = Number(row.roundNumber);
    if (!Number.isInteger(roundNumber) || roundNumber < 1) {
      blockers.add("Round numbers must be positive whole numbers.");
      continue;
    }

    if (row.kind === "bye") {
      if (!row.byeUserId) {
        blockers.add("Bye rows need a participant.");
        continue;
      }
      if (!participantIdSet.has(row.byeUserId)) {
        blockers.add("Bye rows must use active participants.");
        continue;
      }
      recordRoundBooking(bookingsByRound, roundNumber, row.byeUserId, blockers);
      byesByRound.set(roundNumber, [...(byesByRound.get(roundNumber) ?? []), row.byeUserId]);
      continue;
    }

    if (!row.playerOneUserId || !row.playerTwoUserId) {
      blockers.add("Match rows need two players.");
      continue;
    }
    if (row.playerOneUserId === row.playerTwoUserId) {
      blockers.add("A match cannot use the same player twice.");
      continue;
    }
    if (!participantIdSet.has(row.playerOneUserId) || !participantIdSet.has(row.playerTwoUserId)) {
      blockers.add("Matches must use active participants.");
      continue;
    }
    recordRoundBooking(bookingsByRound, roundNumber, row.playerOneUserId, blockers);
    recordRoundBooking(bookingsByRound, roundNumber, row.playerTwoUserId, blockers);
    const pairKey = pairKeyFor(row.playerOneUserId, row.playerTwoUserId);
    pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);
  }

  for (const [pairKey, count] of pairCounts) {
    if (count > 1) {
      blockers.add(`Duplicate pairing: ${pairLabel(pairKey, participants)}.`);
    }
  }

  for (let first = 0; first < participantIds.length; first += 1) {
    for (let second = first + 1; second < participantIds.length; second += 1) {
      const expectedPairKey = pairKeyFor(participantIds[first], participantIds[second]);
      if (!pairCounts.has(expectedPairKey)) {
        blockers.add(`Missing pairing: ${pairLabel(expectedPairKey, participants)}.`);
      }
    }
  }

  for (let roundNumber = 1; roundNumber <= expectedRounds; roundNumber += 1) {
    const byeCount = byesByRound.get(roundNumber)?.length ?? 0;
    if (participantIds.length % 2 === 1 && byeCount !== 1) {
      blockers.add(`Round ${roundNumber} needs exactly one bye.`);
    }
    if (participantIds.length % 2 === 0 && byeCount > 0) {
      blockers.add("Byes are not valid with an even participant count.");
    }
  }

  return {
    blockers: [...blockers],
    expectedPairings,
    expectedRounds,
    isValid: blockers.size === 0
  };
}

function recordRoundBooking(
  bookingsByRound: Map<number, Set<string>>,
  roundNumber: number,
  userId: string,
  blockers: Set<string>
) {
  const bookings = bookingsByRound.get(roundNumber) ?? new Set<string>();
  if (bookings.has(userId)) {
    blockers.add("A player is double-booked in a round.");
  }
  bookings.add(userId);
  bookingsByRound.set(roundNumber, bookings);
}

function nextRoundNumber(rows: DraftRow[]): number {
  const highestRound = rows.reduce((highest, row) => {
    const roundNumber = Number(row.roundNumber);
    return Number.isInteger(roundNumber) && roundNumber > highest ? roundNumber : highest;
  }, 0);
  return Math.max(1, highestRound);
}

function groupMatchesByRound(matches: ScheduleMatch[]): Array<[number, ScheduleMatch[]]> {
  const grouped = new Map<number, ScheduleMatch[]>();
  for (const match of matches) {
    grouped.set(match.roundNumber, [...(grouped.get(match.roundNumber) ?? []), match]);
  }
  return [...grouped.entries()].sort(([first], [second]) => first - second);
}

function pairKeyFor(firstUserId: string, secondUserId: string): string {
  return [firstUserId, secondUserId].sort().join("::");
}

function pairLabel(pairKey: string, participants: SeasonParticipant[]): string {
  const [firstUserId, secondUserId] = pairKey.split("::");
  return `${participantName(firstUserId, participants)} vs ${participantName(
    secondUserId,
    participants
  )}`;
}

function participantName(userId: string, participants: SeasonParticipant[]): string {
  const participant = participants.find((item) => item.user.id === userId);
  return participant ? participantLabel(participant) : userId;
}

function participantLabel(participant: SeasonParticipant): string {
  return participant.user.displayName ?? participant.user.username;
}

function matchDisplayLabel(match: ScheduleMatch): string {
  if (match.isBye) {
    const byePlayer = match.byePlayer;
    return `Bye: ${byePlayer?.displayName ?? byePlayer?.username ?? "Unknown player"}`;
  }
  const first = match.playerOne?.displayName ?? match.playerOne?.username ?? "Player one";
  const second = match.playerTwo?.displayName ?? match.playerTwo?.username ?? "Player two";
  return `${first} vs ${second}`;
}

function formatValidationBlocker(value: string): string {
  return value
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatDateValue(value: string | null): string {
  return value ?? "Not set";
}

function formatDateTime(value: string | null): string {
  if (!value) {
    return "Not set";
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleString();
}

function formatLifecyclePhase(value: string): string {
  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function toDatetimeLocalValue(value: string | null): string {
  if (!value) {
    return "";
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return "";
  }
  const offsetMs = parsed.getTimezoneOffset() * 60_000;
  return new Date(parsed.getTime() - offsetMs).toISOString().slice(0, 16);
}

function toApiDatetime(value: string): string | null {
  if (!value.trim()) {
    return null;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString();
}

function hasMatchStarted(value: string | null): boolean {
  if (!value) {
    return false;
  }
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.getTime() <= Date.now();
}
