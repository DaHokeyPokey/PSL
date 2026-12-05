import { MailCheck } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { verifyEmailToken } from "../../api/auth";
import { ApiClientError } from "../../api/client";
import { useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";
import { useConfirmAction } from "../../components/useConfirmAction";

interface VerificationLocationState {
  email?: string;
}

export function VerificationRequiredPage() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const session = useAuthSession();
  const { refreshSession } = useAuthSessionActions();
  const { confirmAction, confirmElements } = useConfirmAction();
  const [token, setToken] = useState(
    () =>
      new URLSearchParams(location.hash.slice(1)).get("token")?.trim() ??
      searchParams.get("token")?.trim() ??
      "",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const state = location.state as VerificationLocationState | null;
  const email = session.status === "unverified" ? session.user?.email : state?.email;

  useEffect(() => {
    if (!location.hash && !searchParams.has("token")) {
      return;
    }

    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.delete("token");
    const nextSearch = nextSearchParams.toString();
    navigate(`${location.pathname}${nextSearch ? `?${nextSearch}` : ""}`, { replace: true });
  }, [location.hash, location.pathname, navigate, searchParams]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    if (!token.trim()) {
      setErrorMessage("Enter the verification token from your email.");
      return;
    }

    // Verifying confirms first and says so in a toast, on Home when it signs the player in (#361).
    confirmAction({
      confirmLabel: "Verify email",
      message: "Verify your email with this token?",
      run: async () => {
        setIsSubmitting(true);
        try {
          await verifyEmailToken(token);
          const nextSession = await refreshSession();
          if (nextSession.status === "authenticated") {
            navigate("/home", { replace: true, state: { successMessage: "Email verified." } });
            return null;
          }
          return "Email verified. You can log in now.";
        } catch (error) {
          throw new Error(error instanceof ApiClientError ? error.userMessage : safeFormError());
        } finally {
          setIsSubmitting(false);
        }
      },
      title: "Verify email"
    });
  }

  return (
    <section className="section psl-page-section psl-auth-page">
      {confirmElements}
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Email verification</p>
        <h1>Verification required</h1>
        <p>
          Check your email
          {email ? <span> at {email}</span> : null} for the PSL verification message before
          continuing.
        </p>
      </div>

      <form className="box psl-auth-form" onSubmit={handleSubmit}>
        <div className="field">
          <label className="label" htmlFor="verification-token">
            Verification token
          </label>
          <div className="control">
            <input
              autoComplete="one-time-code"
              className="input"
              id="verification-token"
              onChange={(event) => setToken(event.target.value)}
              type="text"
              value={token}
            />
          </div>
          <p className="help">Use the token from your local email preview or email link.</p>
        </div>

        {errorMessage ? <p className="help is-danger">{errorMessage}</p> : null}

        <div className="field is-grouped is-align-items-center psl-form-actions">
          <div className="control">
            <button className="button is-primary" disabled={isSubmitting} type="submit">
              <MailCheck aria-hidden="true" size={18} />
              <span>{isSubmitting ? "Verifying" : "Verify email"}</span>
            </button>
          </div>
          <Link to="/login">Return to login</Link>
        </div>
      </form>
    </section>
  );
}

function safeFormError(): string {
  return "We could not complete that request. Please try again.";
}
