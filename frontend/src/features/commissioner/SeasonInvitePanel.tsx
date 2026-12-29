import { useCallback, useEffect, useRef, useState } from "react";

import {
  SeasonDetail,
  SeasonInvite,
  SeasonInviteCandidate,
  SeasonParticipant,
  SeasonParticipantsResponse,
  cancelSeasonInvite,
  searchSeasonInviteCandidates,
  sendSeasonInvite
} from "../../api/seasons";
import { useAuthSession } from "../../app/AuthSessionContext";
import { countLabel } from "../../app/formatCount";
import { formatMatchTime } from "../../app/formatTime";
import { LoadError } from "../../components/LoadError";
import { useConfirmAction } from "../../components/useConfirmAction";
import { PlayerPicture } from "../seasons/PlayerPicture";
import { safeSeasonError } from "../seasons/seasonErrors";

// shortcut: shows the first 100 members by name and the search box finds the rest, page on hasMore if the league outgrows that.
const INVITE_CANDIDATE_LIMIT = 100;

type ShowMessage = (message: string | null) => void;

export type SeasonInvites = ReturnType<typeof useSeasonInvites>;

// The caller owns this state, so it outlives the panel.
// onInvitesChanged: told the season after each invite sent or canceled, so the page can reload the counts it shows (#725).
export function useSeasonInvites(
  season: SeasonDetail | null,
  setNotice: ShowMessage,
  setError: ShowMessage,
  onInvitesChanged?: (seasonId: string) => void
) {
  const [searchQuery, setSearchQuery] = useState("");
  const [candidates, setCandidates] = useState<SeasonInviteCandidate[]>([]);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<Set<string>>(() => new Set());
  const [isSearchingMembers, setIsSearchingMembers] = useState(false);
  const [hasLoadedCandidates, setHasLoadedCandidates] = useState(false);
  // A failed load stays in the panel with Try again, which bumps the key to load again (#722).
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const [invitingUserIds, setInvitingUserIds] = useState<Set<string>>(() => new Set());
  const [cancelingInviteIds, setCancelingInviteIds] = useState<Set<string>>(() => new Set());
  const [isSendingSelectedInvites, setIsSendingSelectedInvites] = useState(false);
  // When each pending invite expires, by invite id: from the season roster or the send response (#521).
  const [inviteExpiries, setInviteExpiries] = useState<Record<string, string>>({});
  // The season's members, for their pictures: a candidate has only a username.
  const [rosterUsers, setRosterUsers] = useState<Record<string, SeasonParticipant["user"]>>({});
  const { confirmAction, confirmElements } = useConfirmAction({ hasQuietCancel: true });
  const rememberInviteExpiries = useCallback((invites: SeasonInvite[]) => {
    setInviteExpiries((current) => ({
      ...current,
      ...Object.fromEntries(invites.map((invite) => [invite.id, invite.expiresAt]))
    }));
  }, []);
  const rememberRoster = useCallback(
    ({ items, pendingInvites }: Pick<SeasonParticipantsResponse, "items" | "pendingInvites">) => {
      rememberInviteExpiries(pendingInvites);
      setRosterUsers((current) => ({ ...current, ...Object.fromEntries(items.map(({ user }) => [user.id, user])) }));
    },
    [rememberInviteExpiries]
  );

  // Keyed on the id: a reload hands over a new season object, which must keep the search (#592).
  const seasonId = season?.id ?? null;
  // Only the latest member load or search may show its answer; a new season drops the last one's.
  const searchRequestRef = useRef(0);

  useEffect(() => {
    searchRequestRef.current += 1;
    const request = searchRequestRef.current;
    const isLatest = () => request === searchRequestRef.current;
    setSearchQuery("");
    setCandidates([]);
    setSelectedCandidateIds(new Set());
    setHasLoadedCandidates(false);
    setLoadError(null);
    if (!seasonId) {
      return;
    }

    setIsSearchingMembers(true);
    void searchSeasonInviteCandidates(seasonId, { limit: INVITE_CANDIDATE_LIMIT })
      .then((response) => {
        if (!isLatest()) {
          return;
        }
        setCandidates(response.items);
        setHasLoadedCandidates(true);
      })
      .catch((caught) => {
        if (isLatest()) {
          setLoadError(safeSeasonError(caught, "The members couldn't be loaded."));
        }
      })
      .finally(() => {
        if (isLatest()) {
          setIsSearchingMembers(false);
        }
      });
  }, [loadKey, seasonId]);

  const selectedInviteCount = candidates.filter(
    (candidate) => selectedCandidateIds.has(candidate.userId) && candidate.canInvite
  ).length;

  async function handleSearchMembers() {
    if (!season) {
      return;
    }
    searchRequestRef.current += 1;
    const request = searchRequestRef.current;
    const isLatest = () => request === searchRequestRef.current;
    setIsSearchingMembers(true);
    setError(null);
    setNotice(null);
    try {
      const response = await searchSeasonInviteCandidates(season.id, {
        query: searchQuery,
        limit: INVITE_CANDIDATE_LIMIT
      });
      if (!isLatest()) {
        return;
      }
      setCandidates(response.items);
      setSelectedCandidateIds(new Set());
      setHasLoadedCandidates(true);
      setLoadError(null);
    } catch (caught) {
      if (isLatest()) {
        setError(safeSeasonError(caught, "Members could not be searched."));
      }
    } finally {
      if (isLatest()) {
        setIsSearchingMembers(false);
      }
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

  // Invite, Invite again, Send selected and Cancel invite confirm first; a refused one keeps the step open (#361).
  function inviteCandidate(candidate: SeasonInviteCandidate) {
    if (!season || !candidate.canInvite) {
      return;
    }
    const seasonId = season.id;
    setError(null);
    setNotice(null);
    confirmAction({
      confirmLabel: "Send invite",
      message: `Send a season invite to ${candidate.username}?`,
      run: () => sendCandidateInvite(seasonId, candidate),
      success: `Invite sent to ${candidate.username}.`,
      title: "Send invite"
    });
  }

  async function sendCandidateInvite(seasonId: string, candidate: SeasonInviteCandidate) {
    setInvitingUserIds((current) => new Set(current).add(candidate.userId));
    try {
      const invite = await sendSeasonInvite(seasonId, candidate.userId);
      rememberInviteExpiries([invite]);
      markCandidatePending(candidate.userId, invite.id);
      onInvitesChanged?.(seasonId);
    } catch (caught) {
      throw new Error(safeSeasonError(caught, `Invite could not be sent to ${candidate.username}.`));
    } finally {
      setInvitingUserIds((current) => {
        const next = new Set(current);
        next.delete(candidate.userId);
        return next;
      });
    }
  }

  function sendSelectedInvites() {
    if (!season) {
      return;
    }
    const seasonId = season.id;
    const selectedCandidates = candidates.filter(
      (candidate) => selectedCandidateIds.has(candidate.userId) && candidate.canInvite
    );
    if (selectedCandidates.length === 0) {
      return;
    }
    const inviteCount = countLabel(selectedCandidates.length, "invite");
    setError(null);
    setNotice(null);
    confirmAction({
      confirmLabel: `Send ${inviteCount}`,
      message: `Send ${inviteCount}?`,
      run: () => sendInvites(seasonId, selectedCandidates),
      title: "Send selected invites"
    });
  }

  async function sendInvites(seasonId: string, selectedCandidates: SeasonInviteCandidate[]) {
    setIsSendingSelectedInvites(true);
    let sentCount = 0;
    let failedCount = 0;
    for (const candidate of selectedCandidates) {
      try {
        const invite = await sendSeasonInvite(seasonId, candidate.userId);
        sentCount += 1;
        rememberInviteExpiries([invite]);
        markCandidatePending(candidate.userId, invite.id);
      } catch (caught) {
        void caught;
        failedCount += 1;
      }
    }
    setIsSendingSelectedInvites(false);
    setSelectedCandidateIds(new Set());
    if (sentCount > 0) {
      onInvitesChanged?.(seasonId);
    }
    if (sentCount === 0) {
      throw new Error(batchInviteMessage(sentCount, failedCount));
    }
    return batchInviteMessage(sentCount, failedCount);
  }

  function cancelCandidateInvite(candidate: SeasonInviteCandidate) {
    if (!season || candidate.inviteStatus !== "pending" || !candidate.inviteId) {
      return;
    }
    const seasonId = season.id;
    const inviteId = candidate.inviteId;
    setError(null);
    setNotice(null);
    confirmAction({
      confirmLabel: "Cancel invite",
      danger: true,
      message: `Cancel the invite to ${candidate.username}?`,
      run: () => cancelInvite(seasonId, inviteId, candidate),
      success: `Invite canceled for ${candidate.username}.`,
      title: "Cancel invite"
    });
  }

  async function cancelInvite(seasonId: string, inviteId: string, candidate: SeasonInviteCandidate) {
    setCancelingInviteIds((current) => new Set(current).add(inviteId));
    try {
      await cancelSeasonInvite(seasonId, inviteId);
      markCandidateInviteable(candidate.userId);
      onInvitesChanged?.(seasonId);
    } catch (caught) {
      throw new Error(safeSeasonError(caught, `Invite could not be canceled for ${candidate.username}.`));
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

  return {
    cancelCandidateInvite,
    cancelingInviteIds,
    confirmElements,
    candidates,
    handleSearchMembers,
    hasLoadedCandidates,
    inviteCandidate,
    inviteExpiries,
    invitingUserIds,
    isSearchingMembers,
    isSendingSelectedInvites,
    loadError,
    rememberRoster,
    retryLoad: () => setLoadKey((key) => key + 1),
    rosterUsers,
    searchQuery,
    selectedCandidateIds,
    selectedInviteCount,
    sendSelectedInvites,
    setSearchQuery,
    toggleCandidateSelection
  };
}

// The Members panel: an open row of Upcoming Seasons, and the Dashboard while no schedule is published.
export function SeasonInvitePanel({
  className,
  heading: Heading = "h3",
  invites,
  season
}: {
  className: string;
  heading?: "h3" | "h4";
  invites: SeasonInvites;
  season: SeasonDetail;
}) {
  const session = useAuthSession();
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const { candidates, isSearchingMembers, loadError, selectedInviteCount } = invites;

  return (
    <section aria-labelledby="season-members-heading" className={className}>
      {invites.confirmElements}
      <div className="psl-season-panel-head">
        <Heading className="psl-season-panel-title" id="season-members-heading">
          Members
        </Heading>
        <p className="psl-season-panel-note">{`${season.activeParticipantCount} of ${season.participantLimit}`}</p>
        <button
          className="button is-small is-primary psl-season-panel-action"
          disabled={invites.isSendingSelectedInvites || selectedInviteCount === 0}
          onClick={invites.sendSelectedInvites}
          type="button"
        >
          {selectedInviteCount === 0 ? "Send invites" : `Send ${countLabel(selectedInviteCount, "invite")}`}
        </button>
      </div>
      {/* A form, so Enter in the box searches too (#725). */}
      <form
        className="psl-commissioner-search is-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          void invites.handleSearchMembers();
        }}
      >
        <input
          aria-label="Search members"
          className="input"
          onChange={(event) => invites.setSearchQuery(event.target.value)}
          placeholder="Search members"
          type="search"
          value={invites.searchQuery}
        />
        <button className="button is-small" disabled={isSearchingMembers} type="submit">
          Search
        </button>
      </form>
      {loadError ? (
        <LoadError message={loadError} onRetry={invites.retryLoad} />
      ) : !invites.hasLoadedCandidates ? (
        <p className="psl-commissioner-state" role="status">
          Loading members…
        </p>
      ) : candidates.length === 0 && !isSearchingMembers ? (
        <p className="psl-commissioner-state">No member results.</p>
      ) : (
        <ul className="psl-commissioner-rows psl-commissioner-invites">
          {candidates.map((candidate) => (
            <InviteCandidateRow
              candidate={candidate}
              invites={invites}
              isViewer={candidate.userId === currentUserId}
              key={candidate.userId}
              season={season}
            />
          ))}
        </ul>
      )}
      {candidates.length >= INVITE_CANDIDATE_LIMIT ? (
        <p className="psl-season-panel-foot">{`The first ${INVITE_CANDIDATE_LIMIT} members show; search to narrow.`}</p>
      ) : null}
    </section>
  );
}

function InviteCandidateRow({
  candidate,
  invites,
  isViewer,
  season
}: {
  candidate: SeasonInviteCandidate;
  invites: SeasonInvites;
  isViewer: boolean;
  season: SeasonDetail;
}) {
  const { inviteId, inviteStatus, userId, username } = candidate;
  const isInviting = invites.invitingUserIds.has(userId);
  const isCanceling = inviteId !== null && invites.cancelingInviteIds.has(inviteId);
  const expiresAt = inviteStatus === "pending" && inviteId ? invites.inviteExpiries[inviteId] : undefined;
  const inviteLabel = inviteStatus === "declined" ? "Invite again" : "Invite";
  let detail: string | null = expiresAt ? `Expires ${formatMatchTime(expiresAt)}` : null;
  if (isViewer && inviteStatus === "accepted") {
    detail = season.currentUserRole === "commissioner" ? "You · commissioner and member" : "You · member";
  }

  return (
    <li className="psl-commissioner-invite">
      <input
        aria-label={`Select ${username}`}
        checked={invites.selectedCandidateIds.has(userId)}
        className="psl-checkbox"
        disabled={!candidate.canInvite || isInviting}
        onChange={() => invites.toggleCandidateSelection(candidate)}
        type="checkbox"
      />
      <PlayerPicture player={invites.rosterUsers[userId] ?? { avatarUrl: null, displayName: null, username }} />
      <div>
        <b>{username}</b>
        {detail ? <small>{detail}</small> : null}
      </div>
      <div className="psl-commissioner-invite-state">
        {inviteStatus === "accepted" ? (
          <span className="psl-season-status is-done">{isViewer ? "Joined" : "Invite accepted"}</span>
        ) : null}
        {inviteStatus === "pending" ? (
          <>
            <span className="psl-season-status is-wait">Invite sent</span>
            <button
              aria-label={`Cancel invite ${username}`}
              className="button is-small is-danger is-outlined"
              disabled={isCanceling || !inviteId}
              onClick={() => invites.cancelCandidateInvite(candidate)}
              type="button"
            >
              {isCanceling ? "Canceling" : "Cancel invite"}
            </button>
          </>
        ) : null}
        {inviteStatus === "declined" ? <span className="psl-season-status">Invite declined</span> : null}
        {inviteStatus === "inviteable" || (inviteStatus === "declined" && candidate.canInvite) ? (
          <button
            aria-label={`${inviteLabel} ${username}`}
            className="button is-small"
            disabled={isInviting || !candidate.canInvite}
            onClick={() => invites.inviteCandidate(candidate)}
            type="button"
          >
            {isInviting ? "Sending" : inviteLabel}
          </button>
        ) : null}
      </div>
    </li>
  );
}

function batchInviteMessage(sentCount: number, failedCount: number): string {
  const sent = `${countLabel(sentCount, "invite")} sent.`;
  return failedCount === 0 ? sent : `${sent} ${failedCount} failed.`;
}
