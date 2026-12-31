import { CircleAlert, CircleCheck, CircleX, Lock, Undo2, UserRound } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  acceptSeasonInvite,
  declineSeasonInvite,
  lookupSeasonInvite,
  type SeasonInviteLookup
} from "../../api/seasons";
import { formatMatchMoment, formatShortDate, formatShortRange } from "../../app/formatTime";
import { useAuthSessionActions } from "../../app/AuthSessionContext";
import { LoadError } from "../../components/LoadError";
import { SeasonEmblem } from "../../components/SeasonBand";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { useConfirmAction } from "../../components/useConfirmAction";
import { AuthPage } from "../auth/AuthPage";
import { AuthResultCard } from "../auth/AuthResultCard";
import { isLinkRefused } from "../auth/authForm";
import { safeSeasonError } from "./seasonErrors";

// What the page shows for its link (#754): no link, a link that doesn't work and why, the invite as the lookup found it,
// or an answer's outcome. A lookup that failed for another reason than a dead link offers Try again (#843), and remembers
// an Accept whose answer it couldn't confirm (AID-790).
type InviteView =
  | { kind: "loading" }
  | { kind: "noLink" }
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
  const [view, setView] = useState<InviteView>(() => {
    if (!token) {
      return { kind: "noLink" };
    }
    return token.length > MAX_INVITE_TOKEN_LENGTH ? { kind: "message", message: INCOMPLETE_LINK } : { kind: "loading" };
  });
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

  // A refused answer shows the invite as it is now, or why it can't be shown; one that can still be answered also keeps
  // the server's reason in the confirm step. Either way the step closes unless the answers stay (#843).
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
      setView(next);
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
          // After a refused try in this same step, the page has a newer invite than the step.
          setView((current) => ({
            kind: "accepted",
            seasonId: accepted.seasonId,
            seasonName: (current.kind === "invite" && current.invite ? current.invite : invite).season.name
          }));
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

  // With no outcome the invite can be answered, or is still loading.
  const answerable = view.kind === "invite" && view.invite && isAnswerable(view.invite) ? view.invite : null;

  return (
    <>
      {outcomeCard(view, signOut) ?? (
        <AuthPage>
          {view.kind === "loadError" ? (
            <div className="psl-invite-load-error">
              <LoadError message={view.message} onRetry={() => retryLookup(view.unconfirmedAccept === true)} />
            </div>
          ) : (
            <InviteCard invite={answerable} onAccept={handleAccept} onDecline={handleDecline} />
          )}
        </AuthPage>
      )}
      {confirmElements}
    </>
  );
}

// The invite to answer, the sign-in mockup's .iv-card (#749 frames 4 and 6). Until the invite loads, the same card holds
// its place, with nothing to read or press (AID-875).
function InviteCard({
  invite,
  onAccept,
  onDecline
}: {
  invite: SeasonInviteLookup | null;
  onAccept: (invite: SeasonInviteLookup) => void;
  onDecline: () => void;
}) {
  const season = invite?.season;
  const expiry = invite ? formatMatchMoment(invite.expiresAt, "date") : "";
  const facts = [
    ["Regular season", season && inviteDates(season.seasonStartDate, season.seasonEndDate)],
    ["Playoffs", season && inviteDates(season.playoffStartDate, season.playoffEndDate)],
    ["Players", season && `${season.activePlayerCount} of ${season.participantLimit}`],
    ["Starting packs", season?.initialPackCount]
  ] as const;

  return (
    <>
      {invite ? null : (
        <p className="is-sr-only" role="status">
          Loading the invite…
        </p>
      )}
      <section
        aria-hidden={invite ? undefined : true}
        aria-labelledby="season-invite-heading"
        className={`psl-invite-card${invite ? "" : " is-loading"}`}
      >
        <div className="psl-invite-top">
          {season ? <SeasonEmblem name={season.name} setCode={season.setCode} /> : <div className="psl-season-emblem" />}
          <div>
            <span className="psl-invite-kicker">Season invite</span>
            <h2 id="season-invite-heading">{season?.name ?? <span className="psl-skeleton" />}</h2>
            {invite ? (
              <span>
                {invite.invitedByName} invited you ·{" "}
                <ShortOnPhones short={`Expires ${expiry}`}>The invite expires {expiry}</ShortOnPhones>
              </span>
            ) : (
              <span className="psl-skeleton is-long" />
            )}
          </div>
        </div>
        <dl className="psl-invite-facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value ?? <span className="psl-skeleton" />}</dd>
            </div>
          ))}
        </dl>
        <div className="psl-invite-body">
          <p>
            Accept to join <b>{season?.name ?? "this season"}</b>. If you decline, the season's commissioners are told.
          </p>
          <div className="psl-invite-actions">
            <button
              className="button is-primary is-medium psl-button-invite"
              disabled={!invite}
              onClick={() => invite && onAccept(invite)}
              type="button"
            >
              <CircleCheck aria-hidden="true" size={16} />
              <span>Accept invite</span>
            </button>
            <button className="button is-medium psl-button-invite" disabled={!invite} onClick={onDecline} type="button">
              Decline invite
            </button>
          </div>
        </div>
      </section>
    </>
  );
}

// The shared short range, or the end alone, which a draft season can have (AID-879).
function inviteDates(start: string | null, end: string | null): string {
  return formatShortRange(start, end) ?? (end ? `Ends ${formatShortDate(end)}` : "Not set");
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
  const openNotifications = (
    <Link className="button psl-button-wide" to="/profile?tab=notifications">
      Open notifications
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

  if (view.kind === "noLink") {
    return (
      <AuthResultCard
        pageTitled
        message="Open the invite link from your email, or answer your invites in Profile › Notifications."
        title="No invite link"
        tone="info"
      >
        {openNotifications}
      </AuthResultCard>
    );
  }
  if (view.kind === "message") {
    return (
      <AuthResultCard pageTitled icon={CircleAlert} message={view.message} title="This link doesn't work" tone="warn">
        {openNotifications}
      </AuthResultCard>
    );
  }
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
        icon={UserRound}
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
  // An invite ends when its season stops taking players, so that is the reason even once it is stored expired
  // (#953); "expired on" is left for an invite whose own 7 days ran out.
  if (!season.joiningOpen && (invite.status === "pending" || invite.status === "expired")) {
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
          message={`This invite expired on ${formatMatchMoment(invite.expiresAt, "date")}. Ask ${invite.invitedByName} for a new one.`}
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
  return (
    <AuthResultCard pageTitled
      icon={UserRound}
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
