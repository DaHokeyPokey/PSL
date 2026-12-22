import { CheckCircle, CircleCheck, CircleX, Lock, Undo2, User, XCircle } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  acceptSeasonInvite,
  declineSeasonInvite,
  lookupSeasonInvite,
  type SeasonInviteLookup
} from "../../api/seasons";
import { formatLocalDate } from "../../app/formatTime";
import { useAuthSessionActions } from "../../app/AuthSessionContext";
import { LoadError } from "../../components/LoadError";
import { useConfirmAction } from "../../components/useConfirmAction";
import { AuthResultCard } from "../auth/AuthResultCard";
import { isLinkRefused } from "../auth/authForm";
import { safeSeasonError } from "./seasonErrors";

// What the page shows for its link (#754): a message, the invite as the lookup found it, or an answer's outcome. A
// lookup that failed for another reason than a dead link offers Try again (#843), and remembers an Accept whose answer
// it couldn't confirm (AID-790).
type InviteView =
  | { kind: "loading" }
  | { kind: "message"; message: string }
  | { kind: "loadError"; message: string; unconfirmedAccept?: boolean }
  | { kind: "invite"; invite: SeasonInviteLookup | null; toldCommissioners?: boolean }
  | { kind: "accepted"; seasonId: string; seasonName: string }
  | { kind: "declined" };

const INCOMPLETE_LINK = "This invite link is incomplete. Open it again from your email.";
// The server's limit on an invite token (SeasonInviteTokenRequest).
const MAX_INVITE_TOKEN_LENGTH = 512;

export function SeasonInvitePage() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { refreshMenuProfile, signOut } = useAuthSessionActions();
  const initialToken = useMemo(
    () =>
      new URLSearchParams(location.hash.slice(1)).get("token")?.trim() ??
      searchParams.get("token")?.trim() ??
      "",
    [location.hash, searchParams],
  );
  const [token] = useState(initialToken);
  const [view, setView] = useState<InviteView>(() =>
    token.length > MAX_INVITE_TOKEN_LENGTH ? { kind: "message", message: INCOMPLETE_LINK } : { kind: "loading" }
  );
  const { confirmAction, confirmElements } = useConfirmAction();

  useEffect(() => {
    if (!location.hash && !searchParams.has("token")) {
      return;
    }

    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.delete("token");
    const nextSearch = nextSearchParams.toString();
    navigate(`${location.pathname}${nextSearch ? `?${nextSearch}` : ""}`, { replace: true });
  }, [location.hash, location.pathname, navigate, searchParams]);

  useEffect(() => {
    if (!token || token.length > MAX_INVITE_TOKEN_LENGTH) {
      return;
    }
    let isCurrent = true;
    void lookUpInvite(token).then((next) => {
      if (isCurrent) {
        setView(next);
      }
    });
    return () => {
      isCurrent = false;
    };
  }, [token]);

  // Try again only looks the invite up; answering again waits for a lookup that says it can be answered (#843).
  function retryLookup(unconfirmedAccept: boolean) {
    setView({ kind: "loading" });
    void lookUpInvite(token).then((next) => {
      if (next.kind === "loadError") {
        setView({ ...next, unconfirmedAccept });
        return;
      }
      // An Accept whose answer was lost may have joined the season after all.
      if (unconfirmedAccept && next.kind === "invite" && next.invite?.status === "accepted") {
        refreshMenuProfile();
      }
      setView(next);
    });
  }

  // A refused answer shows the invite as it is now, or why it can't be shown; one that can still be answered keeps the
  // server's reason in the confirm step. Either way the step closes unless the answers stay (#843).
  async function showRefusal(caught: unknown, fallback: string, answer: "accept" | "decline"): Promise<void> {
    const next = await lookUpInvite(token);
    if (next.kind === "loadError") {
      setView({ ...next, unconfirmedAccept: answer === "accept" });
      return;
    }
    if (next.kind !== "invite") {
      setView(next);
      return;
    }
    if (next.invite && isAnswerable(next.invite)) {
      throw new Error(linkProblem(caught, fallback));
    }
    // An Accept whose answer was lost may have joined the season after all.
    if (answer === "accept" && next.invite?.status === "accepted") {
      refreshMenuProfile();
    }
    // A full season's refusal told its commissioners (#754).
    setView({ ...next, toldCommissioners: caught instanceof ApiClientError && caught.code === "season_capacity_full" });
  }

  // Accept and Decline confirm first; the outcome replaces the page (#361, #754).
  function handleAccept(invite: SeasonInviteLookup) {
    confirmAction({
      confirmLabel: "Accept invite",
      message: "Accept this season invite?",
      run: async () => {
        try {
          const accepted = await acceptSeasonInvite(token);
          refreshMenuProfile();
          setView({ kind: "accepted", seasonId: accepted.seasonId, seasonName: invite.season.name });
        } catch (caught) {
          await showRefusal(caught, "We could not accept this invite.", "accept");
        }
        return null;
      },
      title: "Accept invite"
    });
  }

  function handleDecline() {
    confirmAction({
      confirmLabel: "Decline invite",
      danger: true,
      message: "Decline this season invite?",
      run: async () => {
        try {
          await declineSeasonInvite(token);
          setView({ kind: "declined" });
        } catch (caught) {
          await showRefusal(caught, "We could not decline this invite.", "decline");
        }
        return null;
      },
      title: "Decline invite"
    });
  }

  const outcome = token ? outcomeCard(view, signOut) : null;
  const answerable = view.kind === "invite" && view.invite && isAnswerable(view.invite) ? view.invite : null;
  if (outcome) {
    return (
      <>
        {outcome}
        {confirmElements}
      </>
    );
  }

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p>Review the invite from your email link, then accept or decline it.</p>
      </div>

      {confirmElements}

      <div className="box psl-tool-panel">
        {!token ? (
          <p className="has-text-grey">
            Open the invite link from your email to accept or decline the season invite.
          </p>
        ) : answerable ? (
          <div className="buttons">
            <button className="button is-primary" onClick={() => handleAccept(answerable)} type="button">
              <CheckCircle aria-hidden="true" size={18} />
              <span>Accept invite</span>
            </button>
            <button className="button is-light" onClick={handleDecline} type="button">
              <XCircle aria-hidden="true" size={18} />
              <span>Decline invite</span>
            </button>
          </div>
        ) : view.kind === "loadError" ? (
          <LoadError message={view.message} onRetry={() => retryLookup(view.unconfirmedAccept === true)} />
        ) : (
          <p className="has-text-grey">{view.kind === "message" ? view.message : "Loading the invite…"}</p>
        )}
      </div>
    </section>
  );
}

// Only a pending invite to this account, in a season still open and not full, offers Accept and Decline (#754).
function isAnswerable(invite: SeasonInviteLookup): boolean {
  return invite.status === "pending" && invite.season.joiningOpen && !invite.season.isFull;
}

// The link's token was cut short or mangled, or the server's own reason.
function linkProblem(caught: unknown, fallback: string): string {
  return isLinkRefused(caught, "token") ? INCOMPLETE_LINK : safeSeasonError(caught, fallback);
}

// The invite as the server has it now. A dead link (no such invite, or a mangled token) says so; any other failure
// offers Try again (#843).
async function lookUpInvite(token: string): Promise<InviteView> {
  try {
    return { kind: "invite", invite: await lookupSeasonInvite(token) };
  } catch (caught) {
    const message = linkProblem(caught, "We could not load this invite.");
    const isDeadLink =
      isLinkRefused(caught, "token") || (caught instanceof ApiClientError && caught.code === "invalid_or_expired_invite");
    return { kind: isDeadLink ? "message" : "loadError", message };
  }
}

// The card that says why the invite can't be answered, or how an answer went, with the next step (#749 frame 4).
function outcomeCard(view: InviteView, signOut: () => void): ReactNode {
  const goHome = (
    <Link className="button psl-button-wide" to="/home">
      Go to Home
    </Link>
  );
  const openSeason = (seasonId: string, primary = false) => (
    <Link
      className={`button psl-button-wide${primary ? " is-primary" : ""}`}
      to={`/seasons/${encodeURIComponent(seasonId)}`}
    >
      Open season<span aria-hidden="true"> ›</span>
    </Link>
  );

  if (view.kind === "accepted") {
    return (
      <AuthResultCard pageTitled message={<>You joined <b>{view.seasonName}</b>.</>} title="You're in" tone="done">
        {openSeason(view.seasonId, true)}
      </AuthResultCard>
    );
  }
  if (view.kind === "declined") {
    return (
      <AuthResultCard pageTitled icon={Undo2} message="The season's commissioners were told." title="Invite declined" tone="info">
        {goHome}
      </AuthResultCard>
    );
  }
  if (view.kind !== "invite") {
    return null;
  }

  const { invite } = view;
  if (!invite) {
    return (
      <AuthResultCard pageTitled
        icon={User}
        message="This invite was sent to a different PSL account. Sign out, then open the link again and log in with that account."
        title="Another account's invite"
        tone="warn"
      >
        <button className="button psl-button-wide" onClick={signOut} type="button">
          Sign out
        </button>
      </AuthResultCard>
    );
  }
  if (isAnswerable(invite)) {
    return null;
  }
  const { season } = invite;
  switch (invite.status) {
    case "accepted":
      return (
        <AuthResultCard pageTitled icon={CircleCheck} message="You already accepted this invite." title="Already answered" tone="info">
          {openSeason(season.id)}
        </AuthResultCard>
      );
    case "declined":
      return (
        <AuthResultCard pageTitled icon={CircleCheck} message="You already declined this invite." title="Already answered" tone="info">
          {goHome}
        </AuthResultCard>
      );
    case "expired":
      return (
        <AuthResultCard pageTitled
          message={`This invite expired on ${formatLocalDate(invite.expiresAt)}. Ask ${invite.invitedByName} for a new one.`}
          title="Invite expired"
          tone="warn"
        >
          {goHome}
        </AuthResultCard>
      );
    case "canceled":
      return (
        <AuthResultCard
          pageTitled
          icon={CircleX}
          message={invite.canceledByName ? `${invite.canceledByName} cancelled this invite.` : "This invite was cancelled."}
          title="Invite cancelled"
          tone="warn"
        >
          {goHome}
        </AuthResultCard>
      );
  }
  if (!season.joiningOpen) {
    return (
      <AuthResultCard pageTitled
        icon={Lock}
        message={
          <>
            Season participation is closed: <b>{season.name}</b> has started or its schedule is out.
          </>
        }
        title="Joining is closed"
        tone="warn"
      >
        {goHome}
      </AuthResultCard>
    );
  }
  return (
    <AuthResultCard pageTitled
      icon={User}
      message={`Season is full: ${season.activePlayerCount} of ${season.participantLimit} players.${
        view.toldCommissioners ? " The season's commissioners are told you tried to join." : ""
      }`}
      title="Season full"
      tone="warn"
    >
      {goHome}
    </AuthResultCard>
  );
}
