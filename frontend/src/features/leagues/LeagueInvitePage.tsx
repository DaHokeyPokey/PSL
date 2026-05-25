import { CheckCircle, XCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { acceptLeagueInvite, declineLeagueInvite } from "../../api/leagues";
import { safeLeagueError } from "./LeagueCreatePage";

type InviteActionState = "accepted" | "declined" | "idle";

export function LeagueInvitePage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const initialToken = useMemo(() => searchParams.get("token")?.trim() ?? "", [searchParams]);
  const [token] = useState(initialToken);
  const [actionState, setActionState] = useState<InviteActionState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (searchParams.has("token")) {
      navigate("/league-invites", { replace: true });
    }
  }, [navigate, searchParams]);

  async function handleAccept() {
    setError(null);
    setIsSubmitting(true);
    try {
      await acceptLeagueInvite(token);
      setActionState("accepted");
    } catch (caught) {
      setError(safeLeagueError(caught, "We could not accept this invite."));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDecline() {
    setError(null);
    setIsSubmitting(true);
    try {
      await declineLeagueInvite(token);
      setActionState("declined");
    } catch (caught) {
      setError(safeLeagueError(caught, "We could not decline this invite."));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">League invite</p>
        <h1>League invite</h1>
        <p>Review the invite from your email link, then accept or decline it.</p>
      </div>

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      {actionState === "accepted" ? (
        <div className="notification is-success is-light" role="status">
          Invite accepted.
        </div>
      ) : null}
      {actionState === "declined" ? (
        <div className="notification is-info is-light" role="status">
          Invite declined.
        </div>
      ) : null}

      <div className="box psl-tool-panel">
        {token ? (
          <div className="buttons">
            <button
              className="button is-primary"
              disabled={isSubmitting || actionState !== "idle"}
              onClick={handleAccept}
              type="button"
            >
              <CheckCircle aria-hidden="true" size={18} />
              <span>Accept invite</span>
            </button>
            <button
              className="button is-light"
              disabled={isSubmitting || actionState !== "idle"}
              onClick={handleDecline}
              type="button"
            >
              <XCircle aria-hidden="true" size={18} />
              <span>Decline invite</span>
            </button>
          </div>
        ) : (
          <p className="has-text-grey">
            Open the invite link from your email to accept or decline the league invite.
          </p>
        )}
      </div>
    </section>
  );
}
