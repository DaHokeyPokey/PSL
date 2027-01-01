import { FormEvent, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { CardSearchItem, CardSearchResponse, searchCards, searchSelectedSetCards } from "../../api/cards";
import { ApiClientError } from "../../api/client";
import {
  SeasonDetail,
  SeasonParticipant,
  archiveSeason,
  loadSeason,
  loadSeasonParticipants,
  loadSeasonSchedule,
  removeSeasonParticipant,
  updateSeasonSettings
} from "../../api/seasons";
import { CardPoolEntry, loadCompleteCardPool } from "../../api/vault";
import { useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";
import { formatDate } from "../../app/formatTime";
import { playerName } from "../../app/playerName";
import { DisabledReason } from "../../components/DisabledReason";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { useIsPhone } from "../../components/useIsPhone";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { PlayerPicture } from "../seasons/PlayerPicture";
import { isSeasonSettingsStale, safeSeasonError } from "../seasons/seasonErrors";
import { formatLifecyclePhase, formatPhase } from "../seasons/seasonSettings";
import { weeklyAddWeekLabel } from "../seasons/weeklyAddWeeks";
import { SelectedSetQuantityControls, WeeklyAddAdjustmentControls } from "../vault/CardPoolPanel";
import { VaultCardInspector } from "../vault/VaultCardInspector";
import { vaultCardFromSearchItem } from "../vault/VaultCardPresentation";
import { CancelSeasonZone } from "./CancelSeasonZone";
import { canCancelSeason, canManageSeason, isAdminSession } from "./seasonPermissions";
import {
  CalendarFields,
  CommissionerMemberField,
  DeckAndPackFields,
  focusWrongDate,
  keepLockedFieldsSaved,
  ParticipantLimitField,
  PlayoffFields,
  SelectField,
  SetFields,
  setChoice,
  settingsFormFromSeason,
  settingsLocks,
  settingsPayload,
  SettingsSection,
  type SeasonSettingsForm,
  waitsForScheduleCheck
} from "./SeasonSettingsFields";
import { WeeklyAddReopeningControls } from "./WeeklyAddReopeningControls";

type PackField = "initialPackCount" | "seasonPackCount";

interface PackError {
  field: PackField;
  message: string;
}

// Why the server refused a pack total; its message shows next to that field (#459).
const PACK_ERROR_FIELDS: Partial<Record<string, PackField>> = {
  initial_pack_count_below_saved: "initialPackCount",
  initial_pack_count_locked: "initialPackCount",
  season_pack_count_below_pool: "seasonPackCount"
};

// Card pool corrections' views (#731, #871).
const CORRECTION_MODES = [
  ["correct", "Correct the pool"],
  ["adjust", "Adjust a Weekly Add"],
  ["reopen", "Reopen a Weekly Add"]
] as const;
type CorrectionMode = (typeof CORRECTION_MODES)[number][0];

// What each Card pool corrections mode searches (#731): Correct the pool the selected set; Adjust a Weekly Add every
// season set, as the Weekly Add does. Only the selected-set search also matches collector numbers.
const SEARCH_SCOPES = {
  correct: {
    browse: "Browse set",
    empty: "No selected-set cards found.",
    hint: "Card name or collector number",
    loading: "Loading set",
    name: "selected set"
  },
  adjust: {
    browse: "Browse sets",
    empty: "No season-set cards found.",
    hint: "Card name",
    loading: "Loading sets",
    name: "season sets"
  }
};

// The regular season's last Weekly Add week: Week N (stored week N + 1) for the last round its dates fit, as the
// server dates round N, N - 1 weeks after the start and on or before the end date. Without both dates, the calendar's.
function lastRegularSeasonWeeklyAddWeek(season: SeasonDetail): number {
  const { seasonEndDate, seasonStartDate, weeklyAddCurrentWeek } = season;
  if (!seasonStartDate || !seasonEndDate) {
    return weeklyAddCurrentWeek;
  }
  // Date-only ISO strings read as UTC midnight, so the difference is whole days.
  const days = (Date.parse(seasonEndDate) - Date.parse(seasonStartDate)) / 86_400_000;
  return Number.isNaN(days) ? weeklyAddCurrentWeek : Math.max(1, Math.floor(days / 7) + 2);
}

// The owner's cached pool with the server's row for one printing and finish in place: added, changed, or gone at 0.
// The included basic land row (#333) is never stored, so it stays.
function withPoolEntry(entries: CardPoolEntry[], entry: CardPoolEntry): CardPoolEntry[] {
  const others = entries.filter(
    (held) => held.includedBasicLand || held.card.id !== entry.card.id || held.finish !== entry.finish
  );
  return entry.quantity > 0 ? [...others, entry] : others;
}

// The commissioner portal's Manage Season section (#521): a season's settings, its participants, card pool
// corrections and Archive, moved from the retired /seasons/:seasonId/details page.
export function ManageSeasonSection({
  onSeasonCanceled,
  onSeasonLoaded,
  onSeasonsChange,
  seasonId
}: {
  // Told after Cancel season, also when the viewer has left the page.
  onSeasonCanceled: (seasonId: string) => void;
  // Told once this viewer's tools load, so the sidebar links only to a season they manage (#724).
  onSeasonLoaded: (season: SeasonDetail) => void;
  // Told after a change that can move the dashboard's focus to another season.
  onSeasonsChange: () => void;
  seasonId: string;
}) {
  const navigate = useNavigate();
  const isPhone = useIsPhone();
  const session = useAuthSession();
  const { refreshMenuProfile } = useAuthSessionActions();
  const isAdmin = isAdminSession(session);
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [settingsForm, setSettingsForm] = useState<SeasonSettingsForm | null>(null);
  const [participants, setParticipants] = useState<SeasonParticipant[]>([]);
  const [selectedSetQuery, setSelectedSetQuery] = useState("");
  // Card pool corrections' mode (#731); each search keeps the mode it searched for, as the modes search different sets.
  const [correctionMode, setCorrectionMode] = useState<CorrectionMode>("correct");
  const [selectedSetResults, setSelectedSetResults] = useState<{
    mode: CorrectionMode;
    response: CardSearchResponse;
  } | null>(null);
  // The corrections' card whose details are open.
  const [inspectedCard, setInspectedCard] = useState<CardSearchItem | null>(null);
  const [chosenVaultOwnerId, setChosenVaultOwnerId] = useState("");
  const [ownerPool, setOwnerPool] = useState<{ ownerUserId: string; entries: CardPoolEntry[] } | null>(null);
  const [poolReloads, setPoolReloads] = useState(0);
  // Undefined until the published schedule's answer comes.
  const [hasPublishedSchedule, setHasPublishedSchedule] = useState<boolean | undefined>(undefined);
  // What to say on the Dashboard once the season is canceled.
  const [canceledNotice, setCanceledNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [packError, setPackError] = useState<PackError | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isSearchingSelectedSet, setIsSearchingSelectedSet] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [removingParticipantId, setRemovingParticipantId] = useState<string | null>(null);
  const { confirmAction, confirmElements, showSuccess } = useConfirmAction({ hasQuietCancel: true });
  // Edited but unsaved season settings warn before leaving (#361).
  const leaveWarning = useUnsavedChangesWarning(
    canceledNotice === null &&
      season !== null &&
      settingsForm !== null &&
      JSON.stringify(settingsForm) !== JSON.stringify(settingsFormFromSeason(season)),
    "this form"
  );
  // After the warning above has let go of a canceled season's edits.
  useEffect(() => {
    if (canceledNotice !== null) {
      void navigate("/commissioner", { replace: true, state: { successMessage: canceledNotice } });
    }
  }, [canceledNotice, navigate]);
  const canManage = season !== null && canManageSeason(season, isAdmin);
  const isParticipant = (userId: string | null) => participants.some((participant) => participant.user.id === userId);
  // The signed-in participant first, as on the retired /details page.
  const seasonVaultOwnerId = isParticipant(chosenVaultOwnerId)
    ? chosenVaultOwnerId
    : isParticipant(currentUserId)
      ? (currentUserId ?? "")
      : (participants[0]?.user.id ?? "");
  // Everyone changes their own pool only through the Weekly Add; managers correct other players' pools.
  const canEditSeasonVault = Boolean(seasonVaultOwnerId) && seasonVaultOwnerId !== currentUserId;
  // Another owner's pool never stands in while the chosen one loads.
  const seasonVaultOwnerPool = ownerPool?.ownerUserId === seasonVaultOwnerId ? ownerPool.entries : null;

  // The quantity boxes start at the owner's current counts; each save reloads them (#548).
  useEffect(() => {
    if (!canEditSeasonVault) {
      return;
    }
    let isMounted = true;
    void loadCompleteCardPool(seasonId, seasonVaultOwnerId)
      .then((entries) => {
        if (isMounted) {
          setOwnerPool({ ownerUserId: seasonVaultOwnerId, entries });
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "This player's card pool couldn't be loaded."));
        }
      });

    return () => {
      isMounted = false;
    };
  }, [canEditSeasonVault, poolReloads, seasonId, seasonVaultOwnerId]);

  useEffect(() => {
    let isMounted = true;
    void loadSeason(seasonId)
      .then(async (loadedSeason) => {
        // Only the season's managers get its roster here.
        const loadedParticipants = canManageSeason(loadedSeason, isAdmin)
          ? await loadSeasonParticipants(seasonId)
          : null;
        if (isMounted) {
          setSeason(loadedSeason);
          setSettingsForm(settingsFormFromSeason(loadedSeason));
          setParticipants(loadedParticipants?.items ?? []);
          if (loadedParticipants) {
            onSeasonLoaded(loadedSeason);
          }
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "The season couldn't be loaded."));
        }
      });

    return () => {
      isMounted = false;
    };
  }, [isAdmin, onSeasonLoaded, seasonId]);

  // A published schedule fixes whether the commissioner counts as a member, so the field stays off until the answer comes
  // (AID-882). When the read fails the field turns on, and the server still refuses.
  useEffect(() => {
    if (!canManage) {
      return undefined;
    }
    let isMounted = true;
    void loadSeasonSchedule(seasonId, "published").then(
      () => {
        if (isMounted) {
          setHasPublishedSchedule(true);
        }
      },
      () => {
        if (isMounted) {
          setHasPublishedSchedule(false);
        }
      }
    );
    return () => {
      isMounted = false;
    };
  }, [canManage, seasonId]);

  const settingsLock = season ? settingsLocks(season, hasPublishedSchedule) : {};
  // A field the published schedule's answer locks shows its saved value at once, and the edit follows, so the save never
  // sends it; every other edit stays (AID-882).
  const shownForm = season && settingsForm ? keepLockedFieldsSaved(settingsForm, season, settingsLock) : settingsForm;
  const isWaitingForCheck = season !== null && shownForm !== null && waitsForScheduleCheck(shownForm, season, settingsLock);
  useEffect(() => {
    if (shownForm !== settingsForm) {
      setSettingsForm(shownForm);
    }
  }, [settingsForm, shownForm]);

  function handleSaveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!season || !shownForm || isWaitingForCheck) {
      return;
    }

    setError(null);
    setPackError(null);
    if (focusWrongDate(event.currentTarget)) {
      return;
    }
    const currentSeason = season;
    const currentForm = shownForm;
    confirmAction({
      confirmLabel: "Save settings",
      message: `Save settings for ${currentSeason.name}?`,
      run: async () => {
        setPackError(null);
        setIsSavingSettings(true);
        try {
          const updatedSeason = await updateSeasonSettings(
            seasonId,
            settingsPayload(currentForm),
            currentSeason.settingsVersion
          );
          setSeason(updatedSeason);
          onSeasonsChange();
          setSettingsForm(settingsFormFromSeason(updatedSeason));
          setSelectedSetResults(null);
        } catch (caught) {
          const message = safeSeasonError(caught, "We could not save season settings.");
          if (isSeasonSettingsStale(caught)) {
            // Saved elsewhere since this page loaded: show the season as it is now, so no old value goes back.
            const reloaded = await loadSeason(seasonId).catch(() => null);
            if (reloaded) {
              setSeason(reloaded);
              setSettingsForm(settingsFormFromSeason(reloaded));
              setSelectedSetResults(null);
              setError(message);
              return null;
            }
          }
          const packField = caught instanceof ApiClientError ? PACK_ERROR_FIELDS[caught.code ?? ""] : undefined;
          if (packField) {
            // The field shows the reason too, so it is still there after Cancel.
            setPackError({ field: packField, message });
          }
          throw new Error(message);
        } finally {
          setIsSavingSettings(false);
        }
      },
      success: "Season settings saved.",
      title: "Save settings"
    });
  }

  function handleArchiveSeason() {
    if (!season) {
      return;
    }

    setError(null);
    confirmAction({
      confirmLabel: "Archive season",
      danger: true,
      message: `Archive ${season.name}? ${CANNOT_UNDO}`,
      run: async () => {
        setIsArchiving(true);
        try {
          const updatedSeason = await archiveSeason(seasonId);
          setSeason(updatedSeason);
          onSeasonsChange();
          setSettingsForm(settingsFormFromSeason(updatedSeason));
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "We could not archive this season."));
        } finally {
          setIsArchiving(false);
        }
      },
      success: "Season archived.",
      title: "Archive season"
    });
  }

  async function handleSelectedSetSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await loadSelectedSetCards(selectedSetQuery);
  }

  async function loadSelectedSetCards(query: string) {
    setError(null);
    setIsSearchingSelectedSet(true);
    const mode = correctionMode;
    // A Weekly Add takes the primary set and every additional set, so Adjust searches them all, as the Weekly Add does.
    const seasonSetCodes = [season?.selectedSet, ...(season?.additionalSelectedSets ?? [])].flatMap((set) =>
      set ? [set.code] : []
    );
    try {
      const response =
        mode === "adjust"
          ? await searchCards({ query, setCodes: seasonSetCodes })
          : await searchSelectedSetCards({ query, seasonId });
      setSelectedSetResults({ mode, response });
    } catch (caught) {
      setError(safeSeasonError(caught, "The cards couldn't be loaded."));
    } finally {
      setIsSearchingSelectedSet(false);
    }
  }

  function handlePoolChanged(message: string) {
    setError(null);
    showSuccess(message);
    setPoolReloads((count) => count + 1);
  }

  // The server's new row shows at once, so a slow or failed reload never leaves the old count for Save to write back,
  // nor a finish the save emptied to pick again (#920).
  function showPoolEntry(entry: CardPoolEntry) {
    setOwnerPool((current) =>
      current?.ownerUserId === entry.ownerUserId
        ? { ...current, entries: withPoolEntry(current.entries, entry) }
        : current
    );
  }

  function handlePoolQuantitySaved(entry: CardPoolEntry) {
    showPoolEntry(entry);
    handlePoolChanged("Quantity saved.");
  }

  function handleWeeklyAddAdjusted(entry: CardPoolEntry) {
    showPoolEntry(entry);
    // An adjusted Weekly Add is play, so the server refuses Cancel season from now on (#910).
    setSeason((current) => (current ? { ...current, canCancel: false } : current));
    handlePoolChanged("Weekly Add adjusted.");
  }

  function handleRemoveParticipant(participant: SeasonParticipant) {
    if (!season) {
      return;
    }
    setError(null);
    confirmAction({
      confirmLabel: "Remove player",
      danger: true,
      message: `Remove ${playerName(participant.user)} from ${season.name}? ${CANNOT_UNDO}`,
      run: () => removeParticipant(participant),
      success: "Participant removed.",
      title: "Remove player"
    });
  }

  async function removeParticipant(participant: SeasonParticipant) {
    setRemovingParticipantId(participant.id);
    try {
      await removeSeasonParticipant(seasonId, participant.user.id);
      setParticipants((current) => current.filter((item) => item.id !== participant.id));
      setSeason((current) =>
        current ? { ...current, activeParticipantCount: Math.max(0, current.activeParticipantCount - 1) } : current
      );
      // Removing yourself leaves the season.
      if (participant.user.id === currentUserId) {
        refreshMenuProfile();
      }
    } catch (caught) {
      throw new Error(safeSeasonError(caught, "We could not remove this participant."));
    } finally {
      setRemovingParticipantId(null);
    }
  }

  const isArchived = season?.status === "archived";
  const settingsFields =
    season && shownForm
      ? {
          form: shownForm,
          locks: settingsLock,
          onChange: (patch: Partial<SeasonSettingsForm>) =>
            setSettingsForm((current) => (current ? { ...current, ...patch } : current))
        }
      : null;

  return (
    <div className="psl-commissioner-column">
      <section aria-labelledby="manage-season-heading" className="box psl-season-panel">
        <div className="psl-season-band psl-commissioner-band is-page">
          <div className="psl-season-band-title">
            {season ? <p className="psl-season-kicker">Manage season</p> : null}
            <h2 className="psl-season-band-name" id="manage-season-heading">
              {season?.name ?? "Manage season"}
            </h2>
          </div>
          {season ? (
            <>
              <SeasonStageChip season={season} />
              <div className="psl-season-band-actions">
                <button
                  className="button"
                  onClick={() => navigate(`/seasons/${encodeURIComponent(season.id)}`)}
                  type="button"
                >
                  Open season
                </button>
              </div>
            </>
          ) : null}
        </div>
      </section>
      {error ? (
        <p className="psl-match-inline is-error" role="alert">
          {error}
        </p>
      ) : null}
      {season === null || settingsFields === null ? (
        error ? null : <p role="status">Loading season…</p>
      ) : !canManage ? (
        <p className="psl-match-inline is-info" role="status">
          You do not have permission to manage this season.
        </p>
      ) : (
        <div className="psl-commissioner-manage">
          <section aria-labelledby="season-settings-heading" className="box psl-season-panel">
            <form onSubmit={handleSaveSettings}>
              <div className="psl-season-panel-head">
                <h3 className="psl-season-panel-title" id="season-settings-heading">
                  Settings
                </h3>
                <button
                  className={`button${isPhone ? " is-small" : ""} is-primary psl-season-panel-action`}
                  aria-describedby={isArchived ? "season-settings-reason" : undefined}
                  disabled={isSavingSettings || isArchived || isWaitingForCheck}
                  type="submit"
                >
                  {isSavingSettings ? "Saving settings" : <ShortOnPhones short="Save">Save settings</ShortOnPhones>}
                </button>
              </div>
              {isArchived ? (
                <DisabledReason id="season-settings-reason" reason="Archived season settings can't be changed." />
              ) : null}
              <fieldset className="psl-commissioner-settings" disabled={isArchived}>
                <SettingsSection label="Sets">
                  <SetFields {...settingsFields} />
                </SettingsSection>
                <SettingsSection label="Calendar">
                  <CalendarFields {...settingsFields} season={season} />
                </SettingsSection>
                <SettingsSection isFour label="Members, decks and packs">
                  <ParticipantLimitField {...settingsFields} />
                  <CommissionerMemberField {...settingsFields} />
                  <DeckAndPackFields
                    {...settingsFields}
                    errors={packError ? { [packError.field]: packError.message } : undefined}
                    season={season}
                  />
                </SettingsSection>
                <SettingsSection label="Playoffs">
                  <PlayoffFields {...settingsFields} season={season} />
                </SettingsSection>
              </fieldset>
            </form>
          </section>

          <div className="psl-commissioner-column">
            <SeasonParticipants
              isPhone={isPhone}
              onRemove={handleRemoveParticipant}
              participants={participants}
              removingParticipantId={removingParticipantId}
            />

            {season.selectedSet ? (
              <SelectedSetBrowser
                canEditPool={canEditSeasonVault}
                isAdmin={isAdmin}
                isSearching={isSearchingSelectedSet}
                lastWeeklyAddWeek={lastRegularSeasonWeeklyAddWeek(season)}
                mode={correctionMode}
                onBrowse={() => void loadSelectedSetCards("")}
                onInspect={setInspectedCard}
                onModeChange={setCorrectionMode}
                onPoolQuantitySaved={handlePoolQuantitySaved}
                onPoolQuantityStale={() => setPoolReloads((count) => count + 1)}
                onQueryChange={setSelectedSetQuery}
                onSeasonVaultOwnerChange={setChosenVaultOwnerId}
                onSearch={handleSelectedSetSearch}
                onWeeklyAddAdjusted={handleWeeklyAddAdjusted}
                query={selectedSetQuery}
                // Never the other mode's results: they come from other sets.
                results={selectedSetResults?.mode === correctionMode ? selectedSetResults.response : null}
                seasonId={season.id}
                seasonStatus={season.status}
                seasonVaultOwnerId={seasonVaultOwnerId}
                seasonVaultOwnerPool={seasonVaultOwnerPool}
                seasonVaultOwners={participants}
                selectedSet={season.selectedSet}
                weeklyAddCurrentWeek={season.weeklyAddCurrentWeek}
              />
            ) : null}

            <SeasonLifecycleActions
              isArchiving={isArchiving}
              onArchive={handleArchiveSeason}
              onCanceled={(notice) => {
                onSeasonCanceled(seasonId);
                setCanceledNotice(notice);
              }}
              season={season}
            />
          </div>
        </div>
      )}
      {confirmElements}
      {inspectedCard ? (
        <VaultCardInspector card={vaultCardFromSearchItem(inspectedCard)} onClose={() => setInspectedCard(null)} />
      ) : null}
      {/* Last, so Back or a link opens it over a card pool quantity step (#361). */}
      {leaveWarning}
    </div>
  );
}

// "Active · Regular season"; one word when the two say the same.
function SeasonStageChip({ season }: { season: SeasonDetail }) {
  const status = formatLifecyclePhase(season.status);
  const phase = formatPhase(season.lifecyclePhase);
  const tone =
    season.status === "scheduled"
      ? " is-upcoming"
      : season.status === "archived" || season.status === "completed"
        ? " is-finished"
        : "";
  return <span className={`psl-season-stage${tone}`}>{phase === status ? status : `${status} · ${phase}`}</span>;
}

function SeasonLifecycleActions({
  isArchiving,
  onArchive,
  onCanceled,
  season
}: {
  isArchiving: boolean;
  onArchive: () => void;
  onCanceled: (notice: string) => void;
  season: SeasonDetail;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const session = useAuthSession();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const archiveRef = useRef<HTMLButtonElement>(null);
  const isArchiveAsked = (location.state as { focusArchive?: boolean } | null)?.focusArchive === true;

  // The dashboard's Archive opens this page at its Archive button (#724), or at the heading when that is off or gone.
  // The request is dropped from the history entry, so a reload or Back doesn't move the focus again.
  useEffect(() => {
    if (isArchiveAsked) {
      const archive = archiveRef.current;
      (archive && !archive.disabled ? archive : headingRef.current)?.focus();
      void navigate(location.pathname, { replace: true, state: null });
    }
  }, [isArchiveAsked, location.pathname, navigate]);

  // The server's rule (_lifecycle_state): never a draft; then after the playoff end date, whatever is finalized, and
  // never in catch-up.
  let offReason: string | null = null;
  if (season.status !== "archived" && !season.canArchive) {
    if (season.status === "draft") {
      offReason = "Draft seasons can't be archived.";
    } else if (season.inCatchUp) {
      offReason = "Finish catch-up first.";
    } else if (season.playoffEndDate) {
      offReason = `Opens after the playoffs end on ${formatDate(season.playoffEndDate)}.`;
    } else {
      offReason = "Opens after the season's last day.";
    }
  }

  return (
    <section aria-labelledby="season-lifecycle-heading" className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <h3 className="psl-season-panel-title" id="season-lifecycle-heading" ref={headingRef} tabIndex={-1}>
          Lifecycle
        </h3>
        <p className="psl-season-panel-note">{formatPhase(season.lifecyclePhase)}</p>
      </div>
      {season.status !== "archived" ? (
        <div className="psl-commissioner-state">
          <p>
            Archive
            <small>
              {offReason ? <span id="season-archive-reason">{offReason}</span> : null}{" "}
              {season.autoArchiveDueAt ? <span>{`Archive due ${formatDate(season.autoArchiveDueAt)}.`}</span> : null}
            </small>
          </p>
          <button
            aria-describedby={offReason ? "season-archive-reason" : undefined}
            className="button"
            disabled={isArchiving || !season.canArchive}
            onClick={onArchive}
            ref={archiveRef}
            type="button"
          >
            {isArchiving ? "Archiving" : "Archive"}
          </button>
        </div>
      ) : null}
      {(season.status === "scheduled" || season.status === "active" || season.inCatchUp) &&
      canCancelSeason(season, session) ? (
        <CancelSeasonZone onCanceled={onCanceled} season={season} />
      ) : null}
    </section>
  );
}

function SelectedSetBrowser({
  canEditPool,
  isAdmin,
  isSearching,
  lastWeeklyAddWeek,
  mode,
  onBrowse,
  onInspect,
  onModeChange,
  onPoolQuantitySaved,
  onPoolQuantityStale,
  onQueryChange,
  onSeasonVaultOwnerChange,
  onSearch,
  onWeeklyAddAdjusted,
  query,
  results,
  seasonId,
  seasonStatus,
  seasonVaultOwnerId,
  seasonVaultOwnerPool,
  seasonVaultOwners,
  selectedSet,
  weeklyAddCurrentWeek
}: {
  canEditPool: boolean;
  isAdmin: boolean;
  isSearching: boolean;
  lastWeeklyAddWeek: number;
  mode: CorrectionMode;
  onBrowse: () => void;
  onInspect: (card: CardSearchItem) => void;
  onModeChange: (mode: CorrectionMode) => void;
  onPoolQuantitySaved: (entry: CardPoolEntry) => void;
  onPoolQuantityStale: () => void;
  onQueryChange: (query: string) => void;
  onSeasonVaultOwnerChange: (ownerUserId: string) => void;
  onSearch: (event: FormEvent<HTMLFormElement>) => void;
  onWeeklyAddAdjusted: (entry: CardPoolEntry) => void;
  query: string;
  results: CardSearchResponse | null;
  seasonId: string;
  seasonStatus: SeasonDetail["status"];
  seasonVaultOwnerId: string;
  seasonVaultOwnerPool: CardPoolEntry[] | null;
  seasonVaultOwners: SeasonParticipant[];
  selectedSet: NonNullable<SeasonDetail["selectedSet"]>;
  weeklyAddCurrentWeek: number;
}) {
  // The calendar's week is only the default: a bye or an early result opens a later Weekly Add first.
  const [chosenWeek, setWeekNumber] = useState(weeklyAddCurrentWeek);
  // A settings save can shorten the season under the picked week.
  const weekNumber = Math.min(chosenWeek, lastWeeklyAddWeek);
  const owner = seasonVaultOwners.find((participant) => participant.user.id === seasonVaultOwnerId);
  // The server refuses every correction once a season is archived, and may for a completed one, so neither suggests
  // another player. Reopening a week is refused in both.
  const isReopening = mode === "reopen";
  const hasNothingToReopen = seasonStatus === "archived" || seasonStatus === "completed";
  let ownerHelp: string | null = null;
  if (seasonStatus === "archived" || (isReopening && hasNothingToReopen)) {
    ownerHelp = "This season has ended; its pools can't change.";
  } else if (owner && !canEditPool && !isReopening) {
    ownerHelp = "Your own pool changes only through your Weekly Add.";
    if (seasonStatus !== "completed") {
      ownerHelp += " Pick another player to correct theirs.";
    }
  }
  // The server lets only an admin adjust a commissioner's Weekly Add; Correct the pool keeps its own rules.
  const isAdjustingWeeklyAdd = mode === "adjust";
  const needsAdmin = isAdjustingWeeklyAdd && canEditPool && !isAdmin && owner?.role === "commissioner";
  const scope = isAdjustingWeeklyAdd ? SEARCH_SCOPES.adjust : SEARCH_SCOPES.correct;
  return (
    <section aria-labelledby="selected-set-browser-heading" className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <h3 className="psl-season-panel-title" id="selected-set-browser-heading">
          Card pool corrections
        </h3>
        <p className="psl-season-panel-note">{setChoice(selectedSet).label}</p>
        {isReopening ? null : (
          <button
            className="button is-small psl-season-panel-action"
            disabled={isSearching}
            onClick={onBrowse}
            type="button"
          >
            {isSearching ? scope.loading : scope.browse}
          </button>
        )}
      </div>

      <div className="psl-commissioner-form">
        <SelectField
          help={ownerHelp}
          label="Season vault owner"
          onChange={onSeasonVaultOwnerChange}
          options={seasonVaultOwners.map(({ user }) => ({ label: playerName(user), value: user.id }))}
          value={seasonVaultOwnerId}
        />
        {/* Frame 5 of #721: correct the pool's counts, or change what a player's Weekly Add added for a week (#731).
            Reopening a closed week came later (#871). */}
        <div aria-label="Card pool corrections view" className="psl-season-toggle" role="group">
          {CORRECTION_MODES.map(([value, label]) => (
            <button
              aria-pressed={mode === value}
              className="psl-season-toggle-button"
              key={value}
              onClick={() => onModeChange(value)}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
        {isAdjustingWeeklyAdd ? (
          <SelectField
            help={needsAdmin ? "Only an admin can adjust another commissioner's Weekly Add." : null}
            label="Week"
            onChange={(week) => setWeekNumber(Number(week))}
            // Every regular-season week, Pre-Week 1 (stored week 1) through the last; the server decides.
            options={Array.from({ length: lastWeeklyAddWeek }, (_, index) => ({
              label: weeklyAddWeekLabel(index + 1),
              value: String(index + 1)
            }))}
            value={String(weekNumber)}
          />
        ) : null}
        {isReopening ? null : (
          <form className="psl-commissioner-search" onSubmit={onSearch}>
            <input
              aria-label={`Search ${scope.name}`}
              className="input"
              maxLength={120}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder={scope.hint}
              type="search"
              value={query}
            />
            <button className="button is-small is-primary" disabled={isSearching} type="submit">
              {isSearching ? "Searching" : `Search ${scope.name}`}
            </button>
          </form>
        )}
      </div>

      {!isReopening ? (
        <SelectedSetResults
          canEditPool={canEditPool && !needsAdmin}
          onInspect={onInspect}
          onPoolQuantitySaved={onPoolQuantitySaved}
          onPoolQuantityStale={onPoolQuantityStale}
          onWeeklyAddAdjusted={onWeeklyAddAdjusted}
          ownerUserId={seasonVaultOwnerId}
          pool={seasonVaultOwnerPool}
          results={results}
          scope={scope}
          seasonId={seasonId}
          weeklyAdd={isAdjustingWeeklyAdd && owner ? { ownerName: playerName(owner.user), weekNumber } : null}
        />
      ) : hasNothingToReopen ? null : (
        <WeeklyAddReopeningControls
          isAdmin={isAdmin}
          key={seasonId}
          owner={owner}
          participants={seasonVaultOwners}
          seasonId={seasonId}
        />
      )}
    </section>
  );
}

function SelectedSetResults({
  canEditPool,
  onInspect,
  onPoolQuantitySaved,
  onPoolQuantityStale,
  onWeeklyAddAdjusted,
  ownerUserId,
  pool,
  results,
  scope,
  seasonId,
  weeklyAdd
}: {
  canEditPool: boolean;
  // Opens the card's details, with what the row leaves out: its picture, rules text and finishes.
  onInspect: (card: CardSearchItem) => void;
  onPoolQuantitySaved: (entry: CardPoolEntry) => void;
  onPoolQuantityStale: () => void;
  onWeeklyAddAdjusted: (entry: CardPoolEntry) => void;
  ownerUserId: string;
  pool: CardPoolEntry[] | null;
  results: CardSearchResponse | null;
  scope: (typeof SEARCH_SCOPES)["correct"];
  seasonId: string;
  // Set in Adjust a Weekly Add: each row changes that week's Weekly Add instead of the pool's count.
  weeklyAdd: { ownerName: string; weekNumber: number } | null;
}) {
  if (results === null) {
    return <p className="psl-season-empty">Browse or search the {scope.name}.</p>;
  }

  if (results.items.length === 0) {
    return <p className="psl-season-empty">{scope.empty}</p>;
  }

  return results.items.map((card) => (
    <article className="psl-commissioner-pool-row" key={`${ownerUserId}-${card.id}`}>
      <div>
        <h4>
          <button className="psl-commissioner-pool-card" onClick={() => onInspect(card)} type="button">
            {card.name}
          </button>
        </h4>
        <small>{selectedSetCardLine(card)}</small>
      </div>
      {!canEditPool ? null : weeklyAdd ? (
        <WeeklyAddAdjustmentControls
          card={card}
          onAdjusted={onWeeklyAddAdjusted}
          ownerName={weeklyAdd.ownerName}
          ownerUserId={ownerUserId}
          pool={pool}
          seasonId={seasonId}
          weekNumber={weeklyAdd.weekNumber}
        />
      ) : (
        <SelectedSetQuantityControls
          card={card}
          onSaved={onPoolQuantitySaved}
          onStale={onPoolQuantityStale}
          ownerUserId={ownerUserId}
          pool={pool}
          seasonId={seasonId}
        />
      )}
    </article>
  ));
}

// "Star Trek (TRK) #014 · Creature · Common".
function selectedSetCardLine(card: CardSearchItem): string {
  return [
    `${setChoice(card.set).label} #${card.collectorNumber}`,
    card.typeLine,
    card.rarity ? formatPhase(card.rarity) : null
  ]
    .filter(Boolean)
    .join(" · ");
}

// On phones each player is a row, so nothing scrolls sideways (#730).
function SeasonParticipants({
  isPhone,
  onRemove,
  participants,
  removingParticipantId
}: {
  isPhone: boolean;
  onRemove: (participant: SeasonParticipant) => void;
  participants: SeasonParticipant[];
  removingParticipantId: string | null;
}) {
  const canRemove = (participant: SeasonParticipant) => participant.availableActions.includes("remove");
  const hasActions = participants.some(canRemove);
  const status = (participant: SeasonParticipant) => (
    <span className={`psl-season-status is-row is-flat${participant.status === "active" ? " is-done" : ""}`}>
      {formatPhase(participant.status)}
    </span>
  );
  const removeButton = (participant: SeasonParticipant) =>
    canRemove(participant) ? (
      <button
        aria-label={`Remove ${playerName(participant.user)}`}
        className="button is-small is-danger is-outlined"
        disabled={removingParticipantId === participant.id}
        onClick={() => onRemove(participant)}
        type="button"
      >
        Remove
      </button>
    ) : null;

  return (
    <section aria-labelledby="season-participants-heading" className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <h3 className="psl-season-panel-title" id="season-participants-heading">
          Participants
        </h3>
        <p className="psl-season-panel-note">{isPhone ? participants.length : `${participants.length} active`}</p>
      </div>
      {participants.length === 0 ? (
        <p className="psl-season-empty">No active season participants found.</p>
      ) : isPhone ? (
        <ul className="psl-commissioner-rows">
          {participants.map((participant) => (
            <li className="psl-commissioner-row" key={participant.id}>
              <PlayerPicture player={participant.user} />
              <div>
                {playerName(participant.user)}
                <small>{formatPhase(participant.role)}</small>
              </div>
              {status(participant)}
              {removeButton(participant)}
            </li>
          ))}
        </ul>
      ) : (
        <div className="psl-season-table-wrap">
          <div className="table-container">
            <table className="table is-fullwidth psl-season-table is-tight">
              <thead>
                <tr>
                  <th className="psl-season-player-cell" scope="col">
                    Player
                  </th>
                  <th scope="col">Role</th>
                  <th scope="col">Status</th>
                  {hasActions ? <th scope="col">Actions</th> : null}
                </tr>
              </thead>
              <tbody>
                {participants.map((participant) => (
                  <tr key={participant.id}>
                    <th className="psl-season-player-cell" scope="row">
                      <div className="psl-season-player">
                        <PlayerPicture player={participant.user} />
                        <span className="psl-season-player-name">{playerName(participant.user)}</span>
                      </div>
                    </th>
                    <td>{formatPhase(participant.role)}</td>
                    <td>{status(participant)}</td>
                    {hasActions ? <td>{removeButton(participant)}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
