import { CheckCircle, XCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { acceptSeasonInvite, declineSeasonInvite } from "../../api/seasons";
import { useAuthSessionActions } from "../../app/AuthSessionContext";
import { ToastNotification } from "../../components/ToastNotification";
import { useConfirmAction } from "../../components/useConfirmAction";
import { safeSeasonError } from "./seasonErrors";

type InviteActionState = "accepted" | "declined" | "idle";

export function SeasonInvitePage() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { refreshMenuProfile } = useAuthSessionActions();
  const initialToken = useMemo(
    () =>
      new URLSearchParams(location.hash.slice(1)).get("token")?.trim() ??
      searchParams.get("token")?.trim() ??
      "",
    [location.hash, searchParams],
  );
  const [token] = useState(initialToken);
  const [actionState, setActionState] = useState<InviteActionState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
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

  // Accept and Decline confirm first; a refused answer keeps the step open with the reason (#361).
  function handleAccept() {
    setError(null);
    confirmAction({
      confirmLabel: "Accept invite",
      message: "Accept this season invite?",
      run: async () => {
        setIsSubmitting(true);
        try {
          await acceptSeasonInvite(token);
          setActionState("accepted");
          refreshMenuProfile();
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "We could not accept this invite."));
        } finally {
          setIsSubmitting(false);
        }
      },
      success: "Invite accepted.",
      title: "Accept invite"
    });
  }

  function handleDecline() {
    setError(null);
    confirmAction({
      confirmLabel: "Decline invite",
      danger: true,
      message: "Decline this season invite?",
      run: async () => {
        setIsSubmitting(true);
        try {
          await declineSeasonInvite(token);
          setActionState("declined");
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "We could not decline this invite."));
        } finally {
          setIsSubmitting(false);
        }
      },
      success: "Invite declined.",
      title: "Decline invite"
    });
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
      {confirmElements}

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
