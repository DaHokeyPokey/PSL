import { Archive, Check, Eye, MailPlus, Rocket, Search, UserMinus, X } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";

import {
  CardSearchItem,
  CardSearchResponse,
  SetSearchItem,
  SetSearchResponse,
  searchSelectedSetCards,
  searchSets
} from "../../api/cards";
import {
  SeasonDetail,
  SeasonInvite,
  SeasonJoinRequest,
  SeasonJoinPolicy,
  SeasonParticipant,
  SeasonParticipantsResponse,
  SeasonSettingsPayload,
  SeasonVisibility,
  WeekDay,
  archiveSeason,
  approveSeasonJoinRequest,
  denySeasonJoinRequest,
  loadSeason,
  loadSeasonParticipants,
  publishSeason,
  removeSeasonParticipant,
  sendSeasonInvite,
  updateSeasonSettings
} from "../../api/seasons";
import { CardPoolDetail, CardPoolEntry, loadCardPool } from "../../api/vault";
import { useAuthSession } from "../../app/AuthSessionContext";
import { ToastNotification } from "../../components/ToastNotification";
import { MemberPlayoffPanel } from "../playoffs/PlayoffViews";
import { SeasonStandingsPanel } from "../results/ResultsViews";
import { MemberSchedulePanel } from "../schedule/ScheduleViews";
import { SelectedSetQuantityControls } from "../vault/CardPoolPanel";
import { safeSeasonError } from "./seasonErrors";

interface SeasonSettingsForm {
  selectedSetId: string;
  seasonStartDate: string;
  weekStartDay: WeekDay;
  businessTimezone: string;
  joinPolicy: SeasonJoinPolicy;
  seasonEndDate: string;
  playoffStartDate: string;
  playoffEndDate: string;
  playoffSlots: string;
  participantLimit: string;
  deckMinimumSize: string;
  initialPackCount: string;
  seasonPackCount: string;
  maxCopiesPerCard: string;
  visibility: SeasonVisibility;
}

export function SeasonDetailPage() {
  const { seasonId } = useParams();
  const session = useAuthSession();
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
  const [success, setSuccess] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isSearchingSelectedSet, setIsSearchingSelectedSet] = useState(false);
  const [isSearchingSets, setIsSearchingSets] = useState(false);
  const [isSendingInvite, setIsSendingInvite] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [decidingJoinRequestId, setDecidingJoinRequestId] = useState<string | null>(null);
  const [removingParticipantId, setRemovingParticipantId] = useState<string | null>(null);

  const isAdmin = session.status === "authenticated" && session.user.roles.includes("admin");
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const canManage = isAdmin || season?.currentUserRole === "commissioner";
  const canEditOwnPool = Boolean(currentUserId && season?.userIsParticipant);
  const canEditSeasonVault = canEditOwnPool || canManage;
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

  async function handleSaveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!seasonId || !season || !settingsForm) {
      return;
    }

    setError(null);
    setSuccess(null);
    setIsSavingSettings(true);
    try {
      const updatedSeason = await updateSeasonSettings(
        seasonId,
        toSettingsPayload(settingsForm)
      );
      setSeason(updatedSeason);
      setSettingsForm(formFromSeason(updatedSeason));
      setSelectedSetResults(null);
      setSetSearchQuery(setSearchLabel(updatedSeason));
      setSetSearchResults(null);
      setSuccess("Season settings saved.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not save season settings."));
    } finally {
      setIsSavingSettings(false);
    }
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
    setSuccess(null);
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
      setSuccess("Invite sent.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not send this invite."));
    } finally {
      setIsSendingInvite(false);
    }
  }

  async function handlePublishSeason() {
    if (!seasonId) {
      return;
    }

    setError(null);
    setSuccess(null);
    setIsPublishing(true);
    try {
      const updatedSeason = await publishSeason(seasonId);
      setSeason(updatedSeason);
      setSettingsForm(formFromSeason(updatedSeason));
      setSetSearchQuery(setSearchLabel(updatedSeason));
      setSuccess("Season published.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not publish this season."));
    } finally {
      setIsPublishing(false);
    }
  }

  async function handleArchiveSeason() {
    if (!seasonId) {
      return;
    }

    setError(null);
    setSuccess(null);
    setIsArchiving(true);
    try {
      const updatedSeason = await archiveSeason(seasonId);
      setSeason(updatedSeason);
      setSettingsForm(formFromSeason(updatedSeason));
      setSetSearchQuery(setSearchLabel(updatedSeason));
      setSuccess("Season archived.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not archive this season."));
    } finally {
      setIsArchiving(false);
    }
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
    setSuccess("Quantity saved.");
    setPoolReloadKey((current) => current + 1);
  }

  function handlePoolQuantityError(message: string) {
    setSuccess(null);
    setError(message);
  }

  async function handleRemoveParticipant(participant: SeasonParticipant) {
    if (!seasonId) {
      return;
    }
    setError(null);
    setSuccess(null);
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
      setSuccess("Participant removed.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not remove this participant."));
    } finally {
      setRemovingParticipantId(null);
    }
  }

  async function handleApproveJoinRequest(joinRequest: SeasonJoinRequest) {
    if (!seasonId) {
      return;
    }
    setError(null);
    setSuccess(null);
    setDecidingJoinRequestId(joinRequest.id);
    try {
      await approveSeasonJoinRequest(seasonId, joinRequest.id);
      setParticipants(await loadSeasonParticipants(seasonId));
      setSeason((current) =>
        current
          ? {
              ...current,
              activeParticipantCount: current.activeParticipantCount + 1,
              pendingJoinRequestCount: Math.max(0, current.pendingJoinRequestCount - 1)
            }
          : current
      );
      setSuccess("Join request approved.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not approve this join request."));
    } finally {
      setDecidingJoinRequestId(null);
    }
  }

  async function handleDenyJoinRequest(joinRequest: SeasonJoinRequest) {
    if (!seasonId) {
      return;
    }
    setError(null);
    setSuccess(null);
    setDecidingJoinRequestId(joinRequest.id);
    try {
      await denySeasonJoinRequest(seasonId, joinRequest.id);
      setParticipants((current) =>
        current
          ? {
              ...current,
              pendingJoinRequests: current.pendingJoinRequests.filter(
                (item) => item.id !== joinRequest.id
              )
            }
          : current
      );
      setSeason((current) =>
        current
          ? {
              ...current,
              pendingJoinRequestCount: Math.max(0, current.pendingJoinRequestCount - 1)
            }
          : current
      );
      setSuccess("Join request denied.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not deny this join request."));
    } finally {
      setDecidingJoinRequestId(null);
    }
  }

  if (isLoading) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-info is-light" role="status">
          Loading season...
        </div>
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
        {season.description ? <p>{season.description}</p> : null}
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
      {success ? (
        <ToastNotification onDismiss={() => setSuccess(null)} tone="success">
          {success}
        </ToastNotification>
      ) : null}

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

      <SeasonParticipationPanel
        decidingJoinRequestId={decidingJoinRequestId}
        onApproveJoinRequest={handleApproveJoinRequest}
        onDenyJoinRequest={handleDenyJoinRequest}
        pendingInvites={participants?.pendingInvites ?? []}
        pendingJoinRequests={participants?.pendingJoinRequests ?? []}
      />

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
          value={`${formatDateValue(season.seasonStartDate)} to ${formatDateValue(
            season.seasonEndDate
          )}`}
          detail={`Weeks begin ${formatLifecyclePhase(season.weekStartDay)}.`}
        />
        <SeasonOverviewItem
          label="Playoffs"
          value={`${formatDateValue(season.playoffStartDate)} to ${formatDateValue(
            season.playoffEndDate
          )}`}
          detail={`${season.playoffSlots} single-elimination slots planned.`}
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
          detail={`Join policy: ${formatJoinPolicy(season.joinPolicy)}.`}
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
          Open Season Vault / Deck Builder
        </Link>
      </div>
    </article>
  );
}

function SeasonSummary({ season }: { season: SeasonDetail }) {
  const selectedSetLabel = season.selectedSet
    ? `${season.selectedSet.name} (${season.selectedSet.code.toUpperCase()})`
    : "Not selected";
  return (
    <article className="box psl-tool-panel">
      <div className="psl-detail-grid">
        <div>
          <p className="heading">Selected set</p>
          <p>{selectedSetLabel}</p>
        </div>
        <div>
          <p className="heading">Season</p>
          <p>
            {formatDateValue(season.seasonStartDate)} to {formatDateValue(season.seasonEndDate)}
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
            {season.pendingInviteCount} invites, {season.pendingJoinRequestCount} requests
          </p>
        </div>
        <div>
          <p className="heading">Your role</p>
          <p>{season.currentUserRole ?? "participant"}</p>
        </div>
        <div>
          <p className="heading">Join policy</p>
          <p>{formatJoinPolicy(season.joinPolicy)}</p>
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
        <p className="is-size-7">Auto-archive due {season.autoArchiveDueAt}</p>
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
                    {participant.user.displayName ?? participant.user.username}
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
        <article className="psl-card-result" key={`${ownerUserId}-${card.id}`}>
          <CardImage card={card} />
          <div>
            <h3 className="title is-6">{card.name}</h3>
            <p className="subtitle is-7">
              {card.set.name} ({card.set.code.toUpperCase()}) #{card.collectorNumber}
            </p>
            {card.typeLine ? <p>{card.typeLine}</p> : null}
            {card.oracleText ? <p className="is-size-7">{card.oracleText}</p> : null}
            <div className="tags mt-2">
              {card.manaCost ? <span className="tag is-light">{card.manaCost}</span> : null}
              {card.rarity ? <span className="tag is-info is-light">{card.rarity}</span> : null}
              {card.finishes.map((finish) => (
                <span className="tag is-success is-light" key={finish}>
                  {finish}
                </span>
              ))}
            </div>
            {canEditPool ? (
              <SelectedSetQuantityControls
                card={card}
                onError={onPoolQuantityError}
                onSaved={onPoolQuantitySaved}
                ownerUserId={ownerUserId}
                seasonId={seasonId}
              />
            ) : null}
          </div>
        </article>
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
  setSearchQuery,
  setSearchResults
}: {
  form: SeasonSettingsForm;
  isSearchingSets: boolean;
  onChange: (form: SeasonSettingsForm) => void;
  onSearchSets: () => void;
  onSelectSet: (set: SetSearchItem) => void;
  onSetSearchQueryChange: (query: string) => void;
  setSearchQuery: string;
  setSearchResults: SetSearchResponse | null;
}) {
  function update<Field extends keyof SeasonSettingsForm>(
    field: Field,
    value: SeasonSettingsForm[Field]
  ) {
    onChange({ ...form, [field]: value });
  }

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
        <div className="column">
          <label className="label" htmlFor="join-policy">
            Join policy
          </label>
          <div className="select is-fullwidth">
            <select
              id="join-policy"
              onChange={(event) => update("joinPolicy", event.target.value as SeasonJoinPolicy)}
              value={form.joinPolicy}
            >
              <option value="request_to_join">Request to join</option>
              <option value="invite_only">Invite only</option>
              <option value="open">Open</option>
            </select>
          </div>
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
            className="input"
            id="initial-pack-count"
            min={0}
            onChange={(event) => update("initialPackCount", event.target.value)}
            type="number"
            value={form.initialPackCount}
          />
        </div>
        <div className="column">
          <label className="label" htmlFor="season-pack-count">
            Season packs
          </label>
          <input
            className="input"
            id="season-pack-count"
            min={0}
            onChange={(event) => update("seasonPackCount", event.target.value)}
            type="number"
            value={form.seasonPackCount}
          />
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
          <label className="label" htmlFor="playoff-slots">
            Playoff slots
          </label>
          <input
            className="input"
            id="playoff-slots"
            min={2}
            onChange={(event) => update("playoffSlots", event.target.value)}
            type="number"
            value={form.playoffSlots}
          />
        </div>
      </div>
      <div className="columns">
        <div className="column">
          <label className="label" htmlFor="season-visibility">
            Visibility
          </label>
          <div className="select is-fullwidth">
            <select
              id="season-visibility"
              onChange={(event) => update("visibility", event.target.value as SeasonVisibility)}
              value={form.visibility}
            >
              <option value="private">Private</option>
              <option value="public">Public</option>
              <option value="unlisted">Unlisted</option>
            </select>
          </div>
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
  const [pool, setPool] = useState<CardPoolDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoadingPool, setIsLoadingPool] = useState(false);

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
  }, [currentUserId, reloadKey]);

  async function handleViewPool(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await loadPoolForOwner(selectedOwnerId);
  }

  async function loadPoolForOwner(ownerUserId: string) {
    if (!ownerUserId) {
      setError("Select a season participant first.");
      return;
    }

    setError(null);
    setIsLoadingPool(true);
    try {
      setPool(await loadCardPool({ ownerUserId, seasonId }));
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not load this card pool."));
    } finally {
      setIsLoadingPool(false);
    }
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
                    {participant.user.displayName ?? participant.user.username}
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
      <CardPoolResults pool={pool} />
    </section>
  );
}

function CardPoolResults({ pool }: { pool: CardPoolDetail | null }) {
  if (pool === null) {
    return <p className="has-text-grey">Select a season participant to view their pool.</p>;
  }

  const ownerLabel = pool.owner.displayName ?? pool.owner.username;
  if (pool.items.length === 0) {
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
      {pool.items.map((entry) => (
        <article className="psl-card-result" key={entry.id}>
          <CardPoolImage entry={entry} />
          <div>
            <h4 className="title is-6">{entry.card.name}</h4>
            <p className="subtitle is-7">
              {entry.card.set.name} ({entry.card.set.code.toUpperCase()}) #
              {entry.card.collectorNumber}
            </p>
            {entry.card.typeLine ? <p>{entry.card.typeLine}</p> : null}
            {entry.card.oracleText ? (
              <p className="is-size-7">{entry.card.oracleText}</p>
            ) : null}
            <div className="tags mt-2">
              {entry.card.manaCost ? (
                <span className="tag is-light">{entry.card.manaCost}</span>
              ) : null}
              {entry.card.rarity ? (
                <span className="tag is-info is-light">{entry.card.rarity}</span>
              ) : null}
              <span className="tag is-success is-light">
                {entry.finish} x{entry.quantity}
              </span>
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}

function CardPoolImage({ entry }: { entry: CardPoolEntry }) {
  const imageUrl = poolImageUri(entry, "small") ?? poolImageUri(entry, "normal");
  if (!imageUrl) {
    return <div className="psl-card-thumb psl-card-thumb-empty" aria-hidden="true" />;
  }

  return <img alt="" className="psl-card-thumb" loading="lazy" src={imageUrl} />;
}

function poolImageUri(entry: CardPoolEntry, key: string): string | null {
  const value = entry.card.imageUris[key];
  return typeof value === "string" ? value : null;
}

function SeasonParticipationPanel({
  decidingJoinRequestId,
  onApproveJoinRequest,
  onDenyJoinRequest,
  pendingInvites,
  pendingJoinRequests
}: {
  decidingJoinRequestId: string | null;
  onApproveJoinRequest: (joinRequest: SeasonJoinRequest) => void;
  onDenyJoinRequest: (joinRequest: SeasonJoinRequest) => void;
  pendingInvites: SeasonInvite[];
  pendingJoinRequests: SeasonJoinRequest[];
}) {
  return (
    <section className="box psl-tool-panel">
      <h2 className="title is-5">Participation requests</h2>
      {pendingInvites.length === 0 && pendingJoinRequests.length === 0 ? (
        <div className="notification is-light">No pending participation requests.</div>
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
                  {invite.invitee.displayName ?? invite.invitee.username}
                </h3>
                <p className="subtitle is-6">Invited by {invite.invitedBy.displayName ?? invite.invitedBy.username}</p>
                <p>Expires {formatDateTime(invite.expiresAt)}</p>
              </div>
              <span className="tag is-warning is-light">{invite.status}</span>
            </article>
          ))}
        </div>
      ) : null}
      {pendingJoinRequests.length > 0 ? (
        <div className="psl-result-list">
          {pendingJoinRequests.map((joinRequest) => {
            const requesterLabel =
              joinRequest.requester?.displayName ?? joinRequest.requester?.username ?? "Requester";
            const isDeciding = decidingJoinRequestId === joinRequest.id;
            return (
              <article
                aria-label={`Join request from ${requesterLabel}`}
                className="box psl-result-item"
                key={joinRequest.id}
                role="region"
              >
                <div>
                  <h3 className="title is-6">{requesterLabel}</h3>
                  {joinRequest.requestNote ? <p>{joinRequest.requestNote}</p> : null}
                </div>
                <div className="buttons">
                  {joinRequest.availableActions.includes("approve") ? (
                    <button
                      className="button is-small is-success"
                      disabled={isDeciding}
                      onClick={() => onApproveJoinRequest(joinRequest)}
                      type="button"
                    >
                      <Check aria-hidden="true" size={16} />
                      <span>Approve {requesterLabel}</span>
                    </button>
                  ) : null}
                  {joinRequest.availableActions.includes("deny") ? (
                    <button
                      className="button is-small is-danger is-light"
                      disabled={isDeciding}
                      onClick={() => onDenyJoinRequest(joinRequest)}
                      type="button"
                    >
                      <X aria-hidden="true" size={16} />
                      <span>Deny {requesterLabel}</span>
                    </button>
                  ) : null}
                </div>
              </article>
            );
          })}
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
              const participantLabel = participant.user.displayName ?? participant.user.username;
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

function CardImage({ card }: { card: CardSearchItem }) {
  const imageUrl = imageUri(card, "small") ?? imageUri(card, "normal");
  if (!imageUrl) {
    return <div className="psl-card-thumb psl-card-thumb-empty" aria-hidden="true" />;
  }

  return <img alt="" className="psl-card-thumb" loading="lazy" src={imageUrl} />;
}

function imageUri(card: CardSearchItem, key: string): string | null {
  const value = card.imageUris[key];
  return typeof value === "string" ? value : null;
}

function formFromSeason(season: SeasonDetail): SeasonSettingsForm {
  return {
    businessTimezone: season.businessTimezone,
    deckMinimumSize: String(season.deckMinimumSize),
    initialPackCount: String(season.initialPackCount),
    joinPolicy: season.joinPolicy,
    maxCopiesPerCard: season.maxCopiesPerCard === null ? "" : String(season.maxCopiesPerCard),
    participantLimit: String(season.participantLimit),
    playoffEndDate: season.playoffEndDate ?? "",
    playoffSlots: String(season.playoffSlots),
    playoffStartDate: season.playoffStartDate ?? "",
    seasonEndDate: season.seasonEndDate ?? "",
    seasonPackCount: String(season.seasonPackCount),
    seasonStartDate: season.seasonStartDate ?? "",
    selectedSetId: season.selectedSetId ?? "",
    visibility: season.visibility,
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
    businessTimezone: form.businessTimezone.trim() || "America/New_York",
    deckMinimumSize: numberField(form.deckMinimumSize, 40),
    initialPackCount: numberField(form.initialPackCount, 6, 0),
    joinPolicy: form.joinPolicy,
    maxCopiesPerCard: form.maxCopiesPerCard.trim()
      ? numberField(form.maxCopiesPerCard, 1)
      : null,
    participantLimit: numberField(form.participantLimit, 8),
    playoffEndDate: form.playoffEndDate || null,
    playoffSlots: numberField(form.playoffSlots, 4),
    playoffStartDate: form.playoffStartDate || null,
    seasonEndDate: form.seasonEndDate || null,
    seasonPackCount: numberField(form.seasonPackCount, 15, 0),
    seasonStartDate: form.seasonStartDate || null,
    selectedSetId: form.selectedSetId || null,
    visibility: form.visibility,
    weekStartDay: form.weekStartDay
  };
}

function numberField(value: string, fallback: number, min = 1): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

function formatDateTime(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleString();
}

function formatDateValue(value: string | null): string {
  return value ?? "Not set";
}

function formatJoinPolicy(value: SeasonJoinPolicy): string {
  return {
    invite_only: "Invite only",
    open: "Open",
    request_to_join: "Request to join"
  }[value];
}

function formatLifecyclePhase(value: string): string {
  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function formatPublishBlocker(value: string): string {
  return formatLifecyclePhase(value.replace(/_required$/, ""));
}
