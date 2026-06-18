import { CheckCircle, XCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { acceptSeasonInvite, declineSeasonInvite } from "../../api/seasons";
import { ToastNotification } from "../../components/ToastNotification";
import { safeSeasonError } from "./seasonErrors";

type InviteActionState = "accepted" | "declined" | "idle";

export function SeasonInvitePage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const initialToken = useMemo(() => searchParams.get("token")?.trim() ?? "", [searchParams]);
  const [token] = useState(initialToken);
  const [actionState, setActionState] = useState<InviteActionState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (searchParams.has("token")) {
      navigate("/season-invites", { replace: true });
    }
  }, [navigate, searchParams]);

  async function handleAccept() {
    setError(null);
    setIsSubmitting(true);
    try {
      await acceptSeasonInvite(token);
      setActionState("accepted");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not accept this invite."));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDecline() {
    setError(null);
    setIsSubmitting(true);
    try {
      await declineSeasonInvite(token);
      setActionState("declined");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not decline this invite."));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Season invite</p>
        <h1>Season invite</h1>
        <p>Review the invite from your email link, then accept or decline it.</p>
      </div>

      {error ? (
        <ToastNotification onDismiss={() => setError(null)} tone="warning">
          {error}
        </ToastNotification>
      ) : null}
      {actionState === "accepted" ? (
        <ToastNotification tone="success">
          Invite accepted.
        </ToastNotification>
      ) : null}
      {actionState === "declined" ? (
        <ToastNotification tone="info">
          Invite declined.
        </ToastNotification>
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
            Open the invite link from your email to accept or decline the season invite.
          </p>
        )}
      </div>
    </section>
  );
}
