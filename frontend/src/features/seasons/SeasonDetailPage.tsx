import { Archive, Eye, MailPlus, Rocket, Search, UserMinus } from "lucide-react";
import { FormEvent, ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";

import {
  CardSearchResponse,
  SetSearchItem,
  SetSearchResponse,
  searchSelectedSetCards,
  searchSets
} from "../../api/cards";
import { ApiClientError } from "../../api/client";
import {
  SeasonDetail,
  SeasonInvite,
  SeasonParticipant,
  SeasonParticipantsResponse,
  SeasonSettingsPayload,
  WeekDay,
  archiveSeason,
  loadSeason,
  loadSeasonParticipants,
  publishSeason,
  removeSeasonParticipant,
  sendSeasonInvite,
  updateSeasonSettings
} from "../../api/seasons";
import { CardPoolEntry, loadCompleteCardPool } from "../../api/vault";
import { NavbarTitleContext } from "../../app/AppShell";
import { useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";
import { formatDate, formatLogTime, formatOptionalDate } from "../../app/formatTime";
import { playerName } from "../../app/playerName";
import { formatLifecyclePhase, numberField, SEASON_SETTING_DEFAULTS } from "./seasonSettings";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { playoffFormatSummary, playoffPlayerCount } from "../playoffs/playoffFormat";
import { MemberPlayoffPanel } from "../playoffs/PlayoffViews";
import { SeasonStandingsPanel } from "../results/ResultsViews";
import { MemberSchedulePanel } from "../schedule/ScheduleViews";
import { SelectedSetQuantityControls } from "../vault/CardPoolPanel";
import { isLandCard, useHideLands } from "../vault/useHideLands";
import { safeSeasonError } from "./seasonErrors";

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

interface SeasonSettingsForm {
  selectedSetId: string;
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

export function SeasonDetailPage() {
  const { seasonId } = useParams();
  const setNavbarTitle = useContext(NavbarTitleContext);
  const session = useAuthSession();
  const { refreshMenuProfile } = useAuthSessionActions();
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [settingsForm, setSettingsForm] = useState<SeasonSettingsForm | null>(null);
  const [participants, setParticipants] = useState<SeasonParticipantsResponse | null>(null);
  const [selectedSetQuery, setSelectedSetQuery] = useState("");
  const [selectedSetResults, setSelectedSetResults] = useState<CardSearchResponse | null>(null);
  const [selectedSeasonVaultOwnerId, setSelectedSeasonVaultOwnerId] = useState("");
  const [setSearchQuery, setSetSearchQuery] = useState("");
  const [setSearchResults, setSetSearchResults] = useState<SetSearchResponse | null>(null);
  const [poolReloadKey, setPoolReloadKey] = useState(0);
  const [inviteeUserId, setInviteeUserId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [packError, setPackError] = useState<PackError | null>(null);
  const { confirmAction, confirmElements, showSuccess } = useConfirmAction();
  // Edited but unsaved season settings warn before leaving (#361).
  const leaveWarning = useUnsavedChangesWarning(
    season !== null && settingsForm !== null && JSON.stringify(settingsForm) !== JSON.stringify(formFromSeason(season)),
    "this form"
  );
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isSearchingSelectedSet, setIsSearchingSelectedSet] = useState(false);
  const [isSearchingSets, setIsSearchingSets] = useState(false);
  const [isSendingInvite, setIsSendingInvite] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [removingParticipantId, setRemovingParticipantId] = useState<string | null>(null);

  const isAdmin = session.status === "authenticated" && session.user.roles.includes("admin");
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const canManage = isAdmin || season?.currentUserRole === "commissioner";
  // Everyone changes their own pool only through the Weekly Add; managers correct other players' pools.
  const canEditSeasonVault =
    canManage && Boolean(selectedSeasonVaultOwnerId) && selectedSeasonVaultOwnerId !== currentUserId;
  const participationCapabilities = participants?.capabilities ?? null;

  useEffect(() => {
    if (!seasonId) {
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    void loadSeason(seasonId)
      .then(async (loadedSeason) => {
        const loadedParticipants = await loadSeasonParticipants(seasonId);
        if (isMounted) {
          setSeason(loadedSeason);
          setSettingsForm(formFromSeason(loadedSeason));
          setParticipants(loadedParticipants);
          setSelectedSetResults(null);
          setSetSearchQuery(setSearchLabel(loadedSeason));
          setSetSearchResults(null);
          setError(null);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load this season."));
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
  }, [seasonId]);

  useEffect(() => {
    if (!season?.name) {
      return;
    }

    setNavbarTitle(season.name);
    return () => setNavbarTitle(null);
  }, [season?.name, setNavbarTitle]);

  useEffect(() => {
    if (participants === null) {
      return;
    }

    const defaultOwnerId =
      currentUserId && participants.items.some((participant) => participant.user.id === currentUserId)
        ? currentUserId
        : participants.items[0]?.user.id ?? "";

    setSelectedSeasonVaultOwnerId((currentValue) =>
      currentValue && participants.items.some((participant) => participant.user.id === currentValue)
        ? currentValue
        : defaultOwnerId
    );
  }, [currentUserId, participants]);

  function handleSaveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!seasonId || !season || !settingsForm) {
      return;
    }

    setError(null);
    setPackError(null);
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
          setSettingsForm(formFromSeason(updatedSeason));
          setSelectedSetResults(null);
          setSetSearchQuery(setSearchLabel(updatedSeason));
          setSetSearchResults(null);
        } catch (caught) {
          const packField = caught instanceof ApiClientError ? PACK_ERROR_FIELDS[caught.code ?? ""] : undefined;
          const packMessage = caught instanceof ApiClientError ? caught.error?.message.trim() : "";
          if (packField && packMessage) {
            // The field shows the reason too, so it is still there after Cancel.
            setPackError({ field: packField, message: packMessage });
            throw new Error(packMessage);
          }
          throw new Error(safeSeasonError(caught, "We could not save season settings."));
        } finally {
          setIsSavingSettings(false);
        }
      },
      success: "Season settings saved.",
      title: "Save settings"
    });
  }

  async function handleSendInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!seasonId) {
      return;
    }

    const normalizedInviteeUserId = inviteeUserId.trim();
    if (!normalizedInviteeUserId) {
      setError("Enter an invitee user id.");
      return;
    }

    setError(null);
    confirmAction({
      confirmLabel: "Send invite",
      message: `Send a season invite to ${normalizedInviteeUserId}?`,
      run: () => sendInvite(seasonId, normalizedInviteeUserId),
      success: "Invite sent.",
      title: "Send invite"
    });
  }

  async function sendInvite(seasonId: string, normalizedInviteeUserId: string) {
    setIsSendingInvite(true);
    try {
      const invite = await sendSeasonInvite(seasonId, normalizedInviteeUserId);
      setParticipants((current) =>
        current
          ? {
              ...current,
              pendingInvites: [
                invite,
                ...current.pendingInvites.filter((item) => item.id !== invite.id)
              ]
            }
          : current
      );
      setSeason((current) =>
        current
          ? { ...current, pendingInviteCount: current.pendingInviteCount + 1 }
          : current
      );
      setInviteeUserId("");
    } catch (caught) {
      throw new Error(safeSeasonError(caught, "We could not send this invite."));
    } finally {
      setIsSendingInvite(false);
    }
  }

  function handlePublishSeason() {
    if (!seasonId || !season) {
      return;
    }

    setError(null);
    confirmAction({
      confirmLabel: "Publish season",
      message: `Publish ${season.name}?`,
      run: async () => {
        setIsPublishing(true);
        try {
          const updatedSeason = await publishSeason(seasonId);
          setSeason(updatedSeason);
          setSettingsForm(formFromSeason(updatedSeason));
          setSetSearchQuery(setSearchLabel(updatedSeason));
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "We could not publish this season."));
        } finally {
          setIsPublishing(false);
        }
      },
      success: "Season published.",
      title: "Publish season"
    });
  }

  function handleArchiveSeason() {
    if (!seasonId || !season) {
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
    setSettingsForm((current) => (current ? { ...current, selectedSetId: set.id } : current));
    setSetSearchQuery(`${set.name} (${set.code.toUpperCase()})`);
    setSetSearchResults(null);
  }

  async function handleSelectedSetSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await loadSelectedSetCards(selectedSetQuery);
  }

  async function handleBrowseSelectedSet() {
    await loadSelectedSetCards("");
  }

  async function loadSelectedSetCards(query: string) {
    if (!seasonId) {
      return;
    }

    setError(null);
    setIsSearchingSelectedSet(true);
    try {
      setSelectedSetResults(
        await searchSelectedSetCards({
          query,
          seasonId
        })
      );
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not load selected-set cards."));
    } finally {
      setIsSearchingSelectedSet(false);
    }
  }

  function handlePoolQuantitySaved() {
    setError(null);
    showSuccess("Quantity saved.");
    setPoolReloadKey((current) => current + 1);
  }

  function handlePoolQuantityError(message: string) {
    setError(message);
  }

  function handleRemoveParticipant(participant: SeasonParticipant) {
    if (!seasonId || !season) {
      return;
    }
    setError(null);
    confirmAction({
      confirmLabel: "Remove player",
      danger: true,
      message: `Remove ${playerName(participant.user)} from ${season.name}? ${CANNOT_UNDO}`,
      run: () => removeParticipant(seasonId, participant),
      success: "Participant removed.",
      title: "Remove player"
    });
  }

  async function removeParticipant(seasonId: string, participant: SeasonParticipant) {
    setRemovingParticipantId(participant.id);
    try {
      await removeSeasonParticipant(seasonId, participant.user.id);
      setParticipants((current) =>
        current
          ? { ...current, items: current.items.filter((item) => item.id !== participant.id) }
          : current
      );
      setSeason((current) =>
        current
          ? {
              ...current,
              activeParticipantCount: Math.max(0, current.activeParticipantCount - 1)
            }
          : current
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

  if (!season && !error) {
    return (
      <section aria-busy={isLoading} className="section psl-page-section">
        <div className="box psl-tool-panel" />
      </section>
    );
  }

  if (!season || !settingsForm) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-warning is-light">
          {error ?? "We could not load this season."}
        </div>
      </section>
    );
  }

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Season</p>
        <h1>{season.name}</h1>
      </div>
      {canManage ? (
        <div className="buttons">
          <Link
            className="button is-light"
            to={`/commissioner/seasons/${encodeURIComponent(season.id)}`}
          >
            Open Commissioner portal
          </Link>
        </div>
      ) : null}

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      {confirmElements}
      {leaveWarning}

      <SeasonSummary season={season} />
      <CurrentSeasonOverview
        currentUserId={currentUserId}
        participants={participants?.items ?? []}
        season={season}
      />

      {canManage ? (
        <SeasonLifecycleActions
          isArchiving={isArchiving}
          isPublishing={isPublishing}
          onArchive={handleArchiveSeason}
          onPublish={handlePublishSeason}
          season={season}
        />
      ) : null}

      {season.selectedSet ? (
        <>
          <SelectedSetBrowser
            canEditPool={canEditSeasonVault}
            canManageVault={canManage}
            isSearching={isSearchingSelectedSet}
            onBrowse={handleBrowseSelectedSet}
            onPoolQuantityError={handlePoolQuantityError}
            onPoolQuantitySaved={handlePoolQuantitySaved}
            onQueryChange={setSelectedSetQuery}
            onSeasonVaultOwnerChange={setSelectedSeasonVaultOwnerId}
            onSearch={handleSelectedSetSearch}
            query={selectedSetQuery}
            results={selectedSetResults}
            season={season}
            seasonVaultOwnerId={selectedSeasonVaultOwnerId}
            seasonVaultOwners={participants?.items ?? []}
            selectedSet={season.selectedSet}
          />

          <SeasonCardPoolPanel
            currentUserId={currentUserId}
            participants={participants?.items ?? []}
            reloadKey={poolReloadKey}
            seasonId={season.id}
          />
        </>
      ) : (
        <MissingSelectedSetPanel />
      )}

      {canManage ? (
        <form className="box psl-tool-panel" onSubmit={handleSaveSettings}>
          <h2 className="title is-5">Settings</h2>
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
      ) : null}

      {participationCapabilities?.canInviteUsers ? (
        <form className="box psl-tool-panel" onSubmit={handleSendInvite}>
          <h2 className="title is-5">Invite participant</h2>
          <div className="field">
            <label className="label" htmlFor="invitee-user-id">
              Invitee user id
            </label>
            <input
              className="input"
              id="invitee-user-id"
              onChange={(event) => setInviteeUserId(event.target.value)}
              placeholder="Existing user id"
              value={inviteeUserId}
            />
          </div>
          <button className="button is-primary" disabled={isSendingInvite} type="submit">
            <MailPlus aria-hidden="true" size={18} />
            <span>{isSendingInvite ? "Sending invite" : "Send invite"}</span>
          </button>
        </form>
      ) : null}

      <SeasonParticipationPanel pendingInvites={participants?.pendingInvites ?? []} />

      <SeasonParticipants
        onRemove={handleRemoveParticipant}
        participants={participants?.items ?? []}
        removingParticipantId={removingParticipantId}
      />
    </section>
  );
}

function CurrentSeasonOverview({
  currentUserId,
  participants,
  season
}: {
  currentUserId: string | null;
  participants: SeasonParticipant[];
  season: SeasonDetail;
}) {
  return (
    <section className="box psl-tool-panel psl-season-overview" aria-labelledby="season-overview-heading">
      <div className="psl-section-header">
        <div>
          <h2 className="title is-5" id="season-overview-heading">
            Current season overview
          </h2>
          <p className="subtitle is-6">
            {formatLifecyclePhase(season.lifecyclePhase)} season context
          </p>
        </div>
        <span className="tag is-info is-light">{season.status}</span>
      </div>

      <div className="psl-season-overview-grid">
        <SeasonOverviewItem
          label="Regular season"
          value={`${formatOptionalDate(season.seasonStartDate)} to ${formatOptionalDate(
            season.seasonEndDate
          )}`}
          detail={`Weeks begin ${formatLifecyclePhase(season.weekStartDay)}.`}
        />
        <SeasonOverviewItem
          label="Playoffs"
          value={`${formatOptionalDate(season.playoffStartDate)} to ${formatOptionalDate(
            season.playoffEndDate
          )}`}
          detail={playoffFormatSummary(playoffPlayerCount(season))}
        />
        <SeasonOverviewItem
          label="Deck rules"
          value={`${season.deckMinimumSize} card minimum`}
          detail={
            season.maxCopiesPerCard === null
              ? "No copy limit is configured."
              : `${season.maxCopiesPerCard} copies per card.`
          }
        />
        <SeasonOverviewItem
          label="Packs"
          value={`${season.initialPackCount} initial`}
          detail={`${season.seasonPackCount} total season packs.`}
        />
        <SeasonOverviewItem
          label="Rules timezone"
          value={season.businessTimezone}
          detail="Participation is invite only."
        />
      </div>

      <div className="psl-season-module-grid" aria-label="Future season modules">
        <MemberSchedulePanel currentUserId={currentUserId} season={season} />
        <SeasonStandingsPanel season={season} />
        <MemberPlayoffPanel participants={participants} season={season} />
        <SeasonDecksModule seasonId={season.id} />
      </div>
    </section>
  );
}

function SeasonOverviewItem({
  detail,
  label,
  value
}: {
  detail: string;
  label: string;
  value: string;
}) {
  return (
    <article className="psl-season-overview-item">
      <p className="heading">{label}</p>
      <p className="psl-season-overview-value">{value}</p>
      <p>{detail}</p>
    </article>
  );
}

function SeasonDecksModule({ seasonId }: { seasonId: string }) {
  return (
    <article className="psl-season-module-card" aria-labelledby="season-decks-heading">
      <Rocket aria-hidden="true" size={22} />
      <div>
        <h3 className="title is-6" id="season-decks-heading">
          Decks
        </h3>
        <p>Build, save, and export season decks from your season card pool.</p>
      </div>
      <div className="buttons mt-3">
        <Link
          className="button is-light is-small"
          to={`/seasons/${encodeURIComponent(seasonId)}/season-vault-deck-builder`}
        >
          Open Season Pool / Decks
        </Link>
      </div>
    </article>
  );
}

function SeasonSummary({ season }: { season: SeasonDetail }) {
  const selectedSetLabel = season.selectedSet
    ? `${season.selectedSet.name} (${season.selectedSet.code.toUpperCase()})`
    : "Not selected";
  const fallbackSet = season.includedBasicLandFallbackSet;
  return (
    <article className="box psl-tool-panel">
      <div className="psl-detail-grid">
        <div>
          <p className="heading">Selected set</p>
          <p>{selectedSetLabel}</p>
          {fallbackSet ? <p>{`Basic lands from ${fallbackSet.name} (${fallbackSet.code.toUpperCase()})`}</p> : null}
        </div>
        <div>
          <p className="heading">Season</p>
          <p>
            {formatOptionalDate(season.seasonStartDate)} to {formatOptionalDate(season.seasonEndDate)}
          </p>
        </div>
        <div>
          <p className="heading">Lifecycle</p>
          <p>
            {formatLifecyclePhase(season.lifecyclePhase)} ({season.status})
          </p>
        </div>
        <div>
          <p className="heading">Participants</p>
          <p>
            {season.activeParticipantCount}/{season.participantLimit} active,{" "}
            {season.pendingInviteCount} invites
          </p>
        </div>
        <div>
          <p className="heading">Your role</p>
          <p>{season.currentUserRole ?? "participant"}</p>
        </div>
      </div>
    </article>
  );
}

function SeasonLifecycleActions({
  isArchiving,
  isPublishing,
  onArchive,
  onPublish,
  season
}: {
  isArchiving: boolean;
  isPublishing: boolean;
  onArchive: () => void;
  onPublish: () => void;
  season: SeasonDetail;
}) {
  return (
    <section className="box psl-tool-panel" aria-labelledby="season-lifecycle-heading">
      <div className="psl-section-header">
        <div>
          <h2 className="title is-5" id="season-lifecycle-heading">
            Lifecycle
          </h2>
          <p className="subtitle is-6">{formatLifecyclePhase(season.lifecyclePhase)}</p>
        </div>
        <div className="buttons">
          {season.status === "draft" ? (
            <button
              className="button is-primary"
              disabled={isPublishing || !season.canPublish}
              onClick={onPublish}
              type="button"
            >
              <Rocket aria-hidden="true" size={18} />
              <span>{isPublishing ? "Publishing" : "Publish"}</span>
            </button>
          ) : null}
          {season.status !== "archived" ? (
            <button
              className="button is-light"
              disabled={isArchiving || !season.canArchive}
              onClick={onArchive}
              type="button"
            >
              <Archive aria-hidden="true" size={18} />
              <span>{isArchiving ? "Archiving" : "Archive"}</span>
            </button>
          ) : null}
        </div>
      </div>

      {season.autoArchiveDueAt ? (
        <p className="is-size-7">Auto-archive due {formatDate(season.autoArchiveDueAt)}</p>
      ) : null}
      {season.publishBlockers.length > 0 ? (
        <div className="tags">
          {season.publishBlockers.map((blocker) => (
            <span className="tag is-warning is-light" key={blocker}>
              {formatPublishBlocker(blocker)}
            </span>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function MissingSelectedSetPanel() {
  return (
    <section className="box psl-tool-panel" aria-labelledby="selected-set-browser-heading">
      <h2 className="title is-5" id="selected-set-browser-heading">
        Selected set
      </h2>
      <div className="notification is-light">No Magic set selected.</div>
    </section>
  );
}

function SelectedSetBrowser({
  canEditPool,
  canManageVault,
  isSearching,
  onBrowse,
  onPoolQuantityError,
  onPoolQuantitySaved,
  onQueryChange,
  onSeasonVaultOwnerChange,
  onSearch,
  query,
  results,
  season,
  seasonVaultOwnerId,
  seasonVaultOwners,
  selectedSet
}: {
  canEditPool: boolean;
  canManageVault: boolean;
  isSearching: boolean;
  onBrowse: () => void;
  onPoolQuantityError: (message: string) => void;
  onPoolQuantitySaved: () => void;
  onQueryChange: (query: string) => void;
  onSeasonVaultOwnerChange: (ownerUserId: string) => void;
  onSearch: (event: FormEvent<HTMLFormElement>) => void;
  query: string;
  results: CardSearchResponse | null;
  season: SeasonDetail;
  seasonVaultOwnerId: string;
  seasonVaultOwners: SeasonParticipant[];
  selectedSet: NonNullable<SeasonDetail["selectedSet"]>;
}) {
  return (
    <section className="box psl-tool-panel" aria-labelledby="selected-set-browser-heading">
      <div className="psl-section-header">
        <div>
          <h2 className="title is-5" id="selected-set-browser-heading">
            Selected set
          </h2>
          <p className="subtitle is-6">
            {selectedSet.name} ({selectedSet.code.toUpperCase()})
          </p>
        </div>
        <button className="button is-light" disabled={isSearching} onClick={onBrowse} type="button">
          <Search aria-hidden="true" size={18} />
          <span>{isSearching ? "Loading set" : "Browse set"}</span>
        </button>
      </div>

      <form className="psl-inline-search" onSubmit={onSearch}>
        <div className="field is-flex-grow-1">
          <label className="label" htmlFor="selected-set-card-search">
            Search selected set
          </label>
          <div className="control has-icons-left">
            <input
              className="input"
              id="selected-set-card-search"
              maxLength={120}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="Card name or collector number"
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
            <span>{isSearching ? "Searching" : "Search selected set"}</span>
          </button>
        </div>
      </form>

      {canManageVault ? (
        <div className="field">
          <label className="label" htmlFor="season-vault-owner">
            Season vault owner
          </label>
          <div className="control">
            <div className="select is-fullwidth">
              <select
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
        </div>
      ) : null}

      <SelectedSetResults
        canEditPool={canEditPool}
        onPoolQuantityError={onPoolQuantityError}
        onPoolQuantitySaved={onPoolQuantitySaved}
        ownerUserId={seasonVaultOwnerId}
        results={results}
        seasonId={season.id}
      />
    </section>
  );
}

function SelectedSetResults({
  canEditPool,
  onPoolQuantityError,
  onPoolQuantitySaved,
  ownerUserId,
  results,
  seasonId
}: {
  canEditPool: boolean;
  onPoolQuantityError: (message: string) => void;
  onPoolQuantitySaved: () => void;
  ownerUserId: string;
  results: CardSearchResponse | null;
  seasonId: string;
}) {
  if (results === null) {
    return <p className="has-text-grey">Browse or search the selected set.</p>;
  }

  if (results.items.length === 0) {
    return <div className="notification is-light">No selected-set cards found.</div>;
  }

  return (
    <div className="psl-card-grid">
      {results.items.map((card) => (
        <SeasonCardSummary
          card={card}
          headingLevel="h3"
          key={`${ownerUserId}-${card.id}`}
          tagChildren={card.finishes.map((finish) => (
            <span className="tag is-success is-light" key={finish}>
              {finish}
            </span>
          ))}
        >
          {canEditPool ? (
            <SelectedSetQuantityControls
              card={card}
              onError={onPoolQuantityError}
              onSaved={onPoolQuantitySaved}
              ownerUserId={ownerUserId}
              seasonId={seasonId}
            />
          ) : null}
        </SeasonCardSummary>
      ))}
    </div>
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
          <p className="help">Selected set: {form.selectedSetId || "None"}</p>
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
            className="input"
            id="season-end-date"
            onChange={(event) => update("seasonEndDate", event.target.value)}
            type="date"
            value={form.seasonEndDate}
          />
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
            Business timezone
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
            className="input"
            id="playoff-start-date"
            onChange={(event) => update("playoffStartDate", event.target.value)}
            type="date"
            value={form.playoffStartDate}
          />
        </div>
        <div className="column">
          <label className="label" htmlFor="playoff-end-date">
            Playoff end date
          </label>
          <input
            className="input"
            id="playoff-end-date"
            onChange={(event) => update("playoffEndDate", event.target.value)}
            type="date"
            value={form.playoffEndDate}
          />
        </div>
        <div className="column">
          <span className="label">Playoff format</span>
          <p>{playoffFormat}</p>
        </div>
      </div>
    </>
  );
}

function SeasonCardPoolPanel({
  currentUserId,
  participants,
  reloadKey,
  seasonId
}: {
  currentUserId: string | null;
  participants: SeasonParticipant[];
  reloadKey: number;
  seasonId: string;
}) {
  const [selectedOwnerId, setSelectedOwnerId] = useState(currentUserId ?? "");
  const [pool, setPool] = useState<{ entries: CardPoolEntry[]; ownerUserId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoadingPool, setIsLoadingPool] = useState(false);
  const poolRequestRef = useRef(0);

  const loadPoolForOwner = useCallback(
    async (ownerUserId: string) => {
      if (!ownerUserId) {
        setError("Select a season participant first.");
        return;
      }

      // Only the latest load commits, so a slow multi-page load never replaces a newer owner's pool.
      const request = ++poolRequestRef.current;
      const isLatest = () => poolRequestRef.current === request;
      setError(null);
      setIsLoadingPool(true);
      try {
        const entries = await loadCompleteCardPool(seasonId, ownerUserId);
        if (isLatest()) {
          setPool({ entries, ownerUserId });
        }
      } catch (caught) {
        if (isLatest()) {
          setError(safeSeasonError(caught, "We could not load this card pool."));
        }
      } finally {
        if (isLatest()) {
          setIsLoadingPool(false);
        }
      }
    },
    [seasonId]
  );
  const poolOwner = participants.find((participant) => participant.user.id === pool?.ownerUserId)?.user;

  useEffect(() => {
    if (!selectedOwnerId) {
      setSelectedOwnerId(currentUserId ?? participants[0]?.user.id ?? "");
    }
  }, [currentUserId, participants, selectedOwnerId]);

  useEffect(() => {
    if (!currentUserId || reloadKey === 0) {
      return;
    }

    setSelectedOwnerId(currentUserId);
    void loadPoolForOwner(currentUserId);
  }, [currentUserId, loadPoolForOwner, reloadKey]);

  async function handleViewPool(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await loadPoolForOwner(selectedOwnerId);
  }

  return (
    <section className="box psl-tool-panel" aria-labelledby="card-pools-heading">
      <div className="psl-section-header">
        <div>
          <h2 className="title is-5" id="card-pools-heading">
            Card pools
          </h2>
          <p className="subtitle is-6">Season participant pools</p>
        </div>
      </div>

      <form className="psl-inline-search" onSubmit={handleViewPool}>
        <div className="field is-flex-grow-1">
          <label className="label" htmlFor="card-pool-owner">
            Pool owner
          </label>
          <div className="control">
            <div className="select is-fullwidth">
              <select
                id="card-pool-owner"
                onChange={(event) => setSelectedOwnerId(event.target.value)}
                value={selectedOwnerId}
              >
                {participants.map((participant) => (
                  <option key={participant.user.id} value={participant.user.id}>
                    {playerName(participant.user)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <div className="field psl-inline-search-action">
          <button className="button is-light" disabled={isLoadingPool} type="submit">
            <Eye aria-hidden="true" size={18} />
            <span>{isLoadingPool ? "Loading pool" : "View pool"}</span>
          </button>
        </div>
      </form>

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      <CardPoolResults
        entries={pool?.entries ?? null}
        ownerLabel={poolOwner ? playerName(poolOwner) : "Participant"}
      />
    </section>
  );
}

function CardPoolResults({ entries, ownerLabel }: { entries: CardPoolEntry[] | null; ownerLabel: string }) {
  const [hideLands, setHideLands] = useHideLands();

  if (entries === null) {
    return <p className="has-text-grey">Select a season participant to view their pool.</p>;
  }

  if (entries.length === 0) {
    return (
      <div>
        <h3 className="title is-6">{ownerLabel} pool</h3>
        <div className="notification is-light">No cards in this pool yet.</div>
      </div>
    );
  }

  return (
    <div className="psl-card-pool-list">
      <h3 className="title is-6">{ownerLabel} pool</h3>
      {/* This list has no other filters, so the toggle stands alone (#469). */}
      <label className="checkbox psl-vault-hide-lands-toggle">
        <input checked={hideLands} onChange={(event) => setHideLands(event.currentTarget.checked)} type="checkbox" />{" "}
        Hide lands
      </label>
      {entries
        .filter((entry) => !(hideLands && isLandCard(entry.card.typeLine)))
        .map((entry) => (
          <SeasonCardSummary
            card={entry.card}
            headingLevel="h4"
            key={entry.id}
            tagChildren={
              <>
                <span className="tag is-success is-light">
                  {entry.finish} x{entry.quantity}
                </span>
                {entry.includedBasicLand ? <span className="tag is-success psl-included-tag">Included</span> : null}
              </>
            }
          />
        ))}
    </div>
  );
}

function SeasonParticipationPanel({ pendingInvites }: { pendingInvites: SeasonInvite[] }) {
  return (
    <section className="box psl-tool-panel">
      <h2 className="title is-5">Pending invites</h2>
      {pendingInvites.length === 0 ? (
        <div className="notification is-light">No pending invites.</div>
      ) : null}
      {pendingInvites.length > 0 ? (
        <div className="psl-result-list">
          {pendingInvites.map((invite) => (
            <article
              aria-label="Pending invitation"
              className="box psl-result-item"
              key={invite.id}
              role="region"
            >
              <div>
                <h3 className="title is-6">
                  {playerName(invite.invitee)}
                </h3>
                <p className="subtitle is-6">Invited by {playerName(invite.invitedBy)}</p>
                <p>Expires {formatLogTime(invite.expiresAt)}</p>
              </div>
              <span className="tag is-warning is-light">{invite.status}</span>
            </article>
          ))}
        </div>
      ) : null}
    </section>
  );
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
  if (participants.length === 0) {
    return <div className="notification is-light">No active season participants found.</div>;
  }

  return (
    <section className="box psl-tool-panel">
      <h2 className="title is-5">Participants</h2>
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
                  <td>{participant.role}</td>
                  <td>{participant.status}</td>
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
    </section>
  );
}

interface SeasonCardSummaryCard {
  collectorNumber: string;
  imageUris: Record<string, unknown>;
  manaCost: string | null;
  name: string;
  oracleText: string | null;
  rarity: string | null;
  set: {
    code: string;
    name: string;
  };
  typeLine: string | null;
}

function SeasonCardSummary({
  card,
  children,
  headingLevel,
  tagChildren
}: {
  card: SeasonCardSummaryCard;
  children?: ReactNode;
  headingLevel: "h3" | "h4";
  tagChildren?: ReactNode;
}) {
  return (
    <article className="psl-card-result">
      <SeasonCardThumb card={card} />
      <div>
        {headingLevel === "h3" ? (
          <h3 className="title is-6">{card.name}</h3>
        ) : (
          <h4 className="title is-6">{card.name}</h4>
        )}
        <p className="subtitle is-7">
          {card.set.name} ({card.set.code.toUpperCase()}) #{card.collectorNumber}
        </p>
        {card.typeLine ? <p>{card.typeLine}</p> : null}
        {card.oracleText ? <p className="is-size-7">{card.oracleText}</p> : null}
        <div className="tags mt-2">
          {card.manaCost ? <span className="tag is-light">{card.manaCost}</span> : null}
          {card.rarity ? <span className="tag is-info is-light">{card.rarity}</span> : null}
          {tagChildren}
        </div>
        {children}
      </div>
    </article>
  );
}

function SeasonCardThumb({ card }: { card: SeasonCardSummaryCard }) {
  const imageUrl = imageUri(card, "small") ?? imageUri(card, "normal");
  if (!imageUrl) {
    return <div className="psl-card-thumb psl-card-thumb-empty" aria-hidden="true" />;
  }

  return <img alt="" className="psl-card-thumb" loading="lazy" src={imageUrl} />;
}

function imageUri(card: SeasonCardSummaryCard, key: string): string | null {
  const value = card.imageUris[key];
  return typeof value === "string" ? value : null;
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
    weekStartDay: season.weekStartDay
  };
}

function setSearchLabel(season: SeasonDetail): string {
  return season.selectedSet
    ? `${season.selectedSet.name} (${season.selectedSet.code.toUpperCase()})`
    : "";
}

function toSettingsPayload(form: SeasonSettingsForm): SeasonSettingsPayload {
  return {
    businessTimezone: form.businessTimezone.trim() || SEASON_SETTING_DEFAULTS.businessTimezone,
    deckMinimumSize: numberField(form.deckMinimumSize, SEASON_SETTING_DEFAULTS.deckMinimumSize),
    initialPackCount: numberField(form.initialPackCount, SEASON_SETTING_DEFAULTS.initialPackCount, 0),
    maxCopiesPerCard: form.maxCopiesPerCard.trim()
      ? numberField(form.maxCopiesPerCard, 1)
      : null,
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

function formatPublishBlocker(value: string): string {
  return formatLifecyclePhase(value.replace(/_required$/, ""));
}
