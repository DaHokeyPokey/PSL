import { MailPlus, RotateCcw, Search, Trash2 } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { useParams } from "react-router-dom";

import { CardSearchItem, CardSearchResponse, searchSelectedSetCards } from "../../api/cards";
import {
  LeagueDetail,
  LeagueInvite,
  LeagueMember,
  LeagueMembersResponse,
  cancelLeagueInvite,
  loadLeague,
  loadLeagueMembers,
  removeLeagueMember,
  resendLeagueInvite,
  sendLeagueInvite,
  updateLeagueSettings
} from "../../api/leagues";
import { useAuthSession } from "../../app/AuthSessionContext";
import { CardPoolPanel, SelectedSetQuantityControls } from "../vault/CardPoolPanel";
import {
  LeagueCreateForm,
  LeagueSettingsFields,
  leagueFormFromDetail,
  safeLeagueError,
  toSettingsPayload
} from "./LeagueCreatePage";

export function LeagueDetailPage() {
  const { leagueId } = useParams();
  const session = useAuthSession();
  const [league, setLeague] = useState<LeagueDetail | null>(null);
  const [settingsForm, setSettingsForm] = useState<LeagueCreateForm | null>(null);
  const [members, setMembers] = useState<LeagueMembersResponse | null>(null);
  const [selectedSetQuery, setSelectedSetQuery] = useState("");
  const [selectedSetResults, setSelectedSetResults] = useState<CardSearchResponse | null>(null);
  const [poolReloadKey, setPoolReloadKey] = useState(0);
  const [inviteeUserId, setInviteeUserId] = useState("");
  const [sentInvites, setSentInvites] = useState<LeagueInvite[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isSearchingSelectedSet, setIsSearchingSelectedSet] = useState(false);
  const [isSendingInvite, setIsSendingInvite] = useState(false);

  const isAdmin = session.status === "authenticated" && session.user.roles.includes("admin");
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const canManage = isAdmin || league?.currentUserRole === "commissioner";
  const canEditOwnPool = Boolean(currentUserId && league?.userIsMember);

  useEffect(() => {
    if (!leagueId) {
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    void loadLeague(leagueId)
      .then(async (loadedLeague) => {
        const loadedMembers = await loadLeagueMembers(leagueId);
        if (isMounted) {
          setLeague(loadedLeague);
          setSettingsForm(leagueFormFromDetail(loadedLeague));
          setMembers(loadedMembers);
          setSelectedSetResults(null);
          setError(null);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeLeagueError(caught, "We could not load this league."));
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
  }, [leagueId]);

  async function handleSaveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!leagueId || !league || !settingsForm) {
      return;
    }

    setError(null);
    setSuccess(null);
    setIsSavingSettings(true);
    try {
      const updatedLeague = await updateLeagueSettings(
        leagueId,
        toSettingsPayload(settingsForm, league.selectedSetId)
      );
      setLeague(updatedLeague);
      setSettingsForm(leagueFormFromDetail(updatedLeague));
      setSuccess("League settings saved.");
    } catch (caught) {
      setError(safeLeagueError(caught, "We could not save league settings."));
    } finally {
      setIsSavingSettings(false);
    }
  }

  async function handleSendInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!leagueId) {
      return;
    }

    setError(null);
    setSuccess(null);
    setIsSendingInvite(true);
    try {
      const invite = await sendLeagueInvite(leagueId, inviteeUserId);
      setSentInvites((current) => [invite, ...current.filter((item) => item.id !== invite.id)]);
      setInviteeUserId("");
      setSuccess("Invite sent.");
    } catch (caught) {
      setError(safeLeagueError(caught, "We could not send this invite."));
    } finally {
      setIsSendingInvite(false);
    }
  }

  async function handleSelectedSetSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await loadSelectedSetCards(selectedSetQuery);
  }

  async function handleBrowseSelectedSet() {
    await loadSelectedSetCards("");
  }

  async function loadSelectedSetCards(query: string) {
    if (!leagueId) {
      return;
    }

    setError(null);
    setIsSearchingSelectedSet(true);
    try {
      setSelectedSetResults(
        await searchSelectedSetCards({
          leagueId,
          query
        })
      );
    } catch (caught) {
      setError(safeLeagueError(caught, "We could not load selected-set cards."));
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

  async function handleResendInvite(inviteId: string) {
    if (!leagueId) {
      return;
    }
    setError(null);
    try {
      const invite = await resendLeagueInvite(leagueId, inviteId);
      setSentInvites((current) =>
        current.map((item) => (item.id === invite.id ? invite : item))
      );
      setSuccess("Invite resent.");
    } catch (caught) {
      setError(safeLeagueError(caught, "We could not resend this invite."));
    }
  }

  async function handleCancelInvite(inviteId: string) {
    if (!leagueId) {
      return;
    }
    setError(null);
    try {
      const invite = await cancelLeagueInvite(leagueId, inviteId);
      setSentInvites((current) =>
        current.map((item) => (item.id === invite.id ? invite : item))
      );
      setSuccess("Invite canceled.");
    } catch (caught) {
      setError(safeLeagueError(caught, "We could not cancel this invite."));
    }
  }

  async function handleRemoveMember(member: LeagueMember) {
    if (!leagueId) {
      return;
    }
    setError(null);
    try {
      await removeLeagueMember(leagueId, member.user.id);
      setMembers((current) =>
        current
          ? { ...current, items: current.items.filter((item) => item.id !== member.id) }
          : current
      );
      setSuccess("Member removed.");
    } catch (caught) {
      setError(safeLeagueError(caught, "We could not remove this member."));
    }
  }

  if (isLoading) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-info is-light" role="status">
          Loading league...
        </div>
      </section>
    );
  }

  if (!league || !settingsForm) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-warning is-light">
          {error ?? "We could not load this league."}
        </div>
      </section>
    );
  }

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">League</p>
        <h1>{league.name}</h1>
        {league.description ? <p>{league.description}</p> : null}
      </div>

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      {success ? (
        <div className="notification is-success is-light" role="status">
          {success}
        </div>
      ) : null}

      <LeagueSummary league={league} />

      <SelectedSetBrowser
        canEditPool={canEditOwnPool}
        isSearching={isSearchingSelectedSet}
        league={league}
        onPoolQuantityError={handlePoolQuantityError}
        onPoolQuantitySaved={handlePoolQuantitySaved}
        onBrowse={handleBrowseSelectedSet}
        onQueryChange={setSelectedSetQuery}
        onSearch={handleSelectedSetSearch}
        query={selectedSetQuery}
        results={selectedSetResults}
      />

      <CardPoolPanel
        currentUserId={currentUserId}
        leagueId={league.id}
        members={members?.items ?? []}
        reloadKey={poolReloadKey}
      />

      {canManage ? (
        <>
          <form className="box psl-tool-panel" onSubmit={handleSaveSettings}>
            <h2 className="title is-5">Settings</h2>
            <LeagueSettingsFields form={settingsForm} onChange={setSettingsForm} />
            <button className="button is-primary" disabled={isSavingSettings} type="submit">
              {isSavingSettings ? "Saving settings" : "Save settings"}
            </button>
          </form>

          <form className="box psl-tool-panel" onSubmit={handleSendInvite}>
            <h2 className="title is-5">Invite member</h2>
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

          <SentInvites
            invites={sentInvites}
            onCancel={handleCancelInvite}
            onResend={handleResendInvite}
          />
        </>
      ) : null}

      <LeagueMembers members={members?.items ?? []} canManage={canManage} onRemove={handleRemoveMember} />
    </section>
  );
}

function LeagueSummary({ league }: { league: LeagueDetail }) {
  return (
    <article className="box psl-tool-panel">
      <div className="psl-detail-grid">
        <div>
          <p className="heading">Selected set</p>
          <p>
            {league.selectedSet.name} ({league.selectedSet.code.toUpperCase()})
          </p>
        </div>
        <div>
          <p className="heading">Season</p>
          <p>
            {league.seasonStartDate} to {league.seasonEndDate}
          </p>
        </div>
        <div>
          <p className="heading">Members</p>
          <p>
            {league.activeMemberCount}/{league.leagueSizeLimit} active,{" "}
            {league.pendingInviteCount} pending
          </p>
        </div>
        <div>
          <p className="heading">Your role</p>
          <p>{league.currentUserRole ?? "member"}</p>
        </div>
      </div>
    </article>
  );
}

function SelectedSetBrowser({
  canEditPool,
  isSearching,
  league,
  onBrowse,
  onPoolQuantityError,
  onPoolQuantitySaved,
  onQueryChange,
  onSearch,
  query,
  results
}: {
  canEditPool: boolean;
  isSearching: boolean;
  league: LeagueDetail;
  onBrowse: () => void;
  onPoolQuantityError: (message: string) => void;
  onPoolQuantitySaved: () => void;
  onQueryChange: (query: string) => void;
  onSearch: (event: FormEvent<HTMLFormElement>) => void;
  query: string;
  results: CardSearchResponse | null;
}) {
  return (
    <section className="box psl-tool-panel" aria-labelledby="selected-set-browser-heading">
      <div className="psl-section-header">
        <div>
          <h2 className="title is-5" id="selected-set-browser-heading">
            Selected set
          </h2>
          <p className="subtitle is-6">
            {league.selectedSet.name} ({league.selectedSet.code.toUpperCase()})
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

      <SelectedSetResults
        canEditPool={canEditPool}
        leagueId={league.id}
        onPoolQuantityError={onPoolQuantityError}
        onPoolQuantitySaved={onPoolQuantitySaved}
        results={results}
      />
    </section>
  );
}

function SelectedSetResults({
  canEditPool,
  leagueId,
  onPoolQuantityError,
  onPoolQuantitySaved,
  results
}: {
  canEditPool: boolean;
  leagueId: string;
  onPoolQuantityError: (message: string) => void;
  onPoolQuantitySaved: () => void;
  results: CardSearchResponse | null;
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
        <article className="psl-card-result" key={card.id}>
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
                leagueId={leagueId}
                onError={onPoolQuantityError}
                onSaved={onPoolQuantitySaved}
              />
            ) : null}
          </div>
        </article>
      ))}
    </div>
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

function SentInvites({
  invites,
  onCancel,
  onResend
}: {
  invites: LeagueInvite[];
  onCancel: (inviteId: string) => void;
  onResend: (inviteId: string) => void;
}) {
  if (invites.length === 0) {
    return null;
  }

  return (
    <div className="psl-result-list">
      {invites.map((invite) => (
        <article
          aria-label="Sent invite"
          className="box psl-result-item"
          key={invite.id}
          role="region"
        >
          <div>
            <h2 className="title is-5">{invite.invitee.displayName ?? invite.invitee.username}</h2>
            <p className="subtitle is-6">Status: {invite.status}</p>
            <p>Expires {formatDateTime(invite.expiresAt)}</p>
          </div>
          {invite.status === "pending" ? (
            <div className="psl-action-column">
              <button className="button is-small is-light" onClick={() => onResend(invite.id)} type="button">
                <RotateCcw aria-hidden="true" size={16} />
                <span>Resend invite</span>
              </button>
              <button className="button is-small is-danger is-light" onClick={() => onCancel(invite.id)} type="button">
                <Trash2 aria-hidden="true" size={16} />
                <span>Cancel invite</span>
              </button>
            </div>
          ) : null}
        </article>
      ))}
    </div>
  );
}

function LeagueMembers({
  canManage,
  members,
  onRemove
}: {
  canManage: boolean;
  members: LeagueMember[];
  onRemove: (member: LeagueMember) => void;
}) {
  if (members.length === 0) {
    return <div className="notification is-light">No active league members found.</div>;
  }

  return (
    <section className="box psl-tool-panel">
      <h2 className="title is-5">Members</h2>
      <div className="table-container">
        <table className="table is-fullwidth">
          <thead>
            <tr>
              <th>User</th>
              <th>Role</th>
              <th>Status</th>
              {canManage ? <th>Actions</th> : null}
            </tr>
          </thead>
          <tbody>
            {members.map((member) => (
              <tr key={member.id}>
                <td>{member.user.displayName ?? member.user.username}</td>
                <td>{member.role}</td>
                <td>{member.status}</td>
                {canManage ? (
                  <td>
                    {member.role === "commissioner" ? null : (
                      <button
                        className="button is-small is-danger is-light"
                        onClick={() => onRemove(member)}
                        type="button"
                      >
                        Remove {member.user.displayName ?? member.user.username}
                      </button>
                    )}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function formatDateTime(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleString();
}
