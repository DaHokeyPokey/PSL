import { MailPlus, RotateCcw, Trash2 } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { useParams } from "react-router-dom";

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
  const [inviteeUserId, setInviteeUserId] = useState("");
  const [sentInvites, setSentInvites] = useState<LeagueInvite[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isSendingInvite, setIsSendingInvite] = useState(false);

  const isAdmin = session.status === "authenticated" && session.user.roles.includes("admin");
  const canManage = isAdmin || league?.currentUserRole === "commissioner";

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
