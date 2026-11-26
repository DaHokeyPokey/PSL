import {
  CalendarPlus,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Save,
  Search,
  Send,
  Shuffle,
  Trash2,
  Users
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiClientError } from "../../api/client";
import { useAuthSession } from "../../app/AuthSessionContext";
import { hasPermission } from "../../auth/permissions";
import {
  SeasonDetail,
  SeasonInviteCandidate,
  SeasonSchedule,
  SeasonScheduleView,
  SeasonSettingsPayload,
  WeekDay,
  cancelSeasonInvite,
  cancelUpcomingSeason,
  generateDraftSchedule,
  listCommissionerUpcomingSeasons,
  loadSeasonSchedule,
  searchSeasonInviteCandidates,
  sendSeasonInvite,
  shuffleDraftSchedule,
  updateSeasonSettings
} from "../../api/seasons";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { MagicSymbol } from "../../components/MagicSymbol";
import { ToastNotification } from "../../components/ToastNotification";
import { ScheduleWeekTable, buildScheduleWeeks } from "../schedule/ScheduleWeekTable";
import { safeSeasonError } from "../seasons/seasonErrors";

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
const SEASON_PACK_OPTIONS = range(0, 15);
// shortcut: shows the first 100 members by name and the search box finds the rest, page on hasMore if the league outgrows that.
const INVITE_CANDIDATE_LIMIT = 100;
const PLAYOFF_SLOT_OPTIONS = ["2", "4", "6", "8"];

export function UpcomingSeasonsPage() {
  const [seasons, setSeasons] = useState<SeasonDetail[]>([]);
  const [selectedSeasonId, setSelectedSeasonId] = useState("");
  const [expandedSeasonId, setExpandedSeasonId] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isMembersCollapsed, setIsMembersCollapsed] = useState(true);
  const [isScheduleCollapsed, setIsScheduleCollapsed] = useState(true);
  const [schedule, setSchedule] = useState<SeasonSchedule | null>(null);
  const [hasLoadedSchedule, setHasLoadedSchedule] = useState(false);
  const [canGenerateSchedule, setCanGenerateSchedule] = useState(false);
  const [isScheduleLoading, setIsScheduleLoading] = useState(false);
  const [isScheduleMutating, setIsScheduleMutating] = useState(false);
  const [schedulePageIndex, setSchedulePageIndex] = useState(0);
  const [isScheduleSaveDialogOpen, setIsScheduleSaveDialogOpen] = useState(false);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editForm, setEditForm] = useState<UpcomingSeasonEditState>(emptyEditForm());
  const [isSaveDialogOpen, setIsSaveDialogOpen] = useState(false);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [seasonSearchQuery, setSeasonSearchQuery] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [candidates, setCandidates] = useState<SeasonInviteCandidate[]>([]);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<Set<string>>(() => new Set());
  const [isSearchingMembers, setIsSearchingMembers] = useState(false);
  const [hasLoadedCandidates, setHasLoadedCandidates] = useState(false);
  const [invitingUserIds, setInvitingUserIds] = useState<Set<string>>(() => new Set());
  const [cancelingInviteIds, setCancelingInviteIds] = useState<Set<string>>(() => new Set());
  const [isSendingSelectedInvites, setIsSendingSelectedInvites] = useState(false);
  const [cancelSeasonDialogStep, setCancelSeasonDialogStep] =
    useState<CancelSeasonDialogStep | null>(null);
  const [isCancelingSeason, setIsCancelingSeason] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const session = useAuthSession();
  // Matches the backend: the Admin role bypasses permission checks.
  const canWriteSchedule =
    session.status === "authenticated" &&
    (session.user.roles.includes("admin") || hasPermission(session.user.permissions, "schedule.write"));
  // Live selection for async handlers, whose closures keep the season they started with.
  const selectedSeasonIdRef = useRef(selectedSeasonId);

  useEffect(() => {
    selectedSeasonIdRef.current = selectedSeasonId;
  }, [selectedSeasonId]);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    void listCommissionerUpcomingSeasons()
      .then((response) => {
        if (!isMounted) {
          return;
        }
        setSeasons(response.items);
        setSelectedSeasonId("");
        setExpandedSeasonId("");
        setEditForm(emptyEditForm());
        setError(null);
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "Upcoming seasons could not be loaded."));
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

  const selectedSeason = useMemo(() => {
    return seasons.find((season) => season.id === selectedSeasonId) ?? null;
  }, [seasons, selectedSeasonId]);
  const filteredSeasons = useMemo(() => {
    const normalizedQuery = seasonSearchQuery.trim().toLowerCase();
    if (!normalizedQuery) {
      return seasons;
    }
    return seasons.filter((season) =>
      [
        season.name,
        formatDate(season.seasonStartDate),
        formatDate(season.seasonEndDate),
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

  useEffect(() => {
    let isMounted = true;
    if (!selectedSeason) {
      setCandidates([]);
      setSelectedCandidateIds(new Set());
      setHasLoadedCandidates(false);
      return () => {
        isMounted = false;
      };
    }

    setIsSearchingMembers(true);
    setHasLoadedCandidates(false);
    void searchSeasonInviteCandidates(selectedSeason.id, { limit: INVITE_CANDIDATE_LIMIT })
      .then((response) => {
        if (!isMounted) {
          return;
        }
        setCandidates(response.items);
        setSelectedCandidateIds(new Set());
        setError(null);
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "Members could not be loaded."));
        }
      })
      .finally(() => {
        if (isMounted) {
          setHasLoadedCandidates(true);
          setIsSearchingMembers(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [selectedSeason]);

  const currentEditForm = selectedSeason ? editFormFromSeason(selectedSeason) : emptyEditForm();
  const hasEditedSettings =
    selectedSeason !== null && JSON.stringify(editForm) !== JSON.stringify(currentEditForm);
  const selectedInviteCount = candidates.filter(
    (candidate) => selectedCandidateIds.has(candidate.userId) && candidate.canInvite
  ).length;
  const scheduleWeeks = useMemo(() => buildScheduleWeeks(schedule), [schedule]);

  const ensureScheduleLoaded = useCallback(
    async (seasonId: string) => {
      if (isScheduleLoading || hasLoadedSchedule) {
        return;
      }
      setIsScheduleLoading(true);
      setError(null);
      setNotice(null);
      try {
        const existingSchedule = await loadOptionalSchedule(seasonId, "draft");
        // A season with a published schedule must not get a second, unpublishable draft.
        setCanGenerateSchedule(
          existingSchedule === null && (await loadOptionalSchedule(seasonId, "published")) === null
        );
        setSchedule(existingSchedule);
        setSchedulePageIndex(0);
        setHasLoadedSchedule(true);
      } catch {
        setHasLoadedSchedule(true);
        setError("Schedule could not be loaded.");
      } finally {
        setIsScheduleLoading(false);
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
    setIsMembersCollapsed(true);
    resetScheduleState();
    setIsEditorOpen(false);
    setIsSaveDialogOpen(false);
    setEditForm(nextSeason === null ? emptyEditForm() : editFormFromSeason(nextSeason));
    setSearchQuery("");
    setCandidates([]);
    setSelectedCandidateIds(new Set());
    setCancelingInviteIds(new Set());
    setCancelSeasonDialogStep(null);
    setHasLoadedCandidates(false);
    setNotice(null);
    setError(null);
  }

  function resetScheduleState() {
    setIsScheduleCollapsed(true);
    setSchedule(null);
    setHasLoadedSchedule(false);
    setCanGenerateSchedule(false);
    setIsScheduleLoading(false);
    setIsScheduleMutating(false);
    setSchedulePageIndex(0);
    setIsScheduleSaveDialogOpen(false);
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
      setIsMembersCollapsed(true);
      setIsScheduleCollapsed(true);
      return;
    }
    if (isEditorOpen && hasEditedSettings) {
      setIsSaveDialogOpen(true);
      return;
    }
    setExpandedSeasonId(season.id);
    if (selectedSeasonId === season.id) {
      setIsMembersCollapsed(true);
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

  function toggleMembersCollapsed() {
    setIsMembersCollapsed((current) => !current);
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
    setIsSavingSettings(true);
    setError(null);
    setNotice(null);
    try {
      const updatedSeason = await updateSeasonSettings(
        selectedSeason.id,
        toSettingsPayload(selectedSeason, editForm)
      );
      setSeasons((current) =>
        current.map((season) => (season.id === updatedSeason.id ? updatedSeason : season))
      );
      setEditForm(editFormFromSeason(updatedSeason));
      setIsSaveDialogOpen(false);
      setIsEditorOpen(false);
      setNotice("Upcoming season settings saved.");
    } catch (caught) {
      setError(safeSeasonError(caught, "Upcoming season settings could not be saved."));
    } finally {
      setIsSavingSettings(false);
    }
  }

  async function generateSchedule() {
    if (!selectedSeason) {
      return;
    }
    const seasonId = selectedSeason.id;
    // The commissioner may open another season while this runs; its panel must keep its own state.
    const isStillSelected = () => selectedSeasonIdRef.current === seasonId;
    setIsScheduleMutating(true);
    setNotice(null);
    setError(null);
    try {
      const generatedSchedule = await generateDraftSchedule(seasonId, false);
      if (!isStillSelected()) {
        return;
      }
      setSchedule(generatedSchedule);
      setSchedulePageIndex(0);
      setNotice("Schedule generated.");
    } catch (caught) {
      if (isStillSelected()) {
        setError(safeSeasonError(caught, "Schedule could not be generated."));
      }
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
    setIsScheduleSaveDialogOpen(true);
    setNotice(null);
    setError(null);
  }

  function discardScheduleShuffle() {
    setIsScheduleSaveDialogOpen(false);
  }

  async function confirmShuffleSchedule() {
    if (!selectedSeason) {
      return;
    }
    setIsScheduleMutating(true);
    setNotice(null);
    setError(null);
    try {
      const shuffledSchedule = await shuffleDraftSchedule(selectedSeason.id, true);
      setSchedule(shuffledSchedule);
      setSchedulePageIndex(0);
      setHasLoadedSchedule(true);
      setIsScheduleSaveDialogOpen(false);
      setNotice("Schedule shuffled.");
    } catch (caught) {
      setError(safeSeasonError(caught, "Schedule could not be shuffled."));
    } finally {
      setIsScheduleMutating(false);
    }
  }

  function requestCancelSeason() {
    if (!selectedSeason) {
      return;
    }
    setCancelSeasonDialogStep("first");
    setNotice(null);
    setError(null);
  }

  async function confirmCancelSeason() {
    if (!selectedSeason) {
      return;
    }
    const canceledSeasonId = selectedSeason.id;
    setIsCancelingSeason(true);
    setError(null);
    setNotice(null);
    try {
      await cancelUpcomingSeason(canceledSeasonId);
      setSeasons((current) => current.filter((season) => season.id !== canceledSeasonId));
      setSelectedSeasonId("");
      setExpandedSeasonId("");
      setIsMembersCollapsed(true);
      resetScheduleState();
      setIsEditorOpen(false);
      setIsSaveDialogOpen(false);
      setCancelSeasonDialogStep(null);
      setEditForm(emptyEditForm());
      setSearchQuery("");
      setCandidates([]);
      setSelectedCandidateIds(new Set());
      setCancelingInviteIds(new Set());
      setHasLoadedCandidates(false);
      setNotice("Upcoming season canceled.");
    } catch (caught) {
      setError(safeSeasonError(caught, "Upcoming season could not be canceled."));
    } finally {
      setIsCancelingSeason(false);
    }
  }

  async function handleSearchMembers() {
    if (!selectedSeason) {
      return;
    }
    setIsSearchingMembers(true);
    setHasLoadedCandidates(false);
    setError(null);
    setNotice(null);
    try {
      const response = await searchSeasonInviteCandidates(selectedSeason.id, {
        query: searchQuery,
        limit: INVITE_CANDIDATE_LIMIT
      });
      setCandidates(response.items);
      setSelectedCandidateIds(new Set());
      setHasLoadedCandidates(true);
    } catch (caught) {
      setError(safeSeasonError(caught, "Members could not be searched."));
    } finally {
      setHasLoadedCandidates(true);
      setIsSearchingMembers(false);
    }
  }

  function toggleCandidateSelection(candidate: SeasonInviteCandidate) {
    if (!candidate.canInvite) {
      return;
    }
    setSelectedCandidateIds((current) => {
      const next = new Set(current);
      if (next.has(candidate.userId)) {
        next.delete(candidate.userId);
      } else {
        next.add(candidate.userId);
      }
      return next;
    });
  }

  async function inviteCandidate(candidate: SeasonInviteCandidate) {
    if (!selectedSeason || !candidate.canInvite) {
      return;
    }
    setInvitingUserIds((current) => new Set(current).add(candidate.userId));
    setError(null);
    setNotice(null);
    try {
      const invite = await sendSeasonInvite(selectedSeason.id, candidate.userId);
      markCandidatePending(candidate.userId, invite.id);
      setNotice(`Invite sent to ${candidate.username}.`);
    } catch (caught) {
      setError(safeSeasonError(caught, `Invite could not be sent to ${candidate.username}.`));
    } finally {
      setInvitingUserIds((current) => {
        const next = new Set(current);
        next.delete(candidate.userId);
        return next;
      });
    }
  }

  async function sendSelectedInvites() {
    if (!selectedSeason) {
      return;
    }
    const selectedCandidates = candidates.filter(
      (candidate) => selectedCandidateIds.has(candidate.userId) && candidate.canInvite
    );
    if (selectedCandidates.length === 0) {
      return;
    }

    setIsSendingSelectedInvites(true);
    setError(null);
    setNotice(null);
    let sentCount = 0;
    let failedCount = 0;
    for (const candidate of selectedCandidates) {
      try {
        const invite = await sendSeasonInvite(selectedSeason.id, candidate.userId);
        sentCount += 1;
        markCandidatePending(candidate.userId, invite.id);
      } catch (caught) {
        void caught;
        failedCount += 1;
      }
    }
    setIsSendingSelectedInvites(false);
    setSelectedCandidateIds(new Set());
    setNotice(batchInviteMessage(sentCount, failedCount));
  }

  async function cancelCandidateInvite(candidate: SeasonInviteCandidate) {
    if (!selectedSeason || candidate.inviteStatus !== "pending" || !candidate.inviteId) {
      return;
    }
    const inviteId = candidate.inviteId;
    setCancelingInviteIds((current) => new Set(current).add(inviteId));
    setError(null);
    setNotice(null);
    try {
      await cancelSeasonInvite(selectedSeason.id, inviteId);
      markCandidateInviteable(candidate.userId);
      setNotice(`Invite canceled for ${candidate.username}.`);
    } catch (caught) {
      setError(safeSeasonError(caught, `Invite could not be canceled for ${candidate.username}.`));
    } finally {
      setCancelingInviteIds((current) => {
        const next = new Set(current);
        next.delete(inviteId);
        return next;
      });
    }
  }

  function markCandidatePending(userId: string, inviteId: string) {
    setCandidates((current) =>
      current.map((candidate) =>
        candidate.userId === userId
          ? { ...candidate, canInvite: false, inviteId, inviteStatus: "pending" }
          : candidate
      )
    );
    setSelectedCandidateIds((current) => {
      const next = new Set(current);
      next.delete(userId);
      return next;
    });
  }

  function markCandidateInviteable(userId: string) {
    setCandidates((current) =>
      current.map((candidate) =>
        candidate.userId === userId
          ? { ...candidate, canInvite: true, inviteId: null, inviteStatus: "inviteable" }
          : candidate
      )
    );
    setSelectedCandidateIds((current) => {
      const next = new Set(current);
      next.delete(userId);
      return next;
    });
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
  
        {!isLoading && seasons.length === 0 ? <p>No upcoming seasons.</p> : null}

        {seasons.length > 0 ? (
          <>
            <div className="psl-upcoming-season-finder">
              <div className="psl-upcoming-season-finder-head">
                <div className="psl-upcoming-season-finder-copy">
                  <p className="heading">Season queue</p>
                  <h3 className="title is-5">Upcoming Seasons</h3>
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
                      onChange={(event) => setSeasonSearchQuery(event.target.value)}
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
            {filteredSeasons.map((selectedSeason) => {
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
                className="button psl-vault-action-button psl-upcoming-collapse-button"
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
                <strong>{formatDate(selectedSeason.seasonStartDate)}</strong>
                <small>{formatDateRange(selectedSeason.seasonStartDate, selectedSeason.seasonEndDate)}</small>
              </div>
              <div className="psl-upcoming-collapse-cell">
                <span>Participants</span>
                <strong>{participantFraction(selectedSeason)}</strong>
                <small>{selectedSeason.pendingInviteCount} pending invites</small>
              </div>
              <div className="psl-upcoming-collapse-cell psl-upcoming-collapse-phase">
                <span>Status</span>
                <strong>{formatLifecyclePhase(selectedSeason.lifecyclePhase)}</strong>
                <small>{selectedSeason.canPublish ? "Ready to publish" : "Setup in progress"}</small>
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
                        {formatLifecyclePhase(selectedSeason.lifecyclePhase)} · starts {formatDate(selectedSeason.seasonStartDate)}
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
                        className="button psl-vault-action-button psl-upcoming-cancel-season-button"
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
                        <MagicSymbol
                          className="psl-tap-action-symbol"
                          symbolClass={isEditorOpen ? "ms-untap" : "ms-tap"}
                          variant="glyph"
                        />
                      </button>
                    </div>
                  </div>
                  {isEditorOpen ? (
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
                      <SelectField
                        label="Playoff slots"
                        onChange={(value) => updateEditField("playoffSlots", value)}
                        options={PLAYOFF_SLOT_OPTIONS}
                        value={editForm.playoffSlots}
                      />
                    </div>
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
                        value={`${selectedSeason.initialPackCount} packs`}
                      />
                      <ReadonlyField
                        label="Season packs"
                        value={`${selectedSeason.seasonPackCount} packs`}
                      />
                      {selectedSeason.additionalSelectedSets.length > 0 ? (
                        <ReadonlyField
                          label="Additional set packs"
                          value={`${selectedSeason.secondarySeasonPackCount} packs`}
                        />
                      ) : null}
                      <ReadonlyField
                        label="Playoff slots"
                        value={`${selectedSeason.playoffSlots} players`}
                      />
                    </dl>
                  )}
                </section>
                </div>

                <div className="psl-upcoming-operations-grid">
                <section className="psl-upcoming-invite-section" aria-label="Member invite search">
                  <div className="psl-upcoming-section-heading">
                    <div className="psl-upcoming-collapsible-heading">
                      <button
                        aria-controls={`upcoming-member-details-${selectedSeason.id}`}
                        aria-expanded={!isMembersCollapsed}
                        aria-label={isMembersCollapsed ? "Expand members" : "Collapse members"}
                        className="button psl-vault-action-button psl-upcoming-collapse-button"
                        onClick={toggleMembersCollapsed}
                        type="button"
                      >
                        {isMembersCollapsed ? (
                          <ChevronRight aria-hidden="true" size={16} />
                        ) : (
                          <ChevronDown aria-hidden="true" size={16} />
                        )}
                      </button>
                      <div>
                        <p className="heading">Roster</p>
                        <h4 className="title is-6">Members</h4>
                      </div>
                    </div>
                    {!isMembersCollapsed ? (
                      <button
                        className="button psl-vault-action-button"
                        disabled={isSendingSelectedInvites || selectedInviteCount === 0}
                        onClick={() => void sendSelectedInvites()}
                        type="button"
                      >
                        <Send aria-hidden="true" size={16} />
                        <span>Send selected invites</span>
                      </button>
                    ) : null}
                  </div>
                  {!isMembersCollapsed ? (
                    <div
                      className="psl-upcoming-member-details"
                      id={`upcoming-member-details-${selectedSeason.id}`}
                    >
                      <div className="psl-upcoming-member-search">
                        <label className="field psl-create-season-field" htmlFor="upcoming-member-search">
                          <span className="label">Search members</span>
                          <span className="control">
                            <input
                              className="input"
                              id="upcoming-member-search"
                              onChange={(event) => setSearchQuery(event.target.value)}
                              type="search"
                              value={searchQuery}
                            />
                          </span>
                        </label>
                        <button
                          className="button psl-vault-action-button psl-upcoming-search-button"
                          disabled={isSearchingMembers}
                          onClick={() => void handleSearchMembers()}
                          type="button"
                        >
                          <Search aria-hidden="true" size={16} />
                          <span>Search members</span>
                        </button>
                      </div>
                      <div className="psl-upcoming-candidate-list">
              
                        {!isSearchingMembers && hasLoadedCandidates && candidates.length === 0 ? (
                          <p>No member results.</p>
                        ) : null}
                        {candidates.map((candidate) => (
                          <div className="psl-upcoming-candidate-row" key={candidate.userId}>
                            <label className="psl-upcoming-candidate-select">
                              <input
                                aria-label={`Select ${candidate.username}`}
                                checked={selectedCandidateIds.has(candidate.userId)}
                                disabled={!candidate.canInvite || invitingUserIds.has(candidate.userId)}
                                onChange={() => toggleCandidateSelection(candidate)}
                                type="checkbox"
                              />
                              <span>{candidate.username}</span>
                            </label>
                            <InviteCandidateAction
                              candidate={candidate}
                              isCanceling={
                                candidate.inviteId
                                  ? cancelingInviteIds.has(candidate.inviteId)
                                  : false
                              }
                              isInviting={invitingUserIds.has(candidate.userId)}
                              onCancel={() => void cancelCandidateInvite(candidate)}
                              onInvite={() => void inviteCandidate(candidate)}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </section>

                <section className="psl-upcoming-schedule-section" aria-label="Upcoming season schedule">
                  <div className="psl-upcoming-section-heading">
                    <div className="psl-upcoming-collapsible-heading">
                      <button
                        aria-controls={`upcoming-schedule-details-${selectedSeason.id}`}
                        aria-expanded={!isScheduleCollapsed}
                        aria-label={isScheduleCollapsed ? "Expand schedule" : "Collapse schedule"}
                        className="button psl-vault-action-button psl-upcoming-collapse-button"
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
                    {!isScheduleCollapsed ? (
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
                          onClick={() => void generateSchedule()}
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
          </>
        ) : null}
      </section>

      <SaveChangesDialog
        isOpen={isSaveDialogOpen}
        isSaving={isSavingSettings}
        onCancel={() => setIsSaveDialogOpen(false)}
        onConfirm={() => void confirmSaveEdits()}
        onDiscard={discardEdits}
      />
      <SaveChangesDialog
        discardMessage="Discard keeps the current draft schedule unchanged."
        heading="Save Upcoming Schedule changes"
        isOpen={isScheduleSaveDialogOpen}
        isSaving={isScheduleMutating}
        message="Replace this draft round robin with a shuffled version?"
        onCancel={() => setIsScheduleSaveDialogOpen(false)}
        onConfirm={() => void confirmShuffleSchedule()}
        onDiscard={discardScheduleShuffle}
      />
      <CancelSeasonDialog
        isCanceling={isCancelingSeason}
        onBack={() => setCancelSeasonDialogStep("first")}
        onCancel={() => setCancelSeasonDialogStep(null)}
        onConfirm={() => void confirmCancelSeason()}
        onContinue={() => setCancelSeasonDialogStep("final")}
        seasonName={selectedSeason?.name ?? ""}
        step={cancelSeasonDialogStep}
      />
    </div>
  );
}

function InviteCandidateAction({
  candidate,
  isCanceling,
  isInviting,
  onCancel,
  onInvite
}: {
  candidate: SeasonInviteCandidate;
  isCanceling: boolean;
  isInviting: boolean;
  onCancel: () => void;
  onInvite: () => void;
}) {
  if (candidate.inviteStatus === "pending") {
    return (
      <button
        aria-label={`Cancel invite ${candidate.username}`}
        className="button psl-vault-action-button psl-upcoming-invite-button psl-upcoming-cancel-invite-button"
        disabled={isCanceling || !candidate.inviteId}
        onClick={onCancel}
        type="button"
      >
        <span className="psl-upcoming-invite-default-label">
          {isCanceling ? "Canceling" : "Invite sent"}
        </span>
        <span className="psl-upcoming-invite-hover-label">
          {isCanceling ? "Canceling" : "Cancel invite"}
        </span>
      </button>
    );
  }
  if (candidate.inviteStatus === "accepted") {
    return <span className="psl-upcoming-invite-status">Invite accepted</span>;
  }
  if (candidate.inviteStatus === "declined") {
    return (
      <div className="psl-upcoming-invite-action-group">
        <span className="psl-upcoming-invite-status">Invite declined</span>
        {candidate.canInvite ? (
          <button
            aria-label={`Invite again ${candidate.username}`}
            className="button psl-vault-action-button psl-upcoming-invite-button"
            disabled={isInviting}
            onClick={onInvite}
            type="button"
          >
            {isInviting ? "Sending" : "Invite again"}
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <button
      aria-label={`Invite ${candidate.username}`}
      className="button psl-vault-action-button psl-upcoming-invite-button"
      disabled={isInviting || !candidate.canInvite}
      onClick={onInvite}
      type="button"
    >
      {isInviting ? "Sending" : "Invite"}
    </button>
  );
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
  discardMessage = "Discard resets the edit section to the current published settings.",
  heading = "Save Upcoming Season changes",
  isOpen,
  isSaving,
  message = "Save edited optional settings for this upcoming season?",
  onCancel,
  onConfirm,
  onDiscard
}: {
  discardMessage?: string;
  heading?: string;
  isOpen: boolean;
  isSaving: boolean;
  message?: string;
  onCancel: () => void;
  onConfirm: () => void;
  onDiscard: () => void;
}) {
  if (!isOpen) {
    return null;
  }

  return (
    <ConfirmationDialog
      actions={
        <>
          <button className="button" disabled={isSaving} onClick={onCancel} type="button">
            Cancel save
          </button>
          <button className="button psl-vault-action-button" disabled={isSaving} onClick={onDiscard} type="button">
            <RotateCcw aria-hidden="true" size={16} />
            <span>Discard changes</span>
          </button>
          <button className="button is-primary" disabled={isSaving} onClick={onConfirm} type="button">
            <Save aria-hidden="true" size={16} />
            <span>{isSaving ? "Saving" : "Confirm changes"}</span>
          </button>
        </>
      }
      headingId="save-upcoming-season-dialog-heading"
      isOpen={isOpen}
      isPending={isSaving}
      title={heading}
    >
      <p>{message}</p>
      <p>{discardMessage}</p>
    </ConfirmationDialog>
  );
}

function CancelSeasonDialog({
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
            <button className="button is-danger" disabled={isCanceling} onClick={onConfirm} type="button">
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
      title={isFinalStep ? "Cancel Upcoming Season Permanently" : "Cancel Upcoming Season"}
    >
      {isFinalStep ? (
        <>
          <p>
            Canceling will delete {displayName}, release all members, and remove outstanding
            invites.
          </p>
          <p>This action is final.</p>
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
  label,
  onChange,
  options,
  value
}: {
  label: string;
  onChange: (value: string) => void;
  options: Array<string | { label: string; value: string }>;
  value: string;
}) {
  return (
    <label className="field psl-create-season-field">
      <span className="label">{label}</span>
      <span className="control">
        <span className="select is-fullwidth">
          <select aria-label={label} onChange={(event) => onChange(event.target.value)} value={value}>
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
    </label>
  );
}

function emptyEditForm(): UpcomingSeasonEditState {
  return {
    participantLimit: "8",
    includeCommissionerAsMember: true,
    deckMinimumSize: "40",
    maxCopiesPerCard: "",
    initialPackCount: "6",
    seasonPackCount: "15",
    secondarySeasonPackCount: "0",
    playoffSlots: "4"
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
    playoffSlots: Number(form.playoffSlots),
    participantLimit: Number(form.participantLimit),
    includeCommissionerAsMember: form.includeCommissionerAsMember,
    deckMinimumSize: Number(form.deckMinimumSize),
    initialPackCount: Number(form.initialPackCount),
    seasonPackCount: Number(form.seasonPackCount),
    secondarySeasonPackCount:
      season.additionalSelectedSets.length > 0 ? Number(form.secondarySeasonPackCount) : 0,
    maxCopiesPerCard: form.maxCopiesPerCard === "" ? null : Number(form.maxCopiesPerCard)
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
  }, seasons[0] ?? null);

  return {
    nextSeasonName: nextSeason?.name ?? "No seasons queued",
    nextStartLabel: nextSeason ? formatDate(nextSeason.seasonStartDate) : "Not set",
    participantTotal: nextSeason ? participantFraction(nextSeason) : "0/0"
  };
}

function setLabel(set: SeasonDetail["selectedSet"]): string {
  return set ? `${set.name} (${set.code.toUpperCase()})` : "Not selected";
}

function formatDate(value: string | null): string {
  if (!value) {
    return "Not set";
  }
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) {
    return value;
  }
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    year: "numeric"
  });
}

function formatDateRange(start: string | null, end: string | null): string {
  if (!start && !end) {
    return "Not set";
  }
  if (!start) {
    return `Start not set - ${formatDate(end)}`;
  }
  if (!end) {
    return `${formatDate(start)} - end not set`;
  }
  return `${formatDate(start)} - ${formatDate(end)}`;
}

function formatWeekDay(value: WeekDay): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

function formatLifecyclePhase(value: string): string {
  return value
    .split("_")
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function batchInviteMessage(sentCount: number, failedCount: number): string {
  const sentWord = sentCount === 1 ? "invite" : "invites";
  if (failedCount === 0) {
    return `${sentCount} ${sentWord} sent.`;
  }
  return `${sentCount} ${sentWord} sent. ${failedCount} failed.`;
}

function range(start: number, end: number): string[] {
  return Array.from({ length: end - start + 1 }, (_, index) => String(start + index));
}
