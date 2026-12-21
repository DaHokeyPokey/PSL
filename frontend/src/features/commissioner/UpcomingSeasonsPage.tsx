import {
  CalendarPlus,
  ChevronDown,
  ChevronRight,
  Pencil,
  RotateCcw,
  Save,
  Search,
  Settings,
  Shuffle,
  Trash2,
  Users,
  X
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import { useAuthSession } from "../../app/AuthSessionContext";
import { countLabel } from "../../app/formatCount";
import { formatDateRange, formatOptionalDate } from "../../app/formatTime";
import { hasPermission } from "../../auth/permissions";
import {
  SeasonDetail,
  SeasonSchedule,
  SeasonScheduleView,
  SeasonSettingsPayload,
  WeekDay,
  cancelUpcomingSeason,
  generateDraftSchedule,
  listCommissionerUpcomingSeasons,
  loadSeason,
  loadSeasonSchedule,
  shuffleDraftSchedule,
  updateSeasonSettings
} from "../../api/seasons";
import { ConfirmationDialog, focusOpenDialog } from "../../components/ConfirmationDialog";
import { LoadError } from "../../components/LoadError";
import { ToastNotification } from "../../components/ToastNotification";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { playoffFormatSummary, playoffPlayerCount } from "../playoffs/playoffFormat";
import { ScheduleWeekTable, buildScheduleWeeks } from "../schedule/ScheduleWeekTable";
import { formatLifecyclePhase, numberField, SEASON_SETTING_DEFAULTS } from "../seasons/seasonSettings";
import { safeSeasonError } from "../seasons/seasonErrors";
import { RowPager } from "../vault/ImportPreviewReview";
import { SeasonInvitePanel, useSeasonInvites } from "./SeasonInvitePanel";
import { canWriteSeasonSchedule } from "./seasonPermissions";

interface UpcomingSeasonEditState {
  participantLimit: string;
  includeCommissionerAsMember: boolean;
  deckMinimumSize: string;
  maxCopiesPerCard: string;
  initialPackCount: string;
  seasonPackCount: string;
  secondarySeasonPackCount: string;
  playoffSlots: string;
}

type CancelSeasonDialogStep = "first" | "final";

const PARTICIPANT_LIMIT_OPTIONS = range(4, 12);
const DECK_MINIMUM_SIZE_OPTIONS = ["40", "60", "100"];
const MAX_COPIES_OPTIONS = [
  { label: "Unlimited", value: "" },
  { label: "1", value: "1" },
  { label: "2", value: "2" },
  { label: "3", value: "3" },
  { label: "4", value: "4" }
];
const INITIAL_PACK_OPTIONS = range(6, 10);
const SEASON_PACK_OPTIONS = range(0, 20);
const SEASONS_PAGE_SIZE = 25;
// What each publish blocker leaves to do, in the words of the server's publish refusal (#563).
const PUBLISH_BLOCKER_NEEDS: Record<string, string> = {
  season_name_required: "a name",
  selected_set_required: "a set",
  season_start_date_required: "a season start date",
  regular_season_end_date_required: "a regular-season end date",
  playoff_start_date_required: "a playoff start date",
  playoff_end_date_required: "a playoff end date",
  valid_playoff_slots_required: "2, 4, 6 or 8 playoff slots",
  valid_pack_counts_required: "valid pack counts",
  valid_regular_season_dates_required: "a regular-season end date after its start date",
  valid_playoff_dates_required: "a playoff end date after its start date"
};

// onSeasonCanceled: told which season a cancel deleted, which can move the dashboard's focus to another season (#724).
export function UpcomingSeasonsPage({ onSeasonCanceled }: { onSeasonCanceled: (seasonId: string) => void }) {
  const navigate = useNavigate();
  const [seasons, setSeasons] = useState<SeasonDetail[]>([]);
  const [selectedSeasonId, setSelectedSeasonId] = useState("");
  const [expandedSeasonId, setExpandedSeasonId] = useState("");
  // Set only by a successful load, so a pending or failed load is never shown as an empty list.
  const [hasLoadedSeasons, setHasLoadedSeasons] = useState(false);
  // A failed list load stays on the page with Try again, which bumps the key to load again (#725).
  const [seasonsLoadError, setSeasonsLoadError] = useState<string | null>(null);
  const [seasonsLoadKey, setSeasonsLoadKey] = useState(0);
  const [seasonPage, setSeasonPage] = useState(0);
  const [isScheduleCollapsed, setIsScheduleCollapsed] = useState(true);
  const [schedule, setSchedule] = useState<SeasonSchedule | null>(null);
  const [hasLoadedSchedule, setHasLoadedSchedule] = useState(false);
  const [canGenerateSchedule, setCanGenerateSchedule] = useState(false);
  const [isScheduleLoading, setIsScheduleLoading] = useState(false);
  const [isScheduleMutating, setIsScheduleMutating] = useState(false);
  const [schedulePageIndex, setSchedulePageIndex] = useState(0);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editForm, setEditForm] = useState<UpcomingSeasonEditState>(emptyEditForm());
  const [isSaveDialogOpen, setIsSaveDialogOpen] = useState(false);
  // A failed settings save stays in its dialog (#361).
  const [saveSettingsError, setSaveSettingsError] = useState<string | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [seasonSearchQuery, setSeasonSearchQuery] = useState("");
  const [cancelSeasonDialogStep, setCancelSeasonDialogStep] =
    useState<CancelSeasonDialogStep | null>(null);
  const [isCancelingSeason, setIsCancelingSeason] = useState(false);
  // A failed cancel stays in its dialog (#361).
  const [cancelSeasonError, setCancelSeasonError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const session = useAuthSession();
  // Creating a season needs Season settings write; the portal itself also admits other Commissioner grants.
  const canCreateSeason =
    session.status === "authenticated" &&
    (session.user.roles.includes("admin") || hasPermission(session.user.permissions, "season_settings.write"));
  // Live selection for async handlers, whose closures keep the season they started with.
  const selectedSeasonIdRef = useRef(selectedSeasonId);
  // Numbers each schedule load, so a reset or a newer load drops an older load's answer.
  const scheduleLoadRef = useRef(0);
  // Numbers each season's count reload, so only that season's newest answer lands (#725).
  const countReloadRef = useRef<Record<string, number>>({});

  useEffect(() => {
    selectedSeasonIdRef.current = selectedSeasonId;
  }, [selectedSeasonId]);

  useEffect(() => {
    let isMounted = true;
    void loadAllUpcomingSeasons()
      .then((items) => {
        if (!isMounted) {
          return;
        }
        setSeasons(items);
        setSelectedSeasonId("");
        setExpandedSeasonId("");
        setEditForm(emptyEditForm());
        setHasLoadedSeasons(true);
      })
      .catch((caught) => {
        if (isMounted) {
          setSeasonsLoadError(safeSeasonError(caught, "Upcoming seasons could not be loaded."));
        }
      });

    return () => {
      isMounted = false;
    };
  }, [seasonsLoadKey]);

  function retryLoadSeasons() {
    setSeasonsLoadError(null);
    setSeasonsLoadKey((key) => key + 1);
  }

  // A row's pending invites and seats after an invite is sent or canceled: the server's counts, not worked out here (#725).
  const reloadSeasonCounts = useCallback((seasonId: string) => {
    const request = (countReloadRef.current[seasonId] ?? 0) + 1;
    countReloadRef.current[seasonId] = request;
    const isLatest = () => countReloadRef.current[seasonId] === request;
    loadSeason(seasonId).then(
      (season) => {
        if (!isLatest()) {
          return;
        }
        const { activeParticipantCount, pendingInviteCount } = season;
        // A season canceled meanwhile is gone from the list and stays gone.
        setSeasons((current) =>
          current.map((item) => (item.id === seasonId ? { ...item, activeParticipantCount, pendingInviteCount } : item))
        );
      },
      () => {
        if (isLatest()) {
          setError("Pending invite and seat counts could not be refreshed.");
        }
      }
    );
  }, []);

  const selectedSeason = useMemo(() => {
    return seasons.find((season) => season.id === selectedSeasonId) ?? null;
  }, [seasons, selectedSeasonId]);
  // Generate and Shuffle as the server allows them (#728).
  const canWriteSchedule = selectedSeason !== null && canWriteSeasonSchedule(selectedSeason, session);
  const { confirmAction, confirmElements } = useConfirmAction();
  // Edited but unsaved upcoming season settings warn before leaving (#361).
  const leaveWarning = useUnsavedChangesWarning(
    isEditorOpen && selectedSeason !== null && JSON.stringify(editForm) !== JSON.stringify(editFormFromSeason(selectedSeason)),
    "this form"
  );
  const filteredSeasons = useMemo(() => {
    const normalizedQuery = seasonSearchQuery.trim().toLowerCase();
    if (!normalizedQuery) {
      return seasons;
    }
    return seasons.filter((season) =>
      [
        season.name,
        formatOptionalDate(season.seasonStartDate),
        formatOptionalDate(season.seasonEndDate),
        formatLifecyclePhase(season.lifecyclePhase),
        setLabel(season.selectedSet),
        season.additionalSelectedSets.map(setLabel).join(" ")
      ]
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [seasonSearchQuery, seasons]);
  const queueStats = useMemo(() => buildUpcomingQueueStats(seasons), [seasons]);
  const invites = useSeasonInvites(selectedSeason, setNotice, setError, reloadSeasonCounts);
  // A list shorter than it was (a search, a cancel) keeps the pager on its last page.
  const currentSeasonPage = Math.min(seasonPage, Math.max(Math.ceil(filteredSeasons.length / SEASONS_PAGE_SIZE) - 1, 0));
  const pagedSeasons = filteredSeasons.slice(
    currentSeasonPage * SEASONS_PAGE_SIZE,
    (currentSeasonPage + 1) * SEASONS_PAGE_SIZE
  );

  const currentEditForm = selectedSeason ? editFormFromSeason(selectedSeason) : emptyEditForm();
  const hasEditedSettings =
    selectedSeason !== null && JSON.stringify(editForm) !== JSON.stringify(currentEditForm);
  const scheduleWeeks = useMemo(() => buildScheduleWeeks(schedule), [schedule]);

  const ensureScheduleLoaded = useCallback(
    async (seasonId: string) => {
      if (isScheduleLoading || hasLoadedSchedule) {
        return;
      }
      // Opening another season, or reopening this one, resets the schedule; only the latest load's answer shows.
      scheduleLoadRef.current += 1;
      const load = scheduleLoadRef.current;
      const isLatestLoad = () => load === scheduleLoadRef.current;
      setIsScheduleLoading(true);
      setError(null);
      setNotice(null);
      try {
        const draftSchedule = await loadOptionalSchedule(seasonId, "draft");
        // A season with a published schedule must not get a second, unpublishable draft; it shows that one, read-only (#725).
        const publishedSchedule = draftSchedule === null ? await loadOptionalSchedule(seasonId, "published") : null;
        if (!isLatestLoad()) {
          return;
        }
        setCanGenerateSchedule(draftSchedule === null && publishedSchedule === null);
        setSchedule(draftSchedule ?? publishedSchedule);
        setSchedulePageIndex(0);
        setHasLoadedSchedule(true);
      } catch {
        if (!isLatestLoad()) {
          return;
        }
        setHasLoadedSchedule(true);
        setError("Schedule could not be loaded.");
      } finally {
        if (isLatestLoad()) {
          setIsScheduleLoading(false);
        }
      }
    },
    [hasLoadedSchedule, isScheduleLoading]
  );

  useEffect(() => {
    if (!selectedSeason || expandedSeasonId !== selectedSeason.id || isScheduleCollapsed) {
      return;
    }
    void ensureScheduleLoaded(selectedSeason.id);
  }, [ensureScheduleLoaded, expandedSeasonId, isScheduleCollapsed, selectedSeason]);

  function resetSeasonScopedState(nextSeason: SeasonDetail | null) {
    resetScheduleState();
    setIsEditorOpen(false);
    setIsSaveDialogOpen(false);
    setEditForm(nextSeason === null ? emptyEditForm() : editFormFromSeason(nextSeason));
    invites.reset();
    setCancelSeasonDialogStep(null);
    setNotice(null);
    setError(null);
  }

  function resetScheduleState() {
    scheduleLoadRef.current += 1;
    setIsScheduleCollapsed(true);
    setSchedule(null);
    setHasLoadedSchedule(false);
    setCanGenerateSchedule(false);
    setIsScheduleLoading(false);
    setIsScheduleMutating(false);
    setSchedulePageIndex(0);
  }

  function toggleEditor() {
    if (!selectedSeason) {
      return;
    }
    if (isEditorOpen) {
      if (hasEditedSettings) {
        setIsSaveDialogOpen(true);
        return;
      }
      setEditForm(editFormFromSeason(selectedSeason));
      setIsSaveDialogOpen(false);
      setIsEditorOpen(false);
      return;
    }
    setEditForm(editFormFromSeason(selectedSeason));
    setIsEditorOpen(true);
    setNotice(null);
    setError(null);
  }

  function toggleSeasonCollapsed(season: SeasonDetail) {
    const isExpanded = expandedSeasonId === season.id;
    if (isExpanded && isEditorOpen) {
      if (hasEditedSettings) {
        setIsSaveDialogOpen(true);
        return;
      }
      setEditForm(editFormFromSeason(season));
      setIsSaveDialogOpen(false);
      setIsEditorOpen(false);
    }
    if (isExpanded) {
      setExpandedSeasonId("");
      setIsScheduleCollapsed(true);
      return;
    }
    if (isEditorOpen && hasEditedSettings) {
      setIsSaveDialogOpen(true);
      return;
    }
    setExpandedSeasonId(season.id);
    if (selectedSeasonId === season.id) {
      resetScheduleState();
      setIsEditorOpen(false);
      setIsSaveDialogOpen(false);
      setEditForm(editFormFromSeason(season));
      setNotice(null);
      setError(null);
      return;
    }
    setSelectedSeasonId(season.id);
    resetSeasonScopedState(season);
  }

  function toggleScheduleCollapsed() {
    if (!selectedSeason) {
      return;
    }
    if (isScheduleCollapsed) {
      setIsScheduleCollapsed(false);
      return;
    }
    setIsScheduleCollapsed(true);
  }

  function updateEditField<K extends keyof UpcomingSeasonEditState>(
    field: K,
    value: UpcomingSeasonEditState[K]
  ) {
    setEditForm((current) => ({ ...current, [field]: value }));
  }

  function discardEdits() {
    setSaveSettingsError(null);
    if (selectedSeason) {
      setEditForm(editFormFromSeason(selectedSeason));
    }
    setIsSaveDialogOpen(false);
    setIsEditorOpen(false);
  }

  async function confirmSaveEdits() {
    if (!selectedSeason) {
      return;
    }
    focusOpenDialog();
    setIsSavingSettings(true);
    setError(null);
    setSaveSettingsError(null);
    setNotice(null);
    try {
      const updatedSeason = await updateSeasonSettings(
        selectedSeason.id,
        toSettingsPayload(selectedSeason, editForm)
      );
      // A count reload still out from before the save must not undo the saved row's counts, nor report an error.
      countReloadRef.current[updatedSeason.id] = (countReloadRef.current[updatedSeason.id] ?? 0) + 1;
      setSeasons((current) =>
        current.map((season) => (season.id === updatedSeason.id ? updatedSeason : season))
      );
      setEditForm(editFormFromSeason(updatedSeason));
      setIsSaveDialogOpen(false);
      setIsEditorOpen(false);
      setNotice("Upcoming season settings saved.");
    } catch (caught) {
      setSaveSettingsError(safeSeasonError(caught, "Upcoming season settings could not be saved."));
    } finally {
      setIsSavingSettings(false);
    }
  }

  function generateSchedule() {
    if (!selectedSeason) {
      return;
    }
    const seasonId = selectedSeason.id;
    setNotice(null);
    setError(null);
    confirmAction({
      confirmLabel: "Generate schedule",
      message: `Generate the schedule for ${selectedSeason.name}?`,
      run: () => runGenerateSchedule(seasonId),
      success: "Schedule generated.",
      title: "Generate schedule"
    });
  }

  async function runGenerateSchedule(seasonId: string) {
    // The commissioner may open another season while this runs; its panel must keep its own state.
    const isStillSelected = () => selectedSeasonIdRef.current === seasonId;
    setIsScheduleMutating(true);
    try {
      const generatedSchedule = await generateDraftSchedule(seasonId, false);
      if (!isStillSelected()) {
        return null;
      }
      setSchedule(generatedSchedule);
      setSchedulePageIndex(0);
    } catch (caught) {
      if (!isStillSelected()) {
        return null;
      }
      throw new Error(safeSeasonError(caught, "Schedule could not be generated."));
    } finally {
      if (isStillSelected()) {
        setIsScheduleMutating(false);
      }
    }
  }

  function requestShuffleSchedule() {
    if (!selectedSeason || isScheduleLoading || isScheduleMutating) {
      return;
    }
    const seasonId = selectedSeason.id;
    setNotice(null);
    setError(null);
    confirmAction({
      confirmLabel: "Shuffle schedule",
      danger: true,
      message: "Replace this draft round robin with a shuffled version?",
      run: async () => {
        setIsScheduleMutating(true);
        try {
          const shuffledSchedule = await shuffleDraftSchedule(seasonId, true);
          setSchedule(shuffledSchedule);
          setSchedulePageIndex(0);
          setHasLoadedSchedule(true);
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "Schedule could not be shuffled."));
        } finally {
          setIsScheduleMutating(false);
        }
      },
      success: "Schedule shuffled.",
      title: "Shuffle schedule"
    });
  }

  function requestCancelSeason() {
    if (!selectedSeason) {
      return;
    }
    setCancelSeasonDialogStep("first");
    setCancelSeasonError(null);
    setNotice(null);
    setError(null);
  }

  async function confirmCancelSeason() {
    if (!selectedSeason) {
      return;
    }
    const canceledSeasonId = selectedSeason.id;
    focusOpenDialog();
    setIsCancelingSeason(true);
    setError(null);
    setNotice(null);
    try {
      await cancelUpcomingSeason(canceledSeasonId);
      setSeasons((current) => current.filter((season) => season.id !== canceledSeasonId));
      onSeasonCanceled(canceledSeasonId);
      setSelectedSeasonId("");
      setExpandedSeasonId("");
      resetScheduleState();
      setIsEditorOpen(false);
      setIsSaveDialogOpen(false);
      setCancelSeasonDialogStep(null);
      setEditForm(emptyEditForm());
      invites.reset();
      setNotice("Upcoming season canceled.");
    } catch (caught) {
      setCancelSeasonError(safeSeasonError(caught, "Upcoming season could not be canceled."));
    } finally {
      setIsCancelingSeason(false);
    }
  }

  return (
    <div className="psl-upcoming-seasons-page">
      {notice ? (
        <ToastNotification onDismiss={() => setNotice(null)} tone="success">
          {notice}
        </ToastNotification>
      ) : null}
      {error ? (
        <ToastNotification onDismiss={() => setError(null)} tone="danger">
          {error}
        </ToastNotification>
      ) : null}

      <section className="psl-commissioner-panel psl-upcoming-season-panel">
        {seasonsLoadError ? (
          <LoadError message={seasonsLoadError} onRetry={retryLoadSeasons} />
        ) : !hasLoadedSeasons ? (
          <p role="status">Loading upcoming seasons…</p>
        ) : null}

        {hasLoadedSeasons && seasons.length === 0 ? (
          <>
            <p>No upcoming seasons.</p>
            {/* Only for a viewer who can create a season, not every Commissioner the portal lets in. */}
            {canCreateSeason ? (
              <p>
                <Link className="button psl-vault-action-button" to="/commissioner/create-season">
                  Create a season
                </Link>
              </p>
            ) : null}
          </>
        ) : null}

        {seasons.length > 0 ? (
          <>
            <div className="psl-upcoming-season-finder">
              <div className="psl-upcoming-season-finder-head">
                <div className="psl-upcoming-season-finder-copy">
                  <p className="heading">Season queue</p>
                  <h2 className="title is-5">Upcoming Seasons</h2>
                  <p>Find the next league, check readiness, then open only the season that needs work.</p>
                </div>
              </div>
              <div className="psl-upcoming-season-finder-lower">
                <div className="psl-upcoming-queue-metrics" aria-label="Upcoming season queue summary">
                  <div>
                    <span>Season name</span>
                    <strong>{queueStats.nextSeasonName}</strong>
                  </div>
                  <div>
                    <span>Next start</span>
                    <strong>{queueStats.nextStartLabel}</strong>
                  </div>
                  <div>
                    <span>Seats filled</span>
                    <strong>{queueStats.participantTotal}</strong>
                  </div>
                </div>
                <label className="field psl-create-season-field" htmlFor="upcoming-season-search">
                  <span className="label">Find season</span>
                  <span className="control has-icons-left">
                    <input
                      className="input"
                      id="upcoming-season-search"
                      onChange={(event) => {
                        setSeasonSearchQuery(event.target.value);
                        setSeasonPage(0);
                      }}
                      placeholder="Name, date, phase, or set"
                      type="search"
                      value={seasonSearchQuery}
                    />
                    <span className="icon is-left">
                      <Search aria-hidden="true" size={16} />
                    </span>
                  </span>
                </label>
              </div>
            </div>
            {filteredSeasons.length === 0 ? <p>No matching upcoming seasons.</p> : null}
          <div className="psl-upcoming-season-stack">
            {pagedSeasons.map((selectedSeason) => {
              const isSeasonExpanded = expandedSeasonId === selectedSeason.id;
              return (
                <div
                  className={`psl-upcoming-season-item${isSeasonExpanded ? " is-expanded" : ""}`}
                  key={selectedSeason.id}
                >
            <div className="psl-upcoming-season-collapse-row">
              <button
                aria-controls={`upcoming-season-details-${selectedSeason.id}`}
                aria-expanded={isSeasonExpanded}
                aria-label={
                  isSeasonExpanded ? "Collapse upcoming season" : "Expand upcoming season"
                }
                className="button psl-vault-action-button psl-button-icon psl-upcoming-collapse-button"
                onClick={() => toggleSeasonCollapsed(selectedSeason)}
                type="button"
              >
                {isSeasonExpanded ? (
                  <ChevronDown aria-hidden="true" size={16} />
                ) : (
                  <ChevronRight aria-hidden="true" size={16} />
                )}
              </button>
              <div className="psl-upcoming-collapse-cell psl-upcoming-collapse-primary">
                <span>Season</span>
                <strong>{selectedSeason.name}</strong>
                <small>{setLabel(selectedSeason.selectedSet)}</small>
              </div>
              <div className="psl-upcoming-collapse-cell">
                <span>Regular season start</span>
                <strong>{formatOptionalDate(selectedSeason.seasonStartDate)}</strong>
                <small>{formatDateRange(selectedSeason.seasonStartDate, selectedSeason.seasonEndDate)}</small>
              </div>
              <div className="psl-upcoming-collapse-cell">
                <span>Participants</span>
                <strong>{participantFraction(selectedSeason)}</strong>
                <small>{countLabel(selectedSeason.pendingInviteCount, "pending invite")}</small>
              </div>
              <div className="psl-upcoming-collapse-cell psl-upcoming-collapse-phase">
                <span>Status</span>
                <strong>{formatLifecyclePhase(selectedSeason.lifecyclePhase)}</strong>
                <small>{publishStatus(selectedSeason)}</small>
              </div>
            </div>

            {isSeasonExpanded ? (
              <div
                className="psl-upcoming-season-details"
                id={`upcoming-season-details-${selectedSeason.id}`}
              >
                <div className="psl-upcoming-command-grid">
                <section className="psl-upcoming-season-summary" aria-label="Upcoming season info">
                  <div className="psl-upcoming-season-title-row">
                    <div>
                      <p className="heading">Season dossier</p>
                      <h3 className="title is-5">{selectedSeason.name}</h3>
                      <p className="psl-upcoming-season-context">
                        {formatLifecyclePhase(selectedSeason.lifecyclePhase)} · starts {formatOptionalDate(selectedSeason.seasonStartDate)}
                      </p>
                    </div>
                    <div className="psl-upcoming-season-participants" aria-label="Accepted participants">
                      <Users aria-hidden="true" size={18} />
                      <span>{participantFraction(selectedSeason)}</span>
                    </div>
                  </div>

                  <dl className="psl-upcoming-required-grid">
                    <ReadonlyField
                      label="Primary deck set"
                      value={setLabel(selectedSeason.selectedSet)}
                    />
                    <ReadonlyField
                      label="Regular season dates"
                      value={formatDateRange(
                        selectedSeason.seasonStartDate,
                        selectedSeason.seasonEndDate
                      )}
                    />
                    <ReadonlyField
                      label="Week starts on"
                      value={formatWeekDay(selectedSeason.weekStartDay)}
                    />
                    <ReadonlyField
                      label="Playoff dates"
                      value={formatDateRange(
                        selectedSeason.playoffStartDate,
                        selectedSeason.playoffEndDate
                      )}
                    />
                  </dl>
                </section>

                <section className="psl-upcoming-edit-section" aria-label="Edit section">
                  <div className="psl-upcoming-section-heading">
                    <div>
                      <p className="heading">Preseason controls</p>
                      <h4 className="title is-6">Optional settings</h4>
                    </div>
                    <div className="psl-upcoming-edit-actions">
                      <button
                        className="button psl-vault-action-button"
                        onClick={() =>
                          navigate(`/commissioner/seasons/${encodeURIComponent(selectedSeason.id)}/rules`)
                        }
                        type="button"
                      >
                        <Pencil aria-hidden="true" size={16} />
                        <span>Edit rules</span>
                      </button>
                      <button
                        className="button psl-vault-action-button"
                        onClick={() =>
                          navigate(`/commissioner/seasons/${encodeURIComponent(selectedSeason.id)}/manage`)
                        }
                        type="button"
                      >
                        <Settings aria-hidden="true" size={16} />
                        <span>Manage season</span>
                      </button>
                      <button
                        className="button psl-vault-action-button is-danger is-outlined"
                        disabled={isCancelingSeason}
                        onClick={requestCancelSeason}
                        type="button"
                      >
                        <Trash2 aria-hidden="true" size={16} />
                        <span>Cancel season</span>
                      </button>
                      <button
                        aria-label={
                          isEditorOpen
                            ? "Close upcoming season settings editor"
                            : "Edit upcoming season settings"
                        }
                        className="psl-profile-edit-button psl-upcoming-season-edit-button"
                        onClick={toggleEditor}
                        title={
                          isEditorOpen
                            ? "Close upcoming season settings editor"
                            : "Edit upcoming season settings"
                        }
                        type="button"
                      >
                        {isEditorOpen ? <X aria-hidden="true" size={20} /> : <Pencil aria-hidden="true" size={20} />}
                      </button>
                    </div>
                  </div>
                  {isEditorOpen ? (
                    <>
                    <div className="psl-upcoming-edit-grid">
                      <SelectField
                        label="Participant limit"
                        onChange={(value) => updateEditField("participantLimit", value)}
                        options={PARTICIPANT_LIMIT_OPTIONS}
                        value={editForm.participantLimit}
                      />
                      <label className="field psl-create-season-field psl-upcoming-checkbox-field">
                        <span className="label">Include Commissioner as Member</span>
                        <span className="control psl-create-season-toggle-control">
                          <input
                            checked={editForm.includeCommissionerAsMember}
                            onChange={(event) =>
                              updateEditField("includeCommissionerAsMember", event.target.checked)
                            }
                            type="checkbox"
                          />
                        </span>
                      </label>
                      <SelectField
                        label="Deck minimum size"
                        onChange={(value) => updateEditField("deckMinimumSize", value)}
                        options={DECK_MINIMUM_SIZE_OPTIONS}
                        value={editForm.deckMinimumSize}
                      />
                      <SelectField
                        label="Max copies per card"
                        onChange={(value) => updateEditField("maxCopiesPerCard", value)}
                        options={MAX_COPIES_OPTIONS}
                        value={editForm.maxCopiesPerCard}
                      />
                      <SelectField
                        label="Initial pack count"
                        onChange={(value) => updateEditField("initialPackCount", value)}
                        options={INITIAL_PACK_OPTIONS}
                        value={editForm.initialPackCount}
                      />
                      <SelectField
                        help="Include 1 pack per bye week."
                        label="Season packs"
                        onChange={(value) => updateEditField("seasonPackCount", value)}
                        options={SEASON_PACK_OPTIONS}
                        value={editForm.seasonPackCount}
                      />
                      {selectedSeason.additionalSelectedSets.length > 0 ? (
                        <SelectField
                          label="Additional set packs"
                          onChange={(value) => updateEditField("secondarySeasonPackCount", value)}
                          options={SEASON_PACK_OPTIONS}
                          value={editForm.secondarySeasonPackCount}
                        />
                      ) : null}
                      <div className="field psl-create-season-field">
                        <span className="label">Playoff format</span>
                        <p>
                          {playoffFormatSummary(
                            playoffPlayerCount(
                              selectedSeason,
                              numberField(editForm.participantLimit, SEASON_SETTING_DEFAULTS.participantLimit)
                            )
                          )}
                        </p>
                      </div>
                    </div>
                    {/* Save changes confirms in the save dialog, where a refused save stays (#361, #725). */}
                    <div className="psl-upcoming-edit-actions">
                      <button className="button psl-vault-action-button" onClick={discardEdits} type="button">
                        <RotateCcw aria-hidden="true" size={16} />
                        <span>Discard</span>
                      </button>
                      <button
                        className="button is-primary"
                        disabled={!hasEditedSettings}
                        onClick={() => setIsSaveDialogOpen(true)}
                        type="button"
                      >
                        <Save aria-hidden="true" size={16} />
                        <span>Save changes</span>
                      </button>
                    </div>
                    </>
                  ) : (
                    <dl className="psl-upcoming-display-grid">
                      <ReadonlyField
                        label="Participant limit"
                        value={`${selectedSeason.participantLimit} members`}
                      />
                      <ReadonlyField
                        label="Include Commissioner as Member"
                        value={selectedSeason.includeCommissionerAsMember ? "Included" : "Excluded"}
                      />
                      <ReadonlyField
                        label="Deck minimum size"
                        value={`${selectedSeason.deckMinimumSize} cards`}
                      />
                      <ReadonlyField
                        label="Max copies per card"
                        value={
                          selectedSeason.maxCopiesPerCard === null
                            ? "Unlimited"
                            : String(selectedSeason.maxCopiesPerCard)
                        }
                      />
                      <ReadonlyField
                        label="Initial pack count"
                        value={countLabel(selectedSeason.initialPackCount, "pack")}
                      />
                      <ReadonlyField
                        label="Season packs"
                        value={countLabel(selectedSeason.seasonPackCount, "pack")}
                      />
                      {selectedSeason.additionalSelectedSets.length > 0 ? (
                        <ReadonlyField
                          label="Additional set packs"
                          value={countLabel(selectedSeason.secondarySeasonPackCount, "pack")}
                        />
                      ) : null}
                      <ReadonlyField
                        label="Playoff format"
                        value={playoffFormatSummary(playoffPlayerCount(selectedSeason))}
                      />
                    </dl>
                  )}
                </section>
                </div>

                <div className="psl-upcoming-operations-grid">
                <SeasonInvitePanel invites={invites} seasonId={selectedSeason.id} />

                <section className="psl-upcoming-schedule-section" aria-label="Upcoming season schedule">
                  <div className="psl-upcoming-section-heading">
                    <div className="psl-upcoming-collapsible-heading">
                      <button
                        aria-controls={`upcoming-schedule-details-${selectedSeason.id}`}
                        aria-expanded={!isScheduleCollapsed}
                        aria-label={isScheduleCollapsed ? "Expand schedule" : "Collapse schedule"}
                        className="button psl-vault-action-button psl-button-icon psl-upcoming-collapse-button"
                        onClick={toggleScheduleCollapsed}
                        type="button"
                      >
                        {isScheduleCollapsed ? (
                          <ChevronRight aria-hidden="true" size={16} />
                        ) : (
                          <ChevronDown aria-hidden="true" size={16} />
                        )}
                      </button>
                      <div>
                        <p className="heading">Pairings</p>
                        <h4 className="title is-6">Schedule</h4>
                      </div>
                    </div>
                    {/* A published schedule is read-only here. */}
                    {!isScheduleCollapsed && schedule?.status !== "published" && canWriteSchedule ? (
                      <button
                        className="button psl-vault-action-button"
                        disabled={isScheduleLoading || isScheduleMutating || schedule === null}
                        onClick={requestShuffleSchedule}
                        type="button"
                      >
                        <Shuffle aria-hidden="true" size={16} />
                        <span>Shuffle schedule</span>
                      </button>
                    ) : null}
                  </div>
                  {!isScheduleCollapsed ? (
                    <div
                      className="psl-upcoming-schedule-details"
                      id={`upcoming-schedule-details-${selectedSeason.id}`}
                    >
            
                      {!isScheduleLoading && schedule ? (
                        <ScheduleWeekTable
                          disabled={isScheduleMutating}
                          onPageChange={setSchedulePageIndex}
                          pageIndex={schedulePageIndex}
                          weeks={scheduleWeeks}
                        />
                      ) : null}
                      {!isScheduleLoading && hasLoadedSchedule && !schedule ? (
                        <p>No schedule available.</p>
                      ) : null}
                      {!isScheduleLoading && hasLoadedSchedule && !schedule && canGenerateSchedule && canWriteSchedule ? (
                        <button
                          className="button psl-vault-action-button"
                          disabled={isScheduleMutating}
                          onClick={generateSchedule}
                          type="button"
                        >
                          <CalendarPlus aria-hidden="true" size={16} />
                          <span>Generate schedule</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </section>
                </div>
              </div>
            ) : null}
                </div>
              );
            })}
          </div>
            {filteredSeasons.length > SEASONS_PAGE_SIZE ? (
              <RowPager
                noun="season"
                onPageChange={setSeasonPage}
                page={currentSeasonPage}
                pageSize={SEASONS_PAGE_SIZE}
                total={filteredSeasons.length}
              />
            ) : null}
          </>
        ) : null}
      </section>

      {confirmElements}
      <SaveChangesDialog
        error={saveSettingsError}
        isOpen={isSaveDialogOpen}
        isSaving={isSavingSettings}
        onCancel={() => {
          setSaveSettingsError(null);
          setIsSaveDialogOpen(false);
        }}
        onConfirm={() => void confirmSaveEdits()}
        onDiscard={discardEdits}
        seasonName={selectedSeason?.name ?? ""}
      />
      <CancelSeasonDialog
        error={cancelSeasonError}
        isCanceling={isCancelingSeason}
        onBack={() => {
          focusOpenDialog();
          setCancelSeasonDialogStep("first");
        }}
        onCancel={() => setCancelSeasonDialogStep(null)}
        onConfirm={() => void confirmCancelSeason()}
        onContinue={() => {
          // So a held Enter doesn't press the final confirm, which takes Continue's place.
          focusOpenDialog();
          setCancelSeasonDialogStep("final");
        }}
        seasonName={selectedSeason?.name ?? ""}
        step={cancelSeasonDialogStep}
      />
      {/* Last, so Back or a link opens it over the save or cancel dialog (#361). */}
      {leaveWarning}
    </div>
  );
}

// Every upcoming season, page by page, so the summary and Find season cover them all; the list pages them by 25 (#725).
async function loadAllUpcomingSeasons(): Promise<SeasonDetail[]> {
  const seasons: SeasonDetail[] = [];
  for (;;) {
    const page = await listCommissionerUpcomingSeasons({ limit: 100, offset: seasons.length });
    seasons.push(...page.items);
    if (!page.pagination.hasMore || page.items.length === 0) {
      return seasons;
    }
  }
}

// The line under a row's phase: what its publish blockers leave to do, else the Season page's word for a season
// that hasn't started. "season_already_published" leaves nothing; the page has no Publish (#725).
function publishStatus(season: SeasonDetail): string {
  const needs = season.publishBlockers
    .filter((blocker) => !blocker.startsWith("season_already_"))
    .map((blocker) => PUBLISH_BLOCKER_NEEDS[blocker] ?? blocker.replaceAll("_", " "));
  return needs.length > 0 ? `Needs ${new Intl.ListFormat("en-GB").format(needs)}` : "Upcoming";
}

async function loadOptionalSchedule(
  seasonId: string,
  view: SeasonScheduleView
): Promise<SeasonSchedule | null> {
  try {
    return await loadSeasonSchedule(seasonId, view);
  } catch (caught) {
    if (caught instanceof ApiClientError && caught.code === "schedule_not_found") {
      return null;
    }
    throw caught;
  }
}

function SaveChangesDialog({
  error,
  isOpen,
  isSaving,
  onCancel,
  onConfirm,
  onDiscard,
  seasonName
}: {
  error: string | null;
  isOpen: boolean;
  isSaving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  onDiscard: () => void;
  seasonName: string;
}) {
  if (!isOpen) {
    return null;
  }

  return (
    <ConfirmationDialog
      actions={
        <>
          <button className="button" disabled={isSaving} onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="button psl-vault-action-button" disabled={isSaving} onClick={onDiscard} type="button">
            <RotateCcw aria-hidden="true" size={16} />
            <span>Discard changes</span>
          </button>
          <button className="button is-primary" disabled={isSaving} onClick={onConfirm} type="button">
            <Save aria-hidden="true" size={16} />
            <span>{isSaving ? "Saving" : "Save changes"}</span>
          </button>
        </>
      }
      headingId="save-upcoming-season-dialog-heading"
      isOpen={isOpen}
      isPending={isSaving}
      onClose={onCancel}
      title="Save Upcoming Season changes"
    >
      {/* The edited season can be on another page than the season just opened. */}
      <p>Save edited optional settings for {seasonName}?</p>
      <p>Discard resets the edit section to the current published settings.</p>
      {error ? (
        <p className="help is-danger" role="alert">
          {error}
        </p>
      ) : null}
    </ConfirmationDialog>
  );
}

function CancelSeasonDialog({
  error,
  isCanceling,
  onBack,
  onCancel,
  onConfirm,
  onContinue,
  seasonName,
  step
}: {
  error: string | null;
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
    ? "cancel-upcoming-season-final-dialog-heading"
    : "cancel-upcoming-season-dialog-heading";

  return (
    <ConfirmationDialog
      actions={
        <>
          {isFinalStep ? (
            <button className="button" disabled={isCanceling} onClick={onBack} type="button">
              Back
            </button>
          ) : null}
          <button className="button" disabled={isCanceling} onClick={onCancel} type="button">
            Keep season
          </button>
          {isFinalStep ? (
            <button
              className="button is-danger"
              disabled={isCanceling}
              // The second click of a double-click on Continue lands here; it isn't a choice to delete the season.
              onClick={(event) => event.detail < 2 && onConfirm()}
              type="button"
            >
              <Trash2 aria-hidden="true" size={16} />
              <span>{isCanceling ? "Canceling" : "Cancel and delete season"}</span>
            </button>
          ) : (
            <button className="button psl-vault-action-button" onClick={onContinue} type="button">
              Continue
            </button>
          )}
        </>
      }
      headingId={headingId}
      isOpen={step !== null}
      isPending={isCanceling}
      onClose={onCancel}
      title={isFinalStep ? "Cancel Upcoming Season Permanently" : "Cancel Upcoming Season"}
    >
      {isFinalStep ? (
        <>
          <p>
            Canceling will delete {displayName}, release all members, and remove outstanding
            invites.
          </p>
          <p>{CANNOT_UNDO}</p>
          {error ? (
            <p className="help is-danger" role="alert">
              {error}
            </p>
          ) : null}
        </>
      ) : (
        <>
          <p>
            This will cancel and delete {displayName}. All members and pending invites will be
            released from this season.
          </p>
          <p>Continue only if this upcoming season should be permanently removed.</p>
        </>
      )}
    </ConfirmationDialog>
  );
}

function ReadonlyField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function SelectField({
  help,
  label,
  onChange,
  options,
  value
}: {
  help?: string;
  label: string;
  onChange: (value: string) => void;
  options: Array<string | { label: string; value: string }>;
  value: string;
}) {
  const helpId = useId();
  return (
    <label className="field psl-create-season-field">
      <span className="label">{label}</span>
      <span className="control">
        <span className="select is-fullwidth">
          <select
            aria-describedby={help ? helpId : undefined}
            aria-label={label}
            onChange={(event) => onChange(event.target.value)}
            value={value}
          >
            {options.map((option) => {
              const optionValue = typeof option === "string" ? option : option.value;
              const optionLabel = typeof option === "string" ? option : option.label;
              return (
                <option key={optionValue || optionLabel} value={optionValue}>
                  {optionLabel}
                </option>
              );
            })}
          </select>
        </span>
      </span>
      {/* A span, not a p: a label holds only phrasing content. */}
      {help ? (
        <span className="help" id={helpId}>
          {help}
        </span>
      ) : null}
    </label>
  );
}

function emptyEditForm(): UpcomingSeasonEditState {
  return {
    participantLimit: String(SEASON_SETTING_DEFAULTS.participantLimit),
    includeCommissionerAsMember: true,
    deckMinimumSize: String(SEASON_SETTING_DEFAULTS.deckMinimumSize),
    maxCopiesPerCard: "",
    initialPackCount: String(SEASON_SETTING_DEFAULTS.initialPackCount),
    seasonPackCount: String(SEASON_SETTING_DEFAULTS.seasonPackCount),
    secondarySeasonPackCount: String(SEASON_SETTING_DEFAULTS.secondarySeasonPackCount),
    playoffSlots: String(SEASON_SETTING_DEFAULTS.playoffSlots)
  };
}

function editFormFromSeason(season: SeasonDetail): UpcomingSeasonEditState {
  return {
    participantLimit: String(season.participantLimit),
    includeCommissionerAsMember: season.includeCommissionerAsMember,
    deckMinimumSize: String(season.deckMinimumSize),
    maxCopiesPerCard: season.maxCopiesPerCard === null ? "" : String(season.maxCopiesPerCard),
    initialPackCount: String(season.initialPackCount),
    seasonPackCount: String(season.seasonPackCount),
    secondarySeasonPackCount: String(season.secondarySeasonPackCount),
    playoffSlots: String(season.playoffSlots)
  };
}

function toSettingsPayload(
  season: SeasonDetail,
  form: UpcomingSeasonEditState
): SeasonSettingsPayload {
  return {
    selectedSetId: season.selectedSetId,
    secondarySelectedSetId: season.additionalSelectedSetIds[0] ?? null,
    additionalSelectedSetIds: season.additionalSelectedSetIds,
    seasonStartDate: season.seasonStartDate,
    weekStartDay: season.weekStartDay,
    businessTimezone: season.businessTimezone,
    seasonEndDate: season.seasonEndDate,
    playoffStartDate: season.playoffStartDate,
    playoffEndDate: season.playoffEndDate,
    playoffSlots: numberField(form.playoffSlots, SEASON_SETTING_DEFAULTS.playoffSlots),
    participantLimit: numberField(form.participantLimit, SEASON_SETTING_DEFAULTS.participantLimit),
    includeCommissionerAsMember: form.includeCommissionerAsMember,
    deckMinimumSize: numberField(form.deckMinimumSize, SEASON_SETTING_DEFAULTS.deckMinimumSize),
    initialPackCount: numberField(form.initialPackCount, SEASON_SETTING_DEFAULTS.initialPackCount, 0),
    seasonPackCount: numberField(form.seasonPackCount, SEASON_SETTING_DEFAULTS.seasonPackCount, 0),
    secondarySeasonPackCount:
      season.additionalSelectedSets.length > 0
        ? numberField(form.secondarySeasonPackCount, SEASON_SETTING_DEFAULTS.secondarySeasonPackCount, 0)
        : 0,
    maxCopiesPerCard: form.maxCopiesPerCard.trim() ? numberField(form.maxCopiesPerCard, 1) : null
  };
}

function participantFraction(season: SeasonDetail): string {
  return `${season.activeParticipantCount}/${season.participantLimit}`;
}

function buildUpcomingQueueStats(seasons: SeasonDetail[]): {
  nextSeasonName: string;
  nextStartLabel: string;
  participantTotal: string;
} {
  const datedSeasons = seasons.filter((season) => season.seasonStartDate !== null);
  const nextSeason = datedSeasons.reduce<SeasonDetail | null>((current, season) => {
    if (current === null || season.seasonStartDate! < current.seasonStartDate!) {
      return season;
    }
    return current;
  }, null);

  // Shown only with seasons listed, so no next season means none has a start date (#725).
  return {
    nextSeasonName: nextSeason?.name ?? "No season has a start date",
    nextStartLabel: nextSeason ? formatOptionalDate(nextSeason.seasonStartDate) : "Not set",
    participantTotal: nextSeason ? participantFraction(nextSeason) : "—"
  };
}

function setLabel(set: SeasonDetail["selectedSet"]): string {
  return set ? `${set.name} (${set.code.toUpperCase()})` : "Not selected";
}


function formatWeekDay(value: WeekDay): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

function range(start: number, end: number): string[] {
  return Array.from({ length: end - start + 1 }, (_, index) => String(start + index));
}
