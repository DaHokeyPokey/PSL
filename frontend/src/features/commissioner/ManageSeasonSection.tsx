import { Archive, Search, UserMinus } from "lucide-react";
import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import {
  CardSearchItem,
  CardSearchResponse,
  SetSearchItem,
  SetSearchResponse,
  searchCards,
  searchSelectedSetCards,
  searchSets
} from "../../api/cards";
import { ApiClientError } from "../../api/client";
import {
  SeasonDetail,
  SeasonParticipant,
  SeasonSettingsPayload,
  WeekDay,
  archiveSeason,
  loadSeason,
  loadSeasonParticipants,
  removeSeasonParticipant,
  updateSeasonSettings
} from "../../api/seasons";
import { CardPoolEntry, loadCompleteCardPool } from "../../api/vault";
import { useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";
import { formatDate } from "../../app/formatTime";
import { playerName } from "../../app/playerName";
import { DisabledReason } from "../../components/DisabledReason";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { playoffFormatSummary, playoffPlayerCount } from "../playoffs/playoffFormat";
import { safeSeasonError } from "../seasons/seasonErrors";
import {
  formatLifecyclePhase,
  numberField,
  SEASON_SETTING_DEFAULTS,
  seasonDateErrors
} from "../seasons/seasonSettings";
import { weeklyAddWeekLabel } from "../seasons/weeklyAddWeeks";
import { SelectedSetQuantityControls, WeeklyAddAdjustmentControls } from "../vault/CardPoolPanel";
import { CardImage, cardPartDetails } from "../vault/VaultCardPresentation";
import { canManageSeason, isAdminSession } from "./seasonPermissions";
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

interface SeasonSettingsForm {
  selectedSetId: string;
  // Shown in place of the set's ID (#686); never sent.
  selectedSetLabel: string;
  seasonStartDate: string;
  weekStartDay: WeekDay;
  businessTimezone: string;
  seasonEndDate: string;
  playoffStartDate: string;
  playoffEndDate: string;
  playoffSlots: string;
  participantLimit: string;
  deckMinimumSize: string;
  initialPackCount: string;
  seasonPackCount: string;
  maxCopiesPerCard: string;
}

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
  onSeasonLoaded,
  onSeasonsChange,
  seasonId
}: {
  // Told once this viewer's tools load, so the sidebar links only to a season they manage (#724).
  onSeasonLoaded: (season: SeasonDetail) => void;
  // Told after a change that can move the dashboard's focus to another season.
  onSeasonsChange: () => void;
  seasonId: string;
}) {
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
  const [chosenVaultOwnerId, setChosenVaultOwnerId] = useState("");
  const [ownerPool, setOwnerPool] = useState<{ ownerUserId: string; entries: CardPoolEntry[] } | null>(null);
  const [poolReloads, setPoolReloads] = useState(0);
  const [setSearchQuery, setSetSearchQuery] = useState("");
  const [setSearchResults, setSetSearchResults] = useState<SetSearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [packError, setPackError] = useState<PackError | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isSearchingSelectedSet, setIsSearchingSelectedSet] = useState(false);
  const [isSearchingSets, setIsSearchingSets] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [removingParticipantId, setRemovingParticipantId] = useState<string | null>(null);
  const { confirmAction, confirmElements, showSuccess } = useConfirmAction();
  // Edited but unsaved season settings warn before leaving (#361).
  const leaveWarning = useUnsavedChangesWarning(
    season !== null && settingsForm !== null && JSON.stringify(settingsForm) !== JSON.stringify(formFromSeason(season)),
    "this form"
  );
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
          setError(safeSeasonError(caught, "We could not load this player's card pool."));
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
          setSettingsForm(formFromSeason(loadedSeason));
          setSetSearchQuery(setSearchLabel(loadedSeason));
          setParticipants(loadedParticipants?.items ?? []);
          if (loadedParticipants) {
            onSeasonLoaded(loadedSeason);
          }
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load this season."));
        }
      });

    return () => {
      isMounted = false;
    };
  }, [isAdmin, onSeasonLoaded, seasonId]);

  function handleSaveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!season || !settingsForm) {
      return;
    }

    setError(null);
    setPackError(null);
    // A wrong date says why next to its field, so a refused save only moves there (#727).
    const wrongDate = event.currentTarget.querySelector<HTMLElement>('[type="date"][aria-invalid="true"]');
    if (wrongDate) {
      wrongDate.focus();
      return;
    }
    const currentSeason = season;
    const currentForm = settingsForm;
    confirmAction({
      confirmLabel: "Save settings",
      message: `Save settings for ${currentSeason.name}?`,
      run: async () => {
        setPackError(null);
        setIsSavingSettings(true);
        try {
          const updatedSeason = await updateSeasonSettings(seasonId, {
            ...toSettingsPayload(currentForm),
            // The form has no fields for these, so they keep the season's values.
            additionalSelectedSetIds: currentSeason.additionalSelectedSetIds,
            includeCommissionerAsMember: currentSeason.includeCommissionerAsMember,
            secondarySeasonPackCount: currentSeason.secondarySeasonPackCount
          });
          setSeason(updatedSeason);
          onSeasonsChange();
          setSettingsForm(formFromSeason(updatedSeason));
          setSelectedSetResults(null);
          setSetSearchQuery(setSearchLabel(updatedSeason));
          setSetSearchResults(null);
        } catch (caught) {
          const message = safeSeasonError(caught, "We could not save season settings.");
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
          setSettingsForm(formFromSeason(updatedSeason));
          setSetSearchQuery(setSearchLabel(updatedSeason));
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

  async function handleSetSearch() {
    setError(null);
    setIsSearchingSets(true);
    try {
      setSetSearchResults(await searchSets({ query: setSearchQuery }));
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not search Magic sets."));
    } finally {
      setIsSearchingSets(false);
    }
  }

  function handleSelectSet(set: SetSearchItem) {
    const label = `${set.name} (${set.code.toUpperCase()})`;
    setSettingsForm((current) => (current ? { ...current, selectedSetId: set.id, selectedSetLabel: label } : current));
    setSetSearchQuery(label);
    setSetSearchResults(null);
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
      setError(safeSeasonError(caught, "We could not load selected-set cards."));
    } finally {
      setIsSearchingSelectedSet(false);
    }
  }

  function handlePoolChanged(message: string) {
    setError(null);
    showSuccess(message);
    setPoolReloads((count) => count + 1);
  }

  // The server's new row shows at once, so a slow or failed reload never leaves the old count for Save to write back.
  function handleWeeklyAddAdjusted(entry: CardPoolEntry) {
    setOwnerPool((current) =>
      current?.ownerUserId === entry.ownerUserId
        ? { ...current, entries: withPoolEntry(current.entries, entry) }
        : current
    );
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

  return (
    <div className="psl-commissioner-section-stack">
      <div>
        <p className="heading">Manage season</p>
        <h2 className="title is-4">{season?.name ?? "Manage season"}</h2>
      </div>
      {error ? (
        <div className="notification is-danger is-light" role="alert">
          {error}
        </div>
      ) : null}
      {season === null || settingsForm === null ? (
        error ? null : <p role="status">Loading season…</p>
      ) : !canManage ? (
        <div className="notification is-warning is-light" role="status">
          You do not have permission to manage this season.
        </div>
      ) : (
        <>
          <form className="psl-commissioner-panel" onSubmit={handleSaveSettings}>
            <h3 className="title is-5">Settings</h3>
            <SeasonSettingsFields
              form={settingsForm}
              isSearchingSets={isSearchingSets}
              onChange={setSettingsForm}
              onSearchSets={handleSetSearch}
              onSelectSet={handleSelectSet}
              onSetSearchQueryChange={setSetSearchQuery}
              packError={packError}
              playoffFormat={playoffFormatSummary(
                playoffPlayerCount(season, numberField(settingsForm.participantLimit, 8))
              )}
              season={season}
              setSearchQuery={setSearchQuery}
              setSearchResults={setSearchResults}
            />
            <button className="button is-primary" disabled={isSavingSettings} type="submit">
              {isSavingSettings ? "Saving settings" : "Save settings"}
            </button>
          </form>

          <SeasonParticipants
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
              onModeChange={setCorrectionMode}
              onPoolQuantitySaved={() => handlePoolChanged("Quantity saved.")}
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

          <SeasonLifecycleActions isArchiving={isArchiving} onArchive={handleArchiveSeason} season={season} />
        </>
      )}
      {confirmElements}
      {/* Last, so Back or a link opens it over a card pool quantity step (#361). */}
      {leaveWarning}
    </div>
  );
}

function SeasonLifecycleActions({
  isArchiving,
  onArchive,
  season
}: {
  isArchiving: boolean;
  onArchive: () => void;
  season: SeasonDetail;
}) {
  const location = useLocation();
  const navigate = useNavigate();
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
    <section className="psl-commissioner-panel" aria-labelledby="season-lifecycle-heading">
      <div className="psl-section-header">
        <div>
          <h3 className="title is-5" id="season-lifecycle-heading" ref={headingRef} tabIndex={-1}>
            Lifecycle
          </h3>
          <p className="subtitle is-6">{formatLifecyclePhase(season.lifecyclePhase)}</p>
        </div>
        {season.status !== "archived" ? (
          <div className="buttons">
            <button
              aria-describedby={offReason ? "season-archive-reason" : undefined}
              className="button is-light"
              disabled={isArchiving || !season.canArchive}
              onClick={onArchive}
              ref={archiveRef}
              type="button"
            >
              <Archive aria-hidden="true" size={18} />
              <span>{isArchiving ? "Archiving" : "Archive"}</span>
            </button>
          </div>
        ) : null}
      </div>

      {offReason ? <DisabledReason id="season-archive-reason" reason={offReason} /> : null}
      {season.autoArchiveDueAt ? (
        <p className="is-size-7">Archive due {formatDate(season.autoArchiveDueAt)}</p>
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
  onModeChange,
  onPoolQuantitySaved,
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
  onModeChange: (mode: CorrectionMode) => void;
  onPoolQuantitySaved: () => void;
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
    <section className="psl-commissioner-panel" aria-labelledby="selected-set-browser-heading">
      <div className="psl-section-header">
        <div>
          <h3 className="title is-5" id="selected-set-browser-heading">
            Card pool corrections
          </h3>
          <p className="subtitle is-6">
            {selectedSet.name} ({selectedSet.code.toUpperCase()})
          </p>
        </div>
        {isReopening ? null : (
          <button className="button is-light" disabled={isSearching} onClick={onBrowse} type="button">
            <Search aria-hidden="true" size={18} />
            <span>{isSearching ? scope.loading : scope.browse}</span>
          </button>
        )}
      </div>

      <div className="field">
        <label className="label" htmlFor="season-vault-owner">
          Season vault owner
        </label>
        <div className="control">
          <div className="select is-fullwidth">
            <select
              aria-describedby={ownerHelp ? "season-vault-owner-help" : undefined}
              id="season-vault-owner"
              onChange={(event) => onSeasonVaultOwnerChange(event.target.value)}
              value={seasonVaultOwnerId}
            >
              {seasonVaultOwners.map((participant) => (
                <option key={participant.user.id} value={participant.user.id}>
                  {playerName(participant.user)}
                </option>
              ))}
            </select>
          </div>
        </div>
        {ownerHelp ? (
          <p className="help" id="season-vault-owner-help">
            {ownerHelp}
          </p>
        ) : null}
      </div>

      {/* Frame 5 of #721: correct the pool's counts, or change what a player's Weekly Add added for a week (#731).
          Reopening a closed week came later (#871). */}
      <div className="field">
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
      </div>

      {isReopening && !hasNothingToReopen ? (
        <WeeklyAddReopeningControls
          isAdmin={isAdmin}
          key={seasonId}
          owner={owner}
          participants={seasonVaultOwners}
          seasonId={seasonId}
        />
      ) : null}

      {isAdjustingWeeklyAdd ? (
        <div className="field">
          <label className="label" htmlFor="weekly-add-adjustment-week">
            Week
          </label>
          <div className="control">
            <div className="select is-fullwidth">
              <select
                id="weekly-add-adjustment-week"
                onChange={(event) => setWeekNumber(Number(event.target.value))}
                value={weekNumber}
              >
                {/* Every regular-season week, Pre-Week 1 (stored week 1) through the last; the server decides. */}
                {Array.from({ length: lastWeeklyAddWeek }, (_, index) => index + 1).map((week) => (
                  <option key={week} value={week}>
                    {weeklyAddWeekLabel(week)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {needsAdmin ? <p className="help">Only an admin can adjust another commissioner&apos;s Weekly Add.</p> : null}
        </div>
      ) : null}

      {isReopening ? null : (
        <>
          <form className="psl-inline-search" onSubmit={onSearch}>
            <div className="field is-flex-grow-1">
              <label className="label" htmlFor="selected-set-card-search">
                Search {scope.name}
              </label>
              <div className="control has-icons-left">
                <input
                  className="input"
                  id="selected-set-card-search"
                  maxLength={120}
                  onChange={(event) => onQueryChange(event.target.value)}
                  placeholder={scope.hint}
                  type="search"
                  value={query}
                />
                <span className="icon is-left">
                  <Search aria-hidden="true" size={18} />
                </span>
              </div>
            </div>
            <div className="field psl-inline-search-action">
              <button className="button is-primary" disabled={isSearching} type="submit">
                <Search aria-hidden="true" size={18} />
                <span>{isSearching ? "Searching" : `Search ${scope.name}`}</span>
              </button>
            </div>
          </form>

          <SelectedSetResults
            canEditPool={canEditPool && !needsAdmin}
            onPoolQuantitySaved={onPoolQuantitySaved}
            onWeeklyAddAdjusted={onWeeklyAddAdjusted}
            ownerUserId={seasonVaultOwnerId}
            pool={seasonVaultOwnerPool}
            results={results}
            scope={scope}
            seasonId={seasonId}
            weeklyAdd={isAdjustingWeeklyAdd && owner ? { ownerName: playerName(owner.user), weekNumber } : null}
          />
        </>
      )}
    </section>
  );
}

function SelectedSetResults({
  canEditPool,
  onPoolQuantitySaved,
  onWeeklyAddAdjusted,
  ownerUserId,
  pool,
  results,
  scope,
  seasonId,
  weeklyAdd
}: {
  canEditPool: boolean;
  onPoolQuantitySaved: () => void;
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
    return <p className="has-text-grey">Browse or search the {scope.name}.</p>;
  }

  if (results.items.length === 0) {
    return <div className="notification is-light">{scope.empty}</div>;
  }

  return (
    <div className="psl-card-grid">
      {results.items.map((card) => (
        <SelectedSetCard
          card={card}
          key={`${ownerUserId}-${card.id}`}
          tags={card.finishes.map((finish) => (
            <span className="tag is-success is-light" key={finish}>
              {finish}
            </span>
          ))}
        >
          {!canEditPool ? null : weeklyAdd ? (
            <WeeklyAddAdjustmentControls
              card={card}
              onAdjusted={onWeeklyAddAdjusted}
              ownerName={weeklyAdd.ownerName}
              ownerUserId={ownerUserId}
              seasonId={seasonId}
              weekNumber={weeklyAdd.weekNumber}
            />
          ) : (
            <SelectedSetQuantityControls
              card={card}
              onSaved={onPoolQuantitySaved}
              ownerUserId={ownerUserId}
              pool={pool}
              seasonId={seasonId}
            />
          )}
        </SelectedSetCard>
      ))}
    </div>
  );
}

function SelectedSetCard({
  card,
  children,
  tags
}: {
  card: CardSearchItem;
  children?: ReactNode;
  tags: ReactNode;
}) {
  const imageUrl = imageUri(card.imageUris, "small") ?? imageUri(card.imageUris, "normal");
  const parts = cardPartDetails(card.imageUris);
  // Every half's text for a split, adventure, flip or prepare card; the card's own is its first half's (#838).
  const oracleTexts = parts.length > 0 ? parts.map((part) => part.oracleText) : [card.oracleText];
  return (
    <article className="psl-card-result">
      {imageUrl ? (
        <CardImage
          alt=""
          className="psl-card-thumb"
          loading="lazy"
          manaCost={card.manaCost}
          name={card.name}
          src={imageUrl}
        />
      ) : (
        <div className="psl-card-thumb psl-card-thumb-empty" aria-hidden="true" />
      )}
      <div>
        <h4 className="title is-6">{card.name}</h4>
        <p className="subtitle is-7">
          {card.set.name} ({card.set.code.toUpperCase()}) #{card.collectorNumber}
        </p>
        {card.typeLine ? <p>{card.typeLine}</p> : null}
        {oracleTexts.map((oracleText, index) =>
          oracleText ? (
            <p className="is-size-7" key={`${index}-${oracleText}`}>
              {oracleText}
            </p>
          ) : null
        )}
        <div className="tags mt-2">
          {card.manaCost ? <span className="tag is-light">{card.manaCost}</span> : null}
          {card.rarity ? <span className="tag is-info is-light">{card.rarity}</span> : null}
          {tags}
        </div>
        {children}
      </div>
    </article>
  );
}

function imageUri(imageUris: Record<string, unknown>, key: string): string | null {
  const value = imageUris[key];
  return typeof value === "string" ? value : null;
}

function SeasonParticipants({
  onRemove,
  participants,
  removingParticipantId
}: {
  onRemove: (participant: SeasonParticipant) => void;
  participants: SeasonParticipant[];
  removingParticipantId: string | null;
}) {
  return (
    <section className="psl-commissioner-panel" aria-labelledby="season-participants-heading">
      <h3 className="title is-5" id="season-participants-heading">
        Participants
      </h3>
      {participants.length === 0 ? (
        <div className="notification is-light">No active season participants found.</div>
      ) : (
        <div className="table-container">
          <table className="table is-fullwidth">
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {participants.map((participant) => {
                const participantLabel = playerName(participant.user);
                const canRemove = participant.availableActions.includes("remove");
                return (
                  <tr key={participant.id}>
                    <td>{participantLabel}</td>
                    <td>{formatLifecyclePhase(participant.role)}</td>
                    <td>{formatLifecyclePhase(participant.status)}</td>
                    <td>
                      {canRemove ? (
                        <button
                          className="button is-small is-danger is-light"
                          disabled={removingParticipantId === participant.id}
                          onClick={() => onRemove(participant)}
                          type="button"
                        >
                          <UserMinus aria-hidden="true" size={16} />
                          <span>Remove {participantLabel}</span>
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function SeasonSettingsFields({
  form,
  isSearchingSets,
  onChange,
  onSearchSets,
  onSelectSet,
  onSetSearchQueryChange,
  packError,
  playoffFormat,
  season,
  setSearchQuery,
  setSearchResults
}: {
  form: SeasonSettingsForm;
  isSearchingSets: boolean;
  onChange: (form: SeasonSettingsForm) => void;
  onSearchSets: () => void;
  onSelectSet: (set: SetSearchItem) => void;
  onSetSearchQueryChange: (query: string) => void;
  packError: PackError | null;
  playoffFormat: string;
  season: SeasonDetail;
  setSearchQuery: string;
  setSearchResults: SetSearchResponse | null;
}) {
  function update<Field extends keyof SeasonSettingsForm>(
    field: Field,
    value: SeasonSettingsForm[Field]
  ) {
    onChange({ ...form, [field]: value });
  }

  const initialPackHelp = season.initialPackCountLocked
    ? "Pre-Week 1 has closed."
    : season.minInitialPackCount > 0
      ? `Lowest allowed now: ${season.minInitialPackCount}.`
      : "";
  const seasonPackHelp = `Include 1 pack per bye week.${
    season.minSeasonPackCount > 0 ? ` Lowest allowed now: ${season.minSeasonPackCount}.` : ""
  }`;
  const initialPackError = packError?.field === "initialPackCount" ? packError.message : null;
  const seasonPackError = packError?.field === "seasonPackCount" ? packError.message : null;
  const dateErrors = seasonDateErrors(form);

  return (
    <>
      <div className="columns">
        <div className="column is-half">
          <label className="label" htmlFor="season-set-search">
            Magic set
          </label>
          <div className="field has-addons">
            <div className="control is-expanded">
              <input
                className="input"
                id="season-set-search"
                onChange={(event) => onSetSearchQueryChange(event.target.value)}
                onKeyDown={(event) => {
                  // Enter searches, as the Search button does; left alone it submits the form and opens Save settings.
                  if (event.key === "Enter") {
                    event.preventDefault();
                    if (!isSearchingSets) {
                      onSearchSets();
                    }
                  }
                }}
                placeholder="Search sets"
                value={setSearchQuery}
              />
            </div>
            <div className="control">
              <button
                className="button is-light"
                disabled={isSearchingSets}
                onClick={onSearchSets}
                type="button"
              >
                <Search aria-hidden="true" size={18} />
                <span>{isSearchingSets ? "Searching" : "Search"}</span>
              </button>
            </div>
          </div>
          <p className="help">Selected set: {form.selectedSetLabel || "None"}</p>
          {setSearchResults ? (
            <div className="buttons mt-2">
              {setSearchResults.items.map((set) => (
                <button
                  className="button is-small is-light"
                  key={set.id}
                  onClick={() => onSelectSet(set)}
                  type="button"
                >
                  {set.name} ({set.code.toUpperCase()})
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
      <div className="columns">
        <div className="column">
          <label className="label" htmlFor="season-start-date">
            Season start date
          </label>
          <input
            className="input"
            id="season-start-date"
            onChange={(event) => update("seasonStartDate", event.target.value)}
            type="date"
            value={form.seasonStartDate}
          />
        </div>
        <div className="column">
          <label className="label" htmlFor="season-end-date">
            Season end date
          </label>
          <input
            aria-describedby={dateErrors.seasonEndDate ? "season-end-date-error" : undefined}
            aria-invalid={dateErrors.seasonEndDate ? true : undefined}
            className="input"
            id="season-end-date"
            onChange={(event) => update("seasonEndDate", event.target.value)}
            type="date"
            value={form.seasonEndDate}
          />
          {dateErrors.seasonEndDate ? (
            <p className="help is-danger" id="season-end-date-error">
              {dateErrors.seasonEndDate}
            </p>
          ) : null}
        </div>
        <div className="column">
          <label className="label" htmlFor="week-start-day">
            Week start day
          </label>
          <div className="select is-fullwidth">
            <select
              id="week-start-day"
              onChange={(event) => update("weekStartDay", event.target.value as WeekDay)}
              value={form.weekStartDay}
            >
              <option value="saturday">Saturday</option>
              <option value="sunday">Sunday</option>
              <option value="monday">Monday</option>
              <option value="tuesday">Tuesday</option>
              <option value="wednesday">Wednesday</option>
              <option value="thursday">Thursday</option>
              <option value="friday">Friday</option>
            </select>
          </div>
        </div>
      </div>
      <div className="columns">
        <div className="column">
          <label className="label" htmlFor="business-timezone">
            Rules timezone
          </label>
          <input
            className="input"
            id="business-timezone"
            onChange={(event) => update("businessTimezone", event.target.value)}
            value={form.businessTimezone}
          />
        </div>
        <div className="column">
          <label className="label" htmlFor="participant-limit">
            Participant limit
          </label>
          <input
            className="input"
            id="participant-limit"
            min={1}
            onChange={(event) => update("participantLimit", event.target.value)}
            type="number"
            value={form.participantLimit}
          />
        </div>
        <div className="column">
          <label className="label" htmlFor="deck-minimum-size">
            Deck minimum size
          </label>
          <input
            className="input"
            id="deck-minimum-size"
            min={1}
            onChange={(event) => update("deckMinimumSize", event.target.value)}
            type="number"
            value={form.deckMinimumSize}
          />
        </div>
      </div>
      <div className="columns">
        <div className="column">
          <label className="label" htmlFor="initial-pack-count">
            Initial pack count
          </label>
          <input
            aria-describedby={
              [initialPackHelp && "initial-pack-count-help", initialPackError && "initial-pack-count-error"]
                .filter(Boolean)
                .join(" ") || undefined
            }
            aria-invalid={initialPackError ? true : undefined}
            className="input"
            id="initial-pack-count"
            min={0}
            onChange={(event) => update("initialPackCount", event.target.value)}
            readOnly={season.initialPackCountLocked}
            type="number"
            value={form.initialPackCount}
          />
          {initialPackHelp ? (
            <p className="help" id="initial-pack-count-help">
              {initialPackHelp}
            </p>
          ) : null}
          {initialPackError ? (
            <p className="help is-danger" id="initial-pack-count-error">
              {initialPackError}
            </p>
          ) : null}
        </div>
        <div className="column">
          <label className="label" htmlFor="season-pack-count">
            Season packs
          </label>
          <input
            aria-describedby={
              seasonPackError ? "season-pack-count-help season-pack-count-error" : "season-pack-count-help"
            }
            aria-invalid={seasonPackError ? true : undefined}
            className="input"
            id="season-pack-count"
            min={0}
            onChange={(event) => update("seasonPackCount", event.target.value)}
            type="number"
            value={form.seasonPackCount}
          />
          <p className="help" id="season-pack-count-help">
            {seasonPackHelp}
          </p>
          {seasonPackError ? (
            <p className="help is-danger" id="season-pack-count-error">
              {seasonPackError}
            </p>
          ) : null}
        </div>
        <div className="column">
          <label className="label" htmlFor="max-copies-per-card">
            Max copies per card
          </label>
          <input
            className="input"
            id="max-copies-per-card"
            min={1}
            onChange={(event) => update("maxCopiesPerCard", event.target.value)}
            placeholder="No limit"
            type="number"
            value={form.maxCopiesPerCard}
          />
        </div>
      </div>
      <div className="columns">
        <div className="column">
          <label className="label" htmlFor="playoff-start-date">
            Playoff start date
          </label>
          <input
            aria-describedby={dateErrors.playoffStartDate ? "playoff-start-date-error" : undefined}
            aria-invalid={dateErrors.playoffStartDate ? true : undefined}
            className="input"
            id="playoff-start-date"
            onChange={(event) => update("playoffStartDate", event.target.value)}
            type="date"
            value={form.playoffStartDate}
          />
          {dateErrors.playoffStartDate ? (
            <p className="help is-danger" id="playoff-start-date-error">
              {dateErrors.playoffStartDate}
            </p>
          ) : null}
        </div>
        <div className="column">
          <label className="label" htmlFor="playoff-end-date">
            Playoff end date
          </label>
          <input
            aria-describedby={dateErrors.playoffEndDate ? "playoff-end-date-error" : undefined}
            aria-invalid={dateErrors.playoffEndDate ? true : undefined}
            className="input"
            id="playoff-end-date"
            onChange={(event) => update("playoffEndDate", event.target.value)}
            type="date"
            value={form.playoffEndDate}
          />
          {dateErrors.playoffEndDate ? (
            <p className="help is-danger" id="playoff-end-date-error">
              {dateErrors.playoffEndDate}
            </p>
          ) : null}
        </div>
        <div className="column">
          <span className="label">Playoff format</span>
          <p>{playoffFormat}</p>
        </div>
      </div>
    </>
  );
}

function formFromSeason(season: SeasonDetail): SeasonSettingsForm {
  return {
    businessTimezone: season.businessTimezone,
    deckMinimumSize: String(season.deckMinimumSize),
    initialPackCount: String(season.initialPackCount),
    maxCopiesPerCard: season.maxCopiesPerCard === null ? "" : String(season.maxCopiesPerCard),
    participantLimit: String(season.participantLimit),
    playoffEndDate: season.playoffEndDate ?? "",
    playoffSlots: String(season.playoffSlots),
    playoffStartDate: season.playoffStartDate ?? "",
    seasonEndDate: season.seasonEndDate ?? "",
    seasonPackCount: String(season.seasonPackCount),
    seasonStartDate: season.seasonStartDate ?? "",
    selectedSetId: season.selectedSetId ?? "",
    selectedSetLabel: setSearchLabel(season),
    weekStartDay: season.weekStartDay
  };
}

function setSearchLabel(season: SeasonDetail): string {
  return season.selectedSet ? `${season.selectedSet.name} (${season.selectedSet.code.toUpperCase()})` : "";
}

function toSettingsPayload(form: SeasonSettingsForm): SeasonSettingsPayload {
  return {
    businessTimezone: form.businessTimezone.trim() || SEASON_SETTING_DEFAULTS.businessTimezone,
    deckMinimumSize: numberField(form.deckMinimumSize, SEASON_SETTING_DEFAULTS.deckMinimumSize),
    initialPackCount: numberField(form.initialPackCount, SEASON_SETTING_DEFAULTS.initialPackCount, 0),
    maxCopiesPerCard: form.maxCopiesPerCard.trim() ? numberField(form.maxCopiesPerCard, 1) : null,
    participantLimit: numberField(form.participantLimit, SEASON_SETTING_DEFAULTS.participantLimit),
    playoffEndDate: form.playoffEndDate || null,
    playoffSlots: numberField(form.playoffSlots, SEASON_SETTING_DEFAULTS.playoffSlots),
    playoffStartDate: form.playoffStartDate || null,
    seasonEndDate: form.seasonEndDate || null,
    seasonPackCount: numberField(form.seasonPackCount, SEASON_SETTING_DEFAULTS.seasonPackCount, 0),
    seasonStartDate: form.seasonStartDate || null,
    selectedSetId: form.selectedSetId || null,
    weekStartDay: form.weekStartDay
  };
}
