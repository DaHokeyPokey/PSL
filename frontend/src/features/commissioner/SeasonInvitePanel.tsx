import { ChevronDown, ChevronRight, Search, Send } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  SeasonDetail,
  SeasonInvite,
  SeasonInviteCandidate,
  cancelSeasonInvite,
  searchSeasonInviteCandidates,
  sendSeasonInvite
} from "../../api/seasons";
import { formatLogTime } from "../../app/formatTime";
import { useConfirmAction } from "../../components/useConfirmAction";
import { safeSeasonError } from "../seasons/seasonErrors";

// shortcut: shows the first 100 members by name and the search box finds the rest, page on hasMore if the league outgrows that.
const INVITE_CANDIDATE_LIMIT = 100;

type ShowMessage = (message: string | null) => void;

export type SeasonInvites = ReturnType<typeof useSeasonInvites>;

// The caller owns this state, so it outlives the panel: Upcoming Seasons keeps results while a season is collapsed.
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
  const [invitingUserIds, setInvitingUserIds] = useState<Set<string>>(() => new Set());
  const [cancelingInviteIds, setCancelingInviteIds] = useState<Set<string>>(() => new Set());
  const [isSendingSelectedInvites, setIsSendingSelectedInvites] = useState(false);
  // When each pending invite expires, by invite id: from the season roster or the send response (#521).
  const [inviteExpiries, setInviteExpiries] = useState<Record<string, string>>({});
  const { confirmAction, confirmElements } = useConfirmAction();
  const rememberInviteExpiries = useCallback((invites: SeasonInvite[]) => {
    setInviteExpiries((current) => ({
      ...current,
      ...Object.fromEntries(invites.map((invite) => [invite.id, invite.expiresAt]))
    }));
  }, []);

  // Keyed on the id: a reload hands over a new season object, which must keep the search (#592).
  const seasonId = season?.id ?? null;
  // Only the latest member load or search may show its answer; a new season drops the last one's.
  const searchRequestRef = useRef(0);

  useEffect(() => {
    searchRequestRef.current += 1;
    const request = searchRequestRef.current;
    const isLatest = () => request === searchRequestRef.current;
    if (!seasonId) {
      setCandidates([]);
      setSelectedCandidateIds(new Set());
      setHasLoadedCandidates(false);
      return;
    }

    setIsSearchingMembers(true);
    setHasLoadedCandidates(false);
    void searchSeasonInviteCandidates(seasonId, { limit: INVITE_CANDIDATE_LIMIT })
      .then((response) => {
        if (!isLatest()) {
          return;
        }
        setCandidates(response.items);
        setSelectedCandidateIds(new Set());
        setError(null);
      })
      .catch((caught) => {
        if (isLatest()) {
          setError(safeSeasonError(caught, "Members could not be loaded."));
        }
      })
      .finally(() => {
        if (isLatest()) {
          setHasLoadedCandidates(true);
          setIsSearchingMembers(false);
        }
      });
  }, [seasonId, setError]);

  const selectedInviteCount = candidates.filter(
    (candidate) => selectedCandidateIds.has(candidate.userId) && candidate.canInvite
  ).length;

  function reset() {
    setSearchQuery("");
    setCandidates([]);
    setSelectedCandidateIds(new Set());
    setCancelingInviteIds(new Set());
    setHasLoadedCandidates(false);
  }

  async function handleSearchMembers() {
    if (!season) {
      return;
    }
    searchRequestRef.current += 1;
    const request = searchRequestRef.current;
    const isLatest = () => request === searchRequestRef.current;
    setIsSearchingMembers(true);
    setHasLoadedCandidates(false);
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
    } catch (caught) {
      if (isLatest()) {
        setError(safeSeasonError(caught, "Members could not be searched."));
      }
    } finally {
      if (isLatest()) {
        setHasLoadedCandidates(true);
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
    const countLabel = `${selectedCandidates.length} ${selectedCandidates.length === 1 ? "invite" : "invites"}`;
    setError(null);
    setNotice(null);
    confirmAction({
      confirmLabel: `Send ${countLabel}`,
      message: `Send ${countLabel}?`,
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
    rememberInviteExpiries,
    reset,
    searchQuery,
    selectedCandidateIds,
    selectedInviteCount,
    sendSelectedInvites,
    setSearchQuery,
    toggleCandidateSelection
  };
}

export function SeasonInvitePanel({ invites, seasonId }: { invites: SeasonInvites; seasonId: string }) {
  const [isMembersCollapsed, setIsMembersCollapsed] = useState(true);
  const {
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
    searchQuery,
    selectedCandidateIds,
    selectedInviteCount,
    sendSelectedInvites,
    setSearchQuery,
    toggleCandidateSelection
  } = invites;

  return (
    <section className="psl-upcoming-invite-section" aria-label="Member invite search">
      {confirmElements}
      <div className="psl-upcoming-section-heading">
        <div className="psl-upcoming-collapsible-heading">
          <button
            aria-controls={`upcoming-member-details-${seasonId}`}
            aria-expanded={!isMembersCollapsed}
            aria-label={isMembersCollapsed ? "Expand members" : "Collapse members"}
            className="button psl-vault-action-button psl-button-icon psl-upcoming-collapse-button"
            onClick={() => setIsMembersCollapsed((current) => !current)}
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
            onClick={sendSelectedInvites}
            type="button"
          >
            <Send aria-hidden="true" size={16} />
            <span>Send selected invites</span>
          </button>
        ) : null}
      </div>
      {!isMembersCollapsed ? (
        <div className="psl-upcoming-member-details" id={`upcoming-member-details-${seasonId}`}>
          {/* A form, so Enter in the box searches too (#725). */}
          <form
            className="psl-upcoming-member-search"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSearchMembers();
            }}
          >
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
              type="submit"
            >
              <Search aria-hidden="true" size={16} />
              <span>Search members</span>
            </button>
          </form>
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
                  expiresAt={candidate.inviteId ? inviteExpiries[candidate.inviteId] : undefined}
                  isCanceling={candidate.inviteId ? cancelingInviteIds.has(candidate.inviteId) : false}
                  isInviting={invitingUserIds.has(candidate.userId)}
                  onCancel={() => cancelCandidateInvite(candidate)}
                  onInvite={() => inviteCandidate(candidate)}
                />
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function InviteCandidateAction({
  candidate,
  expiresAt,
  isCanceling,
  isInviting,
  onCancel,
  onInvite
}: {
  candidate: SeasonInviteCandidate;
  expiresAt?: string;
  isCanceling: boolean;
  isInviting: boolean;
  onCancel: () => void;
  onInvite: () => void;
}) {
  if (candidate.inviteStatus === "pending") {
    return (
      <div className="psl-upcoming-invite-action-group">
        {expiresAt ? <span className="psl-upcoming-invite-status">Expires {formatLogTime(expiresAt)}</span> : null}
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
      </div>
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

function batchInviteMessage(sentCount: number, failedCount: number): string {
  const sentWord = sentCount === 1 ? "invite" : "invites";
  if (failedCount === 0) {
    return `${sentCount} ${sentWord} sent.`;
  }
  return `${sentCount} ${sentWord} sent. ${failedCount} failed.`;
}
