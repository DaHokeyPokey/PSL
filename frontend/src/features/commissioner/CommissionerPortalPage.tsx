import { CalendarDays, CalendarPlus, LayoutDashboard, Pencil, Save, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import {
  cancelSeason,
  editPublishedMatch,
  loadCommissionerDashboard,
  loadSeasonSchedule
} from "../../api/seasons";
import type {
  CommissionerDashboardResponse,
  ScheduleMatch,
  SeasonDetail,
  SeasonSchedule
} from "../../api/seasons";
import { ToastNotification } from "../../components/ToastNotification";
import { safeSeasonError } from "../seasons/seasonErrors";
import { CreateSeasonForm } from "./CreateSeasonForm";
import { UpcomingSeasonsPage } from "./UpcomingSeasonsPage";

type CancelSeasonDialogStep = "first" | "final";

interface DashboardMatchEditForm {
  roundNumber: string;
  playerOneUserId: string;
  playerTwoUserId: string;
}

export function CommissionerPortalPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const activeSection =
    location.pathname === "/commissioner/create-season"
      ? "create-season"
      : location.pathname === "/commissioner/upcoming-seasons"
        ? "upcoming-seasons"
        : "dashboard";
  const isDashboardActive = activeSection === "dashboard";
  const isCreateSeasonActive = activeSection === "create-season";
  const isUpcomingSeasonsActive = activeSection === "upcoming-seasons";
  const sectionTitle =
    activeSection === "create-season"
      ? "Create a Season"
      : activeSection === "upcoming-seasons"
        ? "Commissioner Upcoming Seasons"
        : "Dashboard";

  return (
    <section className="section psl-page-section psl-commissioner-page">
      <div className="psl-commissioner-workspace">
        <nav aria-label="Commissioner portal sections" className="psl-commissioner-sidebar">
          <div className="psl-commissioner-sidebar-title">
            <p className="heading">Commissioner</p>
            <p className="title is-5">{sectionTitle}</p>
          </div>
          <button
            aria-pressed={isDashboardActive}
            className={`psl-commissioner-sidebar-item${isDashboardActive ? " is-active" : ""}`}
            onClick={() => navigate("/commissioner")}
            type="button"
          >
            <LayoutDashboard aria-hidden="true" size={18} />
            <span>Dashboard</span>
          </button>
          <button
            aria-pressed={isCreateSeasonActive}
            className={`psl-commissioner-sidebar-item${isCreateSeasonActive ? " is-active" : ""}`}
            onClick={() => navigate("/commissioner/create-season")}
            type="button"
          >
            <CalendarPlus aria-hidden="true" size={18} />
            <span>Create a Season</span>
          </button>
          <button
            aria-pressed={isUpcomingSeasonsActive}
            className={`psl-commissioner-sidebar-item${isUpcomingSeasonsActive ? " is-active" : ""}`}
            onClick={() => navigate("/commissioner/upcoming-seasons")}
            type="button"
          >
            <CalendarDays aria-hidden="true" size={18} />
            <span>Upcoming Seasons</span>
          </button>
          <button
            aria-pressed="false"
            className="psl-commissioner-sidebar-item"
            type="button"
          >
            <CalendarDays aria-hidden="true" size={18} />
            <span>Completed Seasons</span>
          </button>
        </nav>

        <div className="psl-commissioner-content">
          {isUpcomingSeasonsActive ? (
            <UpcomingSeasonsPage />
          ) : isCreateSeasonActive ? (
            <CreateSeasonForm />
          ) : (
            <CommissionerDashboard />
          )}
        </div>
      </div>
    </section>
  );
}

function CommissionerDashboard() {
  const navigate = useNavigate();
  const [dashboard, setDashboard] = useState<CommissionerDashboardResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [schedule, setSchedule] = useState<SeasonSchedule | null>(null);
  const [isScheduleLoading, setIsScheduleLoading] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [scheduleNotice, setScheduleNotice] = useState<string | null>(null);
  const [editingMatchId, setEditingMatchId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<DashboardMatchEditForm>(() => emptyMatchEditForm());
  const [isSavingMatch, setIsSavingMatch] = useState(false);
  const [cancelSeasonDialogStep, setCancelSeasonDialogStep] = useState<CancelSeasonDialogStep | null>(null);
  const [isCancelingSeason, setIsCancelingSeason] = useState(false);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    setLoadError(null);
    void loadCommissionerDashboard()
      .then((response) => {
        if (isMounted) {
          setDashboard(response);
        }
      })
      .catch(() => {
        if (isMounted) {
          setLoadError("Commissioner Dashboard could not be loaded.");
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
  }, []);

  const focusedSeason = dashboard?.season ?? null;
  const isCurrentSeason = dashboard?.focus === "current";
  const currentSeasonId = isCurrentSeason && focusedSeason ? focusedSeason.id : "";

  useEffect(() => {
    let isMounted = true;
    setSchedule(null);
    setScheduleError(null);
    setScheduleNotice(null);
    setEditingMatchId(null);
    setEditForm(emptyMatchEditForm());

    if (!currentSeasonId) {
      setIsScheduleLoading(false);
      return () => {
        isMounted = false;
      };
    }

    setIsScheduleLoading(true);
    void loadSeasonSchedule(currentSeasonId, "published")
      .then((response) => {
        if (isMounted) {
          setSchedule(response);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setScheduleError(safeSeasonError(caught, "Schedule could not be loaded."));
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsScheduleLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [currentSeasonId]);

  function requestCancelSeason() {
    if (!currentSeasonId) {
      return;
    }
    setCancelSeasonDialogStep("first");
    setActionError(null);
    setNotice(null);
  }

  async function confirmCancelSeason() {
    if (!currentSeasonId) {
      return;
    }
    setIsCancelingSeason(true);
    setActionError(null);
    setNotice(null);
    try {
      await cancelSeason(currentSeasonId);
      setDashboard({ focus: "none", season: null, currentWeekLabel: null, members: [] });
      setSchedule(null);
      setCancelSeasonDialogStep(null);
      setNotice("Current season canceled.");
    } catch (caught) {
      setActionError(safeSeasonError(caught, "Current season could not be canceled."));
    } finally {
      setIsCancelingSeason(false);
    }
  }

  function startEditingMatch(match: ScheduleMatch) {
    setEditingMatchId(match.id);
    setEditForm(matchEditFormFromMatch(match));
    setScheduleError(null);
    setScheduleNotice(null);
  }

  function cancelEditingMatch() {
    setEditingMatchId(null);
    setEditForm(emptyMatchEditForm());
    setScheduleError(null);
  }

  function updateEditField<K extends keyof DashboardMatchEditForm>(
    field: K,
    value: DashboardMatchEditForm[K]
  ) {
    setEditForm((current) => ({ ...current, [field]: value }));
  }

  async function saveEditedMatch() {
    if (!currentSeasonId || !editingMatchId) {
      return;
    }
    const roundNumber = Number(editForm.roundNumber);
    if (!Number.isInteger(roundNumber) || !editForm.playerOneUserId || !editForm.playerTwoUserId) {
      setScheduleError("Select a week and both players.");
      return;
    }
    if (editForm.playerOneUserId === editForm.playerTwoUserId) {
      setScheduleError("Choose two different players for the match.");
      return;
    }

    setIsSavingMatch(true);
    setScheduleError(null);
    setScheduleNotice(null);
    try {
      const updatedMatch = await editPublishedMatch(currentSeasonId, editingMatchId, {
        playerOneUserId: editForm.playerOneUserId,
        playerTwoUserId: editForm.playerTwoUserId,
        roundNumber
      });
      setSchedule((current) =>
        current
          ? {
              ...current,
              matches: current.matches.map((match) =>
                match.id === updatedMatch.id ? updatedMatch : match
              )
            }
          : current
      );
      setEditingMatchId(null);
      setEditForm(emptyMatchEditForm());
      setScheduleNotice("Match updated.");
    } catch (caught) {
      setScheduleError(safeSeasonError(caught, "Match could not be updated."));
    } finally {
      setIsSavingMatch(false);
    }
  }

  if (isLoading) {
    return (
      <section
        aria-labelledby="commissioner-dashboard-heading"
        className="psl-commissioner-panel psl-commissioner-dashboard"
      >
        <p role="status">Loading Commissioner Dashboard.</p>
      </section>
    );
  }

  if (loadError) {
    return (
      <section
        aria-labelledby="commissioner-dashboard-heading"
        className="psl-commissioner-panel psl-commissioner-dashboard"
      >
        <p role="alert">{loadError}</p>
      </section>
    );
  }

  if (!dashboard || dashboard.focus === "none" || !dashboard.season) {
    return (
      <section
        aria-labelledby="commissioner-dashboard-heading"
        className="psl-commissioner-panel psl-commissioner-dashboard"
      >
        {notice ? (
          <ToastNotification onDismiss={() => setNotice(null)} tone="success">
            {notice}
          </ToastNotification>
        ) : null}
        <div className="psl-commissioner-dashboard-header">
          <div>
            <p className="heading">Dashboard</p>
            <h2 className="title is-4" id="commissioner-dashboard-heading">
              No Upcoming/Current/Completed Seasons
            </h2>
          </div>
          <LayoutDashboard aria-hidden="true" size={24} />
        </div>
      </section>
    );
  }

  const focusLabel = dashboardFocusLabel(dashboard.focus);
  const activeSeason = dashboard.season;

  return (
    <section className="psl-commissioner-dashboard" aria-labelledby="commissioner-dashboard-heading">
      {notice ? (
        <ToastNotification onDismiss={() => setNotice(null)} tone="success">
          {notice}
        </ToastNotification>
      ) : null}
      {actionError ? (
        <p className="notification is-danger is-light" role="alert">
          {actionError}
        </p>
      ) : null}
      <div className="psl-commissioner-panel psl-commissioner-dashboard-summary">
        <div className="psl-commissioner-dashboard-header">
          <div>
            <p className="heading">Dashboard</p>
            <h2 className="title is-4" id="commissioner-dashboard-heading">
              {focusLabel}
            </h2>
          </div>
          <LayoutDashboard aria-hidden="true" size={24} />
        </div>
        <dl className="psl-commissioner-dashboard-status">
          <DashboardStat label="League" value={activeSeason.name} />
          {isCurrentSeason ? (
            <DashboardStat label="Current week" value={dashboard.currentWeekLabel ?? "Schedule pending"} />
          ) : null}
          <DashboardStat label="Regular season ends" value={formatDateValue(activeSeason.seasonEndDate)} />
          <DashboardStat label="Playoffs start" value={formatDateValue(activeSeason.playoffStartDate)} />
        </dl>
        <div className="psl-commissioner-dashboard-actions">
          <button
            className="button psl-vault-action-button psl-commissioner-dashboard-open-button"
            onClick={() => navigate(`/seasons/${encodeURIComponent(activeSeason.id)}`)}
            type="button"
          >
            Open season page
          </button>
          {isCurrentSeason ? (
            <button
              className="button is-danger psl-commissioner-dashboard-cancel-button"
              onClick={requestCancelSeason}
              type="button"
            >
              <Trash2 aria-hidden="true" size={16} />
              <span>Cancel season</span>
            </button>
          ) : null}
        </div>
      </div>

      {isCurrentSeason ? (
        <div className="psl-commissioner-dashboard-members" aria-label="Current season members">
          {dashboard.members.map((member) => (
            <article className="psl-home-card mana-commander psl-commissioner-member-card" key={member.user.id}>
              <span className="psl-home-card-heading">
                <span className="psl-home-card-title">{member.user.username}</span>
              </span>
              <span className="psl-home-card-copy">
                <span>Position {member.position}</span>
                <span>W/L {member.matchRecord}</span>
                <span>{member.totalCardPoolCount} cards</span>
              </span>
            </article>
          ))}
        </div>
      ) : null}
      {isCurrentSeason ? (
        <DashboardScheduleSection
          editForm={editForm}
          editingMatchId={editingMatchId}
          error={scheduleError}
          isLoading={isScheduleLoading}
          isSaving={isSavingMatch}
          members={dashboard.members}
          notice={scheduleNotice}
          onCancelEdit={cancelEditingMatch}
          onEdit={startEditingMatch}
          onSave={() => void saveEditedMatch()}
          onUpdateEditField={updateEditField}
          schedule={schedule}
        />
      ) : null}
      <DashboardCancelSeasonDialog
        isCanceling={isCancelingSeason}
        onBack={() => setCancelSeasonDialogStep("first")}
        onCancel={() => setCancelSeasonDialogStep(null)}
        onConfirm={() => void confirmCancelSeason()}
        onContinue={() => setCancelSeasonDialogStep("final")}
        seasonName={activeSeason.name}
        step={cancelSeasonDialogStep}
      />
    </section>
  );
}

function DashboardScheduleSection({
  editForm,
  editingMatchId,
  error,
  isLoading,
  isSaving,
  members,
  notice,
  onCancelEdit,
  onEdit,
  onSave,
  onUpdateEditField,
  schedule
}: {
  editForm: DashboardMatchEditForm;
  editingMatchId: string | null;
  error: string | null;
  isLoading: boolean;
  isSaving: boolean;
  members: CommissionerDashboardResponse["members"];
  notice: string | null;
  onCancelEdit: () => void;
  onEdit: (match: ScheduleMatch) => void;
  onSave: () => void;
  onUpdateEditField: <K extends keyof DashboardMatchEditForm>(
    field: K,
    value: DashboardMatchEditForm[K]
  ) => void;
  schedule: SeasonSchedule | null;
}) {
  const today = todayDateString();
  const editableMatches = schedule
    ? schedule.matches.filter((match) => isEditableDashboardMatch(match, today))
    : [];
  const editableRounds = schedule
    ? schedule.rounds
        .filter((round) => !round.roundStartDate || round.roundStartDate > today)
        .sort((first, second) => first.roundNumber - second.roundNumber)
    : [];

  return (
    <section className="psl-commissioner-panel psl-commissioner-dashboard-schedule" aria-label="Current season schedule">
      <div className="psl-commissioner-dashboard-schedule-header">
        <div>
          <p className="heading">Current season</p>
          <h3 className="title is-5">Schedule</h3>
        </div>
        <CalendarDays aria-hidden="true" size={22} />
      </div>
      {notice ? (
        <p className="psl-commissioner-dashboard-inline-status" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="notification is-danger is-light" role="alert">
          {error}
        </p>
      ) : null}
      {isLoading ? <p role="status">Loading schedule.</p> : null}
      {!isLoading && !schedule ? <p className="psl-commissioner-empty-copy">Schedule pending.</p> : null}
      {!isLoading && schedule && editableMatches.length === 0 ? (
        <p className="psl-commissioner-empty-copy">No upcoming matches to edit.</p>
      ) : null}
      {editableMatches.length > 0 ? (
        <div className="psl-commissioner-dashboard-match-list">
          {editableMatches.map((match) => {
            const matchLabel = formatScheduleMatchLabel(match);
            const isEditing = editingMatchId === match.id;

            return (
              <article className="psl-commissioner-dashboard-match-row" key={match.id}>
                <div className="psl-commissioner-dashboard-match-main">
                  <span className="tag is-light">{match.roundLabel}</span>
                  <strong>{matchLabel}</strong>
                  <span>{formatDateValue(match.roundStartDate)}</span>
                </div>
                {isEditing ? (
                  <form
                    className="psl-commissioner-dashboard-match-edit"
                    onSubmit={(event) => {
                      event.preventDefault();
                      onSave();
                    }}
                  >
                    <label htmlFor={`dashboard-match-week-${match.id}`}>
                      <span>Match week</span>
                      <select
                        id={`dashboard-match-week-${match.id}`}
                        onChange={(event) => onUpdateEditField("roundNumber", event.target.value)}
                        value={editForm.roundNumber}
                      >
                        {editableRounds.map((round) => (
                          <option key={round.id} value={round.roundNumber}>
                            {round.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label htmlFor={`dashboard-match-player-one-${match.id}`}>
                      <span>Player one</span>
                      <select
                        id={`dashboard-match-player-one-${match.id}`}
                        onChange={(event) => onUpdateEditField("playerOneUserId", event.target.value)}
                        value={editForm.playerOneUserId}
                      >
                        {members.map((member) => (
                          <option key={member.user.id} value={member.user.id}>
                            {member.user.username}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label htmlFor={`dashboard-match-player-two-${match.id}`}>
                      <span>Player two</span>
                      <select
                        id={`dashboard-match-player-two-${match.id}`}
                        onChange={(event) => onUpdateEditField("playerTwoUserId", event.target.value)}
                        value={editForm.playerTwoUserId}
                      >
                        {members.map((member) => (
                          <option key={member.user.id} value={member.user.id}>
                            {member.user.username}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="psl-commissioner-dashboard-match-actions">
                      <button className="button" disabled={isSaving} onClick={onCancelEdit} type="button">
                        <X aria-hidden="true" size={16} />
                        <span>Cancel edit</span>
                      </button>
                      <button className="button is-primary" disabled={isSaving} type="submit">
                        <Save aria-hidden="true" size={16} />
                        <span>{isSaving ? "Saving" : "Save match"}</span>
                      </button>
                    </div>
                  </form>
                ) : (
                  <button
                    aria-label={`Edit match ${matchLabel}`}
                    className="button psl-vault-action-button psl-commissioner-dashboard-edit-match-button"
                    onClick={() => onEdit(match)}
                    type="button"
                  >
                    <Pencil aria-hidden="true" size={16} />
                    <span>Edit match</span>
                  </button>
                )}
              </article>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

function DashboardCancelSeasonDialog({
  isCanceling,
  onBack,
  onCancel,
  onConfirm,
  onContinue,
  seasonName,
  step
}: {
  isCanceling: boolean;
  onBack: () => void;
  onCancel: () => void;
  onConfirm: () => void;
  onContinue: () => void;
  seasonName: string;
  step: CancelSeasonDialogStep | null;
}) {
  if (step === null) {
    return null;
  }

  const displayName = seasonName || "this season";
  const isFinalStep = step === "final";
  const headingId = isFinalStep
    ? "cancel-current-season-final-dialog-heading"
    : "cancel-current-season-dialog-heading";

  return (
    <div className="psl-vault-modal-backdrop">
      <section
        aria-labelledby={headingId}
        aria-modal="true"
        className="psl-vault-modal"
        role="dialog"
      >
        <header className="psl-vault-modal-header">
          <h2 id={headingId}>
            {isFinalStep ? "Cancel Current Season Permanently" : "Cancel Current Season"}
          </h2>
        </header>
        <div className="psl-vault-confirmation-copy">
          {isFinalStep ? (
            <>
              <p>Canceling will delete {displayName}, release all members, and remove its schedule.</p>
              <p>This action is final.</p>
            </>
          ) : (
            <>
              <p>This will cancel and delete {displayName}. All members, matches, and season records will be removed.</p>
              <p>Continue only if this current season should be permanently removed.</p>
            </>
          )}
        </div>
        <div className="psl-vault-confirmation-actions">
          {isFinalStep ? (
            <button className="button" disabled={isCanceling} onClick={onBack} type="button">
              Back
            </button>
          ) : null}
          <button className="button" disabled={isCanceling} onClick={onCancel} type="button">
            Keep season
          </button>
          {isFinalStep ? (
            <button className="button is-danger" disabled={isCanceling} onClick={onConfirm} type="button">
              <Trash2 aria-hidden="true" size={16} />
              <span>{isCanceling ? "Canceling" : "Cancel and delete season"}</span>
            </button>
          ) : (
            <button className="button psl-vault-action-button" onClick={onContinue} type="button">
              Continue
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

function DashboardStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function dashboardFocusLabel(focus: CommissionerDashboardResponse["focus"]): string {
  if (focus === "current") {
    return "Current Season";
  }
  if (focus === "latest_completed") {
    return "Recently Completed Season";
  }
  return "Upcoming Season";
}

function formatDateValue(value: SeasonDetail["seasonEndDate"]): string {
  if (!value) {
    return "Not scheduled";
  }
  return value;
}

function emptyMatchEditForm(): DashboardMatchEditForm {
  return {
    playerOneUserId: "",
    playerTwoUserId: "",
    roundNumber: ""
  };
}

function matchEditFormFromMatch(match: ScheduleMatch): DashboardMatchEditForm {
  return {
    playerOneUserId: match.playerOne?.id ?? "",
    playerTwoUserId: match.playerTwo?.id ?? "",
    roundNumber: String(match.roundNumber)
  };
}

function isEditableDashboardMatch(match: ScheduleMatch, today: string): boolean {
  return (
    !match.isBye &&
    match.status === "scheduled" &&
    match.playerOne !== null &&
    match.playerTwo !== null &&
    (!match.roundStartDate || match.roundStartDate > today)
  );
}

function formatScheduleMatchLabel(match: ScheduleMatch): string {
  return `${match.playerOne?.username ?? "TBD"} vs ${match.playerTwo?.username ?? "TBD"}`;
}

function todayDateString(): string {
  const now = new Date();
  const localDate = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return localDate.toISOString().slice(0, 10);
}
