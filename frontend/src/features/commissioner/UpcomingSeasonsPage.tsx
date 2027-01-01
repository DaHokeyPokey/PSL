import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import { useAuthSession } from "../../app/AuthSessionContext";
import { countLabel } from "../../app/formatCount";
import { formatMatchDate, formatOptionalDate, formatShortDate, formatWeekDates } from "../../app/formatTime";
import {
  SeasonDetail,
  SeasonSchedule,
  SeasonScheduleView,
  generateDraftSchedule,
  listCommissionerUpcomingSeasons,
  loadSeason,
  loadSeasonParticipants,
  loadSeasonSchedule,
  shuffleDraftSchedule,
  updateSeasonSettings
} from "../../api/seasons";
import { ConfirmationDialog, focusOpenDialog } from "../../components/ConfirmationDialog";
import { LoadError } from "../../components/LoadError";
import { ToastNotification } from "../../components/ToastNotification";
import { useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { WeekPicker } from "../../components/WeekPicker";
import { playoffFormatSummary, playoffPlayerCount } from "../playoffs/playoffFormat";
import { buildScheduleWeeks, formatScheduleMatch } from "../schedule/ScheduleWeekTable";
import { SeasonInfoList, type SeasonInfoRow } from "../seasons/SeasonInfoList";
import { formatLifecyclePhase, removedDateErrors } from "../seasons/seasonSettings";
import { isSeasonSettingsStale, safeSeasonError } from "../seasons/seasonErrors";
import { CancelSeasonZone } from "./CancelSeasonZone";
import { SeasonInvitePanel, useSeasonInvites } from "./SeasonInvitePanel";
import { canCancelSeason, canCreateSeason, canWriteSeasonSchedule } from "./seasonPermissions";
import {
  CalendarFields,
  CommissionerMemberField,
  DeckAndPackFields,
  focusWrongDate,
  keepLockedFieldsSaved,
  lockedEditsNote,
  ParticipantLimitField,
  PlayoffFields,
  SetFields,
  setChoice,
  settingsFormFromSeason,
  settingsLocks,
  settingsPayload,
  SettingsSection,
  type SeasonSettingsForm,
  waitsForScheduleCheck
} from "./SeasonSettingsFields";

const SEASONS_PAGE_SIZE = 25;
// What each publish blocker leaves to do (#563, #722).
const PUBLISH_BLOCKER_NEEDS: Record<string, string> = {
  season_name_required: "name",
  selected_set_required: "primary deck set",
  season_start_date_required: "start date",
  regular_season_end_date_required: "end date",
  playoff_start_date_required: "playoff dates",
  playoff_end_date_required: "playoff dates",
  valid_playoff_slots_required: "2, 4, 6 or 8 playoff slots",
  valid_pack_counts_required: "valid pack counts",
  valid_regular_season_dates_required: "an end date after the start date",
  valid_playoff_dates_required: "a playoff end date after its start date"
};

export function UpcomingSeasonsPage({
  onCount,
  onSeasonCanceled,
  onSeasonsChange
}: {
  // Told how many seasons the list holds, for the rail (#722).
  onCount: (count: number) => void;
  // Told which season a cancel deleted, which can move the dashboard's focus to another season (#724).
  onSeasonCanceled: (seasonId: string) => void;
  // Told after a saved change, which can start a season and so move the dashboard's focus to it.
  onSeasonsChange: () => void;
}) {
  const session = useAuthSession();
  // Null until a load succeeds, so a pending or failed load is never shown as an empty list.
  const [seasons, setSeasons] = useState<SeasonDetail[] | null>(null);
  // A failed list load stays on the page with Try again, which bumps the key to load again (#725).
  const [seasonsLoadError, setSeasonsLoadError] = useState<string | null>(null);
  const [seasonsLoadKey, setSeasonsLoadKey] = useState(0);
  const [seasonPage, setSeasonPage] = useState(0);
  const [seasonSearchQuery, setSeasonSearchQuery] = useState("");
  const [openSeasonId, setOpenSeasonId] = useState("");
  // The open season's settings while they are edited.
  const [editForm, setEditForm] = useState<SeasonSettingsForm | null>(null);
  const [isSaveDialogOpen, setIsSaveDialogOpen] = useState(false);
  // A failed settings save stays in its dialog (#361).
  const [saveSettingsError, setSaveSettingsError] = useState<string | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  // The open season's schedule check holds an edit, so no save sends it before the answer (AID-885).
  const [isSaveWaiting, setIsSaveWaiting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Numbers each season's count reload, so only that season's newest answer lands (#725).
  const countReloadRef = useRef<Record<string, number>>({});

  useEffect(() => {
    let isMounted = true;
    void loadAllUpcomingSeasons()
      .then((items) => {
        if (isMounted) {
          setSeasons(items);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setSeasonsLoadError(safeSeasonError(caught, "The upcoming seasons couldn't be loaded."));
        }
      });

    return () => {
      isMounted = false;
    };
  }, [seasonsLoadKey]);

  const seasonCount = seasons?.length ?? null;
  useEffect(() => {
    if (seasonCount !== null) {
      onCount(seasonCount);
    }
  }, [onCount, seasonCount]);

  function retryLoadSeasons() {
    setSeasonsLoadError(null);
    setSeasonsLoadKey((key) => key + 1);
  }

  const changeSeason = useCallback((seasonId: string, change: (season: SeasonDetail) => SeasonDetail) => {
    setSeasons((current) => current?.map((season) => (season.id === seasonId ? change(season) : season)) ?? null);
  }, []);

  // A row's pending invites and seats after an invite is sent or canceled: the server's counts, not worked out here (#725).
  const reloadSeasonCounts = useCallback(
    (seasonId: string) => {
      const request = (countReloadRef.current[seasonId] ?? 0) + 1;
      countReloadRef.current[seasonId] = request;
      const isLatest = () => countReloadRef.current[seasonId] === request;
      loadSeason(seasonId).then(
        ({ activeParticipantCount, pendingInviteCount }) => {
          if (isLatest()) {
            // A season canceled meanwhile is gone from the list and stays gone.
            changeSeason(seasonId, (season) => ({ ...season, activeParticipantCount, pendingInviteCount }));
          }
        },
        () => {
          if (isLatest()) {
            setError("Pending invite and seat counts could not be refreshed.");
          }
        }
      );
    },
    [changeSeason]
  );

  // The server's copy of a row after a settings save or reload.
  function replaceSeason(updatedSeason: SeasonDetail) {
    // A count reload still out from before must not undo the row's counts, nor report an error.
    countReloadRef.current[updatedSeason.id] = (countReloadRef.current[updatedSeason.id] ?? 0) + 1;
    setSeasons(
      (current) =>
        current && upcomingSeasons(current.map((season) => (season.id === updatedSeason.id ? updatedSeason : season)))
    );
  }

  const openSeason = seasons?.find((season) => season.id === openSeasonId) ?? null;
  const isDirty = editForm !== null && openSeason !== null && hasEdits(editForm, openSeason);
  // Edited but unsaved upcoming season settings warn before leaving (#361).
  const leaveWarning = useUnsavedChangesWarning(isDirty, "this form");
  const filteredSeasons = useMemo(() => {
    const query = seasonSearchQuery.trim().toLowerCase();
    return (seasons ?? []).filter((season) => seasonSearchText(season).includes(query));
  }, [seasonSearchQuery, seasons]);
  // A list shorter than it was (a search, a cancel) keeps the pager on its last page.
  const lastPage = Math.max(Math.ceil(filteredSeasons.length / SEASONS_PAGE_SIZE) - 1, 0);
  const currentPage = Math.min(seasonPage, lastPage);
  const firstRow = currentPage * SEASONS_PAGE_SIZE;
  const pagedSeasons = filteredSeasons.slice(firstRow, firstRow + SEASONS_PAGE_SIZE);

  // Collapsing the open season or opening another one asks about unsaved settings first.
  function toggleSeason(season: SeasonDetail) {
    if (isDirty) {
      setIsSaveDialogOpen(true);
      return;
    }
    setEditForm(null);
    setNotice(null);
    setError(null);
    setOpenSeasonId((current) => (current === season.id ? "" : season.id));
  }

  function closeSaveDialog() {
    setSaveSettingsError(null);
    setIsSaveDialogOpen(false);
  }

  function discardEdits() {
    closeSaveDialog();
    setEditForm(null);
  }

  async function confirmSaveEdits() {
    if (!openSeason || !editForm || isSaveWaiting) {
      return;
    }
    focusOpenDialog();
    setIsSavingSettings(true);
    setError(null);
    setSaveSettingsError(null);
    setNotice(null);
    try {
      // A hidden row's schedule check is gone, so an edit that waits for its answer asks the published view first; a draft
      // beside it doesn't hide it (AID-886, AID-888).
      const isRowShown = pagedSeasons.some((season) => season.id === openSeason.id);
      const isUnchecked = !isRowShown && waitsForScheduleCheck(editForm, openSeason, settingsLocks(openSeason, undefined));
      const locks = isUnchecked
        ? settingsLocks(openSeason, (await loadOptionalSchedule(openSeason.id, "published")) !== null)
        : {};
      const form = keepLockedFieldsSaved(editForm, openSeason, locks);
      // The server refuses a removed date. The row can be closed or on another page, so the form's data is checked, not
      // its inputs, and the edits stay for the commissioner to fix (#911).
      const removedDates = Object.values(removedDateErrors(form, openSeason));
      if (removedDates.length > 0) {
        setSaveSettingsError(removedDates.join(" "));
        return;
      }
      const notSaved = lockedEditsNote(editForm, openSeason, locks);
      // The row is hidden, so the dialog says what the lock kept, and with nothing left there is nothing to send (AID-888).
      if (!hasEdits(form, openSeason)) {
        setEditForm(form);
        setSaveSettingsError(notSaved || null);
        return;
      }
      const updatedSeason = await updateSeasonSettings(openSeason.id, settingsPayload(form), openSeason.settingsVersion);
      replaceSeason(updatedSeason);
      onSeasonsChange();
      setIsSaveDialogOpen(false);
      setEditForm(null);
      setNotice(notSaved ? `Upcoming season settings saved. ${notSaved}` : "Upcoming season settings saved.");
    } catch (caught) {
      const message = safeSeasonError(caught, "Upcoming season settings could not be saved.");
      // Saved elsewhere since the list loaded: the row shows the season as it is now, with no edit left to put old values
      // back (#909).
      const reloaded = isSeasonSettingsStale(caught) ? await loadSeason(openSeason.id).catch(() => null) : null;
      if (reloaded) {
        replaceSeason(reloaded);
        setEditForm(null);
      }
      setSaveSettingsError(message);
    } finally {
      setIsSavingSettings(false);
    }
  }

  function removeCanceledSeason(seasonId: string, message: string) {
    setSeasons((current) => current?.filter((season) => season.id !== seasonId) ?? null);
    onSeasonCanceled(seasonId);
    setOpenSeasonId("");
    setEditForm(null);
    setNotice(message);
  }

  return (
    <>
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

      <section aria-labelledby="upcoming-seasons-heading" className="box psl-season-panel">
        <div className="psl-season-panel-head">
          <h2 className="psl-season-panel-title" id="upcoming-seasons-heading">
            Upcoming Seasons
          </h2>
          {seasons?.length ? (
            <>
              <p className="psl-season-panel-note">{countLabel(seasons.length, "season")}</p>
              <div className="control has-icons-left psl-season-panel-action psl-commissioner-finder">
                <input
                  aria-label="Find season"
                  className="input"
                  onChange={(event) => {
                    setSeasonSearchQuery(event.target.value);
                    setSeasonPage(0);
                  }}
                  placeholder="Find season: name, date, phase or set"
                  type="search"
                  value={seasonSearchQuery}
                />
                <span className="icon is-left">
                  <Search aria-hidden="true" size={16} />
                </span>
              </div>
            </>
          ) : null}
        </div>

        {seasonsLoadError ? (
          <LoadError message={seasonsLoadError} onRetry={retryLoadSeasons} />
        ) : seasons === null ? (
          <p className="psl-commissioner-state" role="status">
            Loading upcoming seasons…
          </p>
        ) : null}

        {seasons?.length === 0 ? (
          <div className="psl-commissioner-state">
            <p>No upcoming seasons.</p>
            {/* Only for a viewer who can create a season, not every Commissioner the portal lets in. */}
            {canCreateSeason(session) ? (
              <Link className="button is-small" to="/commissioner/create-season">
                Create a season
              </Link>
            ) : null}
          </div>
        ) : null}

        {seasons?.length ? (
          <>
            <NextSeasonStrip seasons={seasons} />
            {filteredSeasons.length === 0 ? (
              <p className="psl-commissioner-state">No matching upcoming seasons.</p>
            ) : (
              <>
                {/* Each cell names its column itself, out of sight here and shown on phones. */}
                <div aria-hidden="true" className="psl-commissioner-queue-head">
                  <span />
                  <span>Season</span>
                  <span>Regular season</span>
                  <span>Players</span>
                  <span>Status</span>
                  <span />
                </div>
                <ul className="psl-commissioner-rows">
                  {pagedSeasons.map((season) => (
                    <UpcomingSeasonRow
                      editForm={season.id === openSeasonId ? editForm : null}
                      isDirty={isDirty}
                      isOpen={season.id === openSeasonId}
                      key={season.id}
                      onCanceled={(message) => removeCanceledSeason(season.id, message)}
                      onDiscardEdits={discardEdits}
                      onEdit={setEditForm}
                      onInvitesChanged={reloadSeasonCounts}
                      onSaveEdits={() => setIsSaveDialogOpen(true)}
                      onSaveWaitingChange={setIsSaveWaiting}
                      onToggle={() => toggleSeason(season)}
                      season={season}
                      setError={setError}
                      setNotice={setNotice}
                    />
                  ))}
                </ul>
              </>
            )}
            <div className="psl-season-panel-foot psl-commissioner-foot is-actions">
              <span aria-live="polite">
                {lastPage > 0
                  ? `${firstRow + 1}–${firstRow + pagedSeasons.length} of ${countLabel(filteredSeasons.length, "season")}`
                  : `${filteredSeasons.length} of ${countLabel(seasons.length, "season")}`}
              </span>
              {/* aria-disabled, not disabled, so focus stays on the button at the first or last page. */}
              <div className="psl-commissioner-foot-actions">
                <button
                  aria-disabled={currentPage === 0}
                  aria-label="Previous seasons"
                  className="button is-small"
                  onClick={() => setSeasonPage(Math.max(currentPage - 1, 0))}
                  type="button"
                >
                  Previous
                </button>
                <button
                  aria-disabled={currentPage === lastPage}
                  aria-label="Next seasons"
                  className="button is-small"
                  onClick={() => setSeasonPage(Math.min(currentPage + 1, lastPage))}
                  type="button"
                >
                  Next
                </button>
              </div>
            </div>
          </>
        ) : null}
      </section>

      <SaveChangesDialog
        error={saveSettingsError}
        isDirty={isDirty}
        isOpen={isSaveDialogOpen}
        isSaving={isSavingSettings}
        isWaiting={isSaveWaiting}
        onCancel={closeSaveDialog}
        onConfirm={() => void confirmSaveEdits()}
        onDiscard={discardEdits}
        seasonName={openSeason?.name ?? ""}
      />
      {/* Last, so Back or a link opens it over the save or cancel dialog (#361). */}
      {leaveWarning}
    </>
  );
}

// Every upcoming season, page by page, so the summary and Find season cover them all; the list pages them by 25 (#725).
export async function loadAllUpcomingSeasons(): Promise<SeasonDetail[]> {
  const seasons: SeasonDetail[] = [];
  for (;;) {
    const page = await listCommissionerUpcomingSeasons({ limit: 100, offset: seasons.length });
    seasons.push(...page.items);
    if (!page.pagination.hasMore || page.items.length === 0) {
      return seasons;
    }
  }
}

function hasEdits(form: SeasonSettingsForm, season: SeasonDetail): boolean {
  return JSON.stringify(form) !== JSON.stringify(settingsFormFromSeason(season));
}

// The server's rule for this list (list_commissioner_upcoming_seasons): only scheduled seasons, so one whose saved start
// date has come leaves it; by start date, then name and id, with a season without a start date last.
function upcomingSeasons(seasons: SeasonDetail[]): SeasonDetail[] {
  const compare = (one: string, two: string) => (one < two ? -1 : one > two ? 1 : 0);
  return seasons
    .filter((season) => season.status === "scheduled")
    .sort(
      (one, two) =>
        compare(one.seasonStartDate ?? "9999-12-31", two.seasonStartDate ?? "9999-12-31") ||
        compare(one.name, two.name) ||
        compare(one.id, two.id)
    );
}

// The season with the nearest start date. Shown only with seasons listed, so none means none has a start date (#725).
function NextSeasonStrip({ seasons }: { seasons: SeasonDetail[] }) {
  const next = seasons.reduce<SeasonDetail | null>(
    (current, season) =>
      season.seasonStartDate && (!current?.seasonStartDate || season.seasonStartDate < current.seasonStartDate)
        ? season
        : current,
    null
  );
  return (
    <dl aria-label="Next season" className="psl-stat-strip">
      <div>
        <dt>Next to start</dt>
        <dd>{next?.name ?? "No season has a start date"}</dd>
      </div>
      <div>
        <dt>Starts</dt>
        <dd>{formatOptionalDate(next?.seasonStartDate ?? null)}</dd>
      </div>
      <div>
        <dt>Seats filled</dt>
        <dd>
          {next
            ? `${next.activeParticipantCount} of ${next.participantLimit} · ${countLabel(next.pendingInviteCount, "pending invite")}`
            : "—"}
        </dd>
      </div>
    </dl>
  );
}

function UpcomingSeasonRow({
  editForm,
  isDirty,
  isOpen,
  onCanceled,
  onDiscardEdits,
  onEdit,
  onInvitesChanged,
  onSaveEdits,
  onSaveWaitingChange,
  onToggle,
  season,
  setError,
  setNotice
}: {
  // Null while the settings are only read.
  editForm: SeasonSettingsForm | null;
  isDirty: boolean;
  isOpen: boolean;
  onCanceled: (message: string) => void;
  onDiscardEdits: () => void;
  onEdit: (form: SeasonSettingsForm) => void;
  onInvitesChanged: (seasonId: string) => void;
  onSaveEdits: () => void;
  onSaveWaitingChange: (isWaiting: boolean) => void;
  onToggle: () => void;
  season: SeasonDetail;
  setError: (message: string | null) => void;
  setNotice: (message: string | null) => void;
}) {
  const navigate = useNavigate();
  const session = useAuthSession();
  // Undefined until it loads, null when the season has none.
  const [schedule, setSchedule] = useState<SeasonSchedule | null | undefined>(undefined);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [scheduleReloadKey, setScheduleReloadKey] = useState(0);
  // The settings' locks ask the published view itself, since Pairings shows a draft first (AID-888). Undefined until it
  // answers; a failed read leaves the fields on, and the server still refuses (AID-882).
  const [isPublished, setIsPublished] = useState<boolean | undefined>(undefined);
  const invites = useSeasonInvites(isOpen ? season : null, setNotice, setError, onInvitesChanged);
  const { rememberRoster } = invites;
  const seasonPath = `/commissioner/seasons/${encodeURIComponent(season.id)}`;
  const nameId = `upcoming-season-${season.id}`;
  const needs = publishNeeds(season);
  const additionalSetCount = season.additionalSelectedSets.length;
  const statusDetail = needs || (isOpen && !scheduleError && schedule !== undefined ? scheduleStatus(schedule) : null);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    let isLatest = true;
    setSchedule(undefined);
    setScheduleError(null);
    setIsPublished(undefined);
    // Pairings shows the draft, else the published schedule, which it only shows: a season with one must not get a second,
    // unpublishable draft (#725). One published read serves it and the locks, which a draft never hides (AID-888).
    const draft = loadOptionalSchedule(season.id, "draft");
    const published = loadOptionalSchedule(season.id, "published");
    draft
      .then((loaded) => loaded ?? published)
      .then(
        (loaded) => {
          if (isLatest) {
            setSchedule(loaded);
          }
        },
        () => {
          if (isLatest) {
            setScheduleError("The schedule couldn't be loaded.");
          }
        }
      );
    published.then(
      (loaded) => {
        if (isLatest) {
          setIsPublished(loaded !== null);
        }
      },
      () => {
        if (isLatest) {
          setIsPublished(false);
        }
      }
    );
    return () => {
      isLatest = false;
    };
    // A saved start date moves the schedule's weeks (_schedule_rounds_to_redate), so it loads them again.
  }, [isOpen, scheduleReloadKey, season.id, season.seasonStartDate]);

  // When each pending invite expires, and the members' pictures. The panel works without them.
  useEffect(() => {
    if (isOpen) {
      loadSeasonParticipants(season.id).then(rememberRoster, () => undefined);
    }
  }, [isOpen, rememberRoster, season.id]);

  return (
    <li>
      <div className={`psl-commissioner-queue-row${isOpen ? " is-open" : ""}`}>
        <button
          aria-controls={`upcoming-season-details-${season.id}`}
          aria-describedby={nameId}
          aria-expanded={isOpen}
          aria-label={isOpen ? "Collapse upcoming season" : "Expand upcoming season"}
          className="psl-commissioner-queue-toggle"
          onClick={onToggle}
          type="button"
        >
          {isOpen ? <ChevronDown aria-hidden="true" size={16} /> : <ChevronRight aria-hidden="true" size={16} />}
        </button>
        <div>
          <span className="psl-commissioner-queue-label">Season</span>{" "}
          <h3 id={nameId}>{season.name}</h3>
          <small>
            {season.selectedSet ? setChoice(season.selectedSet).label : "Not selected"}
            {additionalSetCount > 0 ? ` + ${countLabel(additionalSetCount, "set")}` : null}
          </small>
        </div>
        <div>
          <span className="psl-commissioner-queue-label">Regular season</span>{" "}
          <b className={season.seasonStartDate ? undefined : "is-unset"}>
            {season.seasonStartDate ? `Starts ${formatMatchDate(season.seasonStartDate)}` : "No start date"}
          </b>
          <small>{regularSeasonDates(season)}</small>
        </div>
        <div>
          <span className="psl-commissioner-queue-label">Players</span>{" "}
          <b>{`${season.activeParticipantCount} / ${season.participantLimit}`}</b>
          <small>{countLabel(season.pendingInviteCount, "pending invite")}</small>
        </div>
        <div>
          <span className="psl-commissioner-queue-label">Status</span>{" "}
          <b>{needs ? "Published, setup incomplete" : "Published"}</b>
          {statusDetail ? <small>{statusDetail}</small> : null}
        </div>
        <div className="psl-commissioner-queue-actions">
          <button
            aria-label={`Manage season for ${season.name}`}
            className="button is-small"
            onClick={() => navigate(`${seasonPath}/manage`)}
            type="button"
          >
            Manage season
          </button>
          <button
            aria-label={`Edit rules for ${season.name}`}
            className="button is-small"
            onClick={() => navigate(`${seasonPath}/rules`)}
            type="button"
          >
            Edit rules
          </button>
        </div>
      </div>

      {isOpen ? (
        <div className="psl-commissioner-queue-body" id={`upcoming-season-details-${season.id}`}>
          <UpcomingSettings
            form={editForm}
            isDirty={isDirty}
            isScheduled={isPublished}
            onChange={onEdit}
            onDiscard={onDiscardEdits}
            onSave={onSaveEdits}
            onWaitingChange={onSaveWaitingChange}
            season={season}
          />
          <SeasonInvitePanel className="psl-commissioner-subpanel" heading="h4" invites={invites} season={season} />
          <UpcomingPairings
            canWrite={canWriteSeasonSchedule(season, session)}
            error={scheduleError}
            onChange={setSchedule}
            onRetry={() => setScheduleReloadKey((key) => key + 1)}
            schedule={schedule}
            season={season}
          />
          {canCancelSeason(season, session) ? <CancelSeasonZone onCanceled={onCanceled} season={season} /> : null}
        </div>
      ) : null}
    </li>
  );
}

function UpcomingSettings({
  form,
  isDirty,
  isScheduled,
  onChange,
  onDiscard,
  onSave,
  onWaitingChange,
  season
}: {
  form: SeasonSettingsForm | null;
  isDirty: boolean;
  // A published schedule fixes the dates it was made from and whether the commissioner counts as a member. Undefined
  // until the schedule loads.
  isScheduled: boolean | undefined;
  onChange: (form: SeasonSettingsForm) => void;
  onDiscard: () => void;
  onSave: () => void;
  // Told whether Save waits for the schedule check, for the page's save dialog.
  onWaitingChange: (isWaiting: boolean) => void;
  season: SeasonDetail;
}) {
  const format = playoffFormatSummary(playoffPlayerCount(season));

  const locks = settingsLocks(season, isScheduled);
  // A field the published schedule's answer locks shows its saved value at once, and the page's edit follows, so the save
  // never sends it; every other edit stays (AID-882).
  const shownForm = form && keepLockedFieldsSaved(form, season, locks);
  const isWaiting = shownForm !== null && waitsForScheduleCheck(shownForm, season, locks);
  useEffect(() => {
    if (shownForm && shownForm !== form) {
      onChange(shownForm);
    }
  }, [form, onChange, shownForm]);
  // A row that closes or hides checks nothing, so the dialog waits no more.
  useEffect(() => {
    onWaitingChange(isWaiting);
    return () => onWaitingChange(false);
  }, [isWaiting, onWaitingChange]);

  // Save changes confirms in the save dialog, where a refused save stays (#361, #725).
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isDirty && !isWaiting && !focusWrongDate(event.currentTarget)) {
      onSave();
    }
  }

  const fields = shownForm
    ? {
        form: shownForm,
        locks,
        onChange: (patch: Partial<SeasonSettingsForm>) => onChange({ ...shownForm, ...patch })
      }
    : null;
  return (
    <section aria-labelledby="upcoming-settings-heading" className="psl-commissioner-subpanel">
      <div className="psl-season-panel-head">
        <h4 className="psl-season-panel-title" id="upcoming-settings-heading">
          Settings
        </h4>
        {fields ? null : (
          <button
            aria-label="Edit settings"
            className="button is-small psl-season-panel-action"
            onClick={() => onChange(settingsFormFromSeason(season))}
            type="button"
          >
            Edit
          </button>
        )}
      </div>
      {fields ? (
        <form onSubmit={handleSubmit}>
          <SettingsSection heading="h5" label="Sets">
            <SetFields {...fields} />
          </SettingsSection>
          <SettingsSection heading="h5" label="Calendar">
            <CalendarFields {...fields} season={season} />
          </SettingsSection>
          <SettingsSection heading="h5" label="Members, decks and packs">
            <ParticipantLimitField {...fields} />
            <CommissionerMemberField {...fields} />
            <DeckAndPackFields {...fields} season={season} />
          </SettingsSection>
          <SettingsSection heading="h5" label="Playoffs">
            <PlayoffFields {...fields} season={season} />
          </SettingsSection>
          <div className="psl-season-panel-foot psl-commissioner-foot is-actions">
            <div className="psl-commissioner-foot-actions">
              <button className="button is-small" onClick={onDiscard} type="button">
                Discard
              </button>
              <button className="button is-small is-primary" disabled={!isDirty || isWaiting} type="submit">
                Save changes
              </button>
            </div>
          </div>
        </form>
      ) : (
        <>
          <SeasonInfoList rows={settingsFacts(season)} />
          <p className="psl-season-panel-foot">{`Playoffs: ${format.charAt(0).toLowerCase()}${format.slice(1)}`}</p>
        </>
      )}
    </section>
  );
}

function UpcomingPairings({
  canWrite,
  error,
  onChange,
  onRetry,
  schedule,
  season
}: {
  // Generate and Shuffle as the server allows them (#728).
  canWrite: boolean;
  error: string | null;
  onChange: (schedule: SeasonSchedule) => void;
  onRetry: () => void;
  // Undefined until it loads, null when the season has none.
  schedule: SeasonSchedule | null | undefined;
  season: SeasonDetail;
}) {
  const [weekId, setWeekId] = useState("");
  const [isChanging, setIsChanging] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction({ hasQuietCancel: true });
  const weeks = useMemo(() => buildScheduleWeeks(schedule ?? null), [schedule]);
  const week = weeks.find(({ id }) => id === weekId) ?? weeks[0];
  const isDraft = schedule?.status === "draft";

  async function change(request: () => Promise<SeasonSchedule>, fallback: string) {
    setIsChanging(true);
    try {
      onChange(await request());
      setWeekId("");
    } catch (caught) {
      throw new Error(safeSeasonError(caught, fallback));
    } finally {
      setIsChanging(false);
    }
  }

  function generateSchedule() {
    confirmAction({
      confirmLabel: "Generate schedule",
      message: `Generate the schedule for ${season.name}?`,
      run: () => change(() => generateDraftSchedule(season.id, false), "Schedule could not be generated."),
      success: "Schedule generated.",
      title: "Generate schedule"
    });
  }

  function shuffleSchedule() {
    confirmAction({
      confirmLabel: "Shuffle schedule",
      danger: true,
      message: "Replace this draft round robin with a shuffled version?",
      run: () => change(() => shuffleDraftSchedule(season.id, true), "Schedule could not be shuffled."),
      success: "Schedule shuffled.",
      title: "Shuffle schedule"
    });
  }

  let body = null;
  if (error) {
    body = <LoadError message={error} onRetry={onRetry} />;
  } else if (schedule === undefined) {
    body = (
      <p className="psl-commissioner-state" role="status">
        Loading schedule…
      </p>
    );
  } else if (schedule === null) {
    body = (
      <div className="psl-commissioner-state">
        <p>
          No schedule yet.
          {canWrite ? <small>Generate a draft round robin from the members who joined.</small> : null}
        </p>
        {canWrite ? (
          <button className="button is-small is-primary" disabled={isChanging} onClick={generateSchedule} type="button">
            Generate schedule
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <section aria-labelledby="upcoming-pairings-heading" className="psl-commissioner-subpanel">
      {confirmElements}
      <div className="psl-season-panel-head">
        <h4 className="psl-season-panel-title" id="upcoming-pairings-heading">
          Pairings
        </h4>
        {error || schedule === undefined ? null : (
          <p className="psl-season-panel-note">
            {schedule === null ? "No schedule yet" : isDraft ? "Draft" : "Published"}
          </p>
        )}
      </div>
      {body}
      {schedule && !isDraft ? (
        <div className="psl-commissioner-state">
          <p>
            {`Published · ${countLabel(weeks.length, "week")}`}
            <small>Shown read-only here.</small>
          </p>
        </div>
      ) : null}
      {schedule && !week ? <p className="psl-commissioner-state">No weeks scheduled.</p> : null}
      {schedule && week ? (
        <>
          <div className="psl-commissioner-pairings-week">
            <WeekPicker
              isCounted
              isDisabled={isChanging}
              onChange={setWeekId}
              weekId={week.id}
              weeks={weeks.map(({ id, roundNumber, roundStartDate }) => ({
                dates: formatWeekDates(roundStartDate),
                id,
                label: `Week ${roundNumber}`
              }))}
            />
          </div>
          <table
            aria-label={`Week ${week.roundNumber} pairings`}
            className="table is-fullwidth psl-season-table is-tight psl-commissioner-pairings"
          >
            <tbody>
              {week.matches.map((match) => (
                <tr className={match.isBye ? "is-bye" : undefined} key={match.id}>
                  <td>{formatScheduleMatch(match)}</td>
                </tr>
              ))}
              {week.matches.length === 0 ? (
                <tr>
                  <td>No matches this week.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </>
      ) : null}
      {isDraft && canWrite ? (
        <div className="psl-season-panel-foot psl-commissioner-foot is-actions">
          <div className="psl-commissioner-foot-actions">
            <button
              className="button is-small is-danger is-outlined"
              disabled={isChanging}
              onClick={shuffleSchedule}
              type="button"
            >
              Shuffle schedule
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

// Null when the season has no schedule in this view.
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
  isDirty,
  isOpen,
  isSaving,
  isWaiting,
  onCancel,
  onConfirm,
  onDiscard,
  seasonName
}: {
  error: string | null;
  // False once a lock leaves nothing to save, so Save stays off under its explanation (AID-889).
  isDirty: boolean;
  isOpen: boolean;
  isSaving: boolean;
  // The schedule check holds an edit, so Save waits for its answer.
  isWaiting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  onDiscard: () => void;
  seasonName: string;
}) {
  return (
    <ConfirmationDialog
      actions={
        <>
          <button className="button is-ghost" disabled={isSaving} onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="button" disabled={isSaving} onClick={onDiscard} type="button">
            Discard changes
          </button>
          <button
            className="button is-primary"
            disabled={isSaving || isWaiting || !isDirty}
            onClick={onConfirm}
            type="button"
          >
            {isSaving ? "Saving" : "Save changes"}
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

// "Needs: start date, playoff dates": what the season's publish blockers leave to do; empty when nothing.
// "season_already_published" leaves nothing; the page has no Publish (#725).
function publishNeeds(season: SeasonDetail): string {
  const needs = season.publishBlockers
    .filter((blocker) => !blocker.startsWith("season_already_"))
    .map((blocker) => PUBLISH_BLOCKER_NEEDS[blocker] ?? blocker.replaceAll("_", " "));
  return needs.length > 0 ? `Needs: ${[...new Set(needs)].join(", ")}` : "";
}

function scheduleStatus(schedule: SeasonSchedule | null): string {
  if (schedule === null) {
    return "Schedule not generated yet";
  }
  return schedule.status === "published" ? "Schedule published" : "Draft schedule";
}

function seasonSearchText(season: SeasonDetail): string {
  return [
    season.name,
    formatOptionalDate(season.seasonStartDate),
    formatOptionalDate(season.seasonEndDate),
    formatLifecyclePhase(season.lifecyclePhase),
    ...[season.selectedSet, ...season.additionalSelectedSets].map((set) => (set ? setChoice(set).label : "Not selected"))
  ]
    .join(" ")
    .toLowerCase();
}

function settingsFacts(season: SeasonDetail): SeasonInfoRow[] {
  return [
    { label: "Primary deck set", value: season.selectedSet ? setChoice(season.selectedSet).label : "Not selected" },
    {
      label: "Week starts on",
      value: `${season.weekStartDay.charAt(0).toUpperCase()}${season.weekStartDay.slice(1)}`
    },
    { label: "Regular season", value: shortDates(season.seasonStartDate, season.seasonEndDate) },
    { label: "Playoffs", value: shortDates(season.playoffStartDate, season.playoffEndDate) },
    { label: "Participant limit", value: `${season.participantLimit} members` },
    { label: "Commissioner plays", value: season.includeCommissionerAsMember ? "Included" : "Excluded" },
    { label: "Deck minimum size", value: `${season.deckMinimumSize} cards` },
    {
      label: "Max copies per card",
      value: season.maxCopiesPerCard === null ? "Unlimited" : String(season.maxCopiesPerCard)
    },
    { label: "Packs", value: `${season.initialPackCount} to start · ${season.seasonPackCount} in season` },
    ...(season.additionalSelectedSets.length > 0
      ? [{ label: "Additional set packs", value: countLabel(season.secondarySeasonPackCount, "pack") }]
      : [])
  ];
}

// "Mar 6 – May 1".
function shortDates(start: string | null, end: string | null): string {
  if (!start && !end) {
    return "Not set";
  }
  return [start, end].map((date) => (date ? formatShortDate(date) : "Not set")).join(" – ");
}

// "Mar 6 – May 1, 2027", with both years when the season crosses one.
function regularSeasonDates({ seasonEndDate: end, seasonStartDate: start }: SeasonDetail): string {
  if (!start || !end) {
    return start ? "End date not set" : end ? `Ends ${formatShortDate(end)}, ${end.slice(0, 4)}` : "Dates not set";
  }
  const startYear = start.slice(0, 4) === end.slice(0, 4) ? "" : `, ${start.slice(0, 4)}`;
  return `${formatShortDate(start)}${startYear} – ${formatShortDate(end)}, ${end.slice(0, 4)}`;
}
