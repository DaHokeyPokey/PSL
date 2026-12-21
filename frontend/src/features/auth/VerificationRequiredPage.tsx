import { MailCheck } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { verifyEmailToken } from "../../api/auth";
import { ApiClientError } from "../../api/client";
import { useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";
import { useConfirmAction } from "../../components/useConfirmAction";
import { BackToLogin, LogInResultCard } from "./AuthResultCard";
import { AuthField, MarkedFieldsAlert, refusedFields, type FieldErrors } from "./authForm";

const CODE_INCOMPLETE = "That code isn't complete. Paste the whole code from your email.";

export function VerificationRequiredPage() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const session = useAuthSession();
  const { refreshSession, signOut } = useAuthSessionActions();
  const { confirmAction, confirmElements } = useConfirmAction();
  const [token, setToken] = useState(
    () =>
      new URLSearchParams(location.hash.slice(1)).get("token")?.trim() ??
      searchParams.get("token")?.trim() ??
      "",
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isVerified, setIsVerified] = useState(false);
  const email = session.status === "unverified" ? session.user?.email : undefined;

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

    // The server takes 16 characters or more (VerifyEmailRequest, auth/schemas.py).
    if (token.trim().length < 16) {
      setFieldErrors({ token: token.trim() ? CODE_INCOMPLETE : "Enter the verification code from your email." });
      return;
    }

    setFieldErrors({});
    // Verifying confirms first (#361). For the signed-in account a toast on Home says so; else the result page (#752).
    confirmAction({
      confirmLabel: "Verify email",
      message: "Verify your email with this code?",
      run: async () => {
        setIsSubmitting(true);
        try {
          const verifiedUser = await verifyEmailToken(token);
          const nextSession = await refreshSession();
          if (nextSession.status === "authenticated" && nextSession.user.id === verifiedUser.id) {
            navigate("/home", { replace: true, state: { successMessage: "Email verified." } });
          } else {
            setIsVerified(true);
          }
        } catch (error) {
          setFieldErrors(
            error instanceof ApiClientError && error.code === "invalid_or_expired_token"
              ? { token: "This code has expired or was already used." }
              : refusedFields(error, { token: CODE_INCOMPLETE })
          );
        } finally {
          setIsSubmitting(false);
        }
      },
      title: "Verify email"
    });
  }

  if (isVerified) {
    return (
      <LogInResultCard
        logInStep="Log in to continue."
        outcome="Your email is verified."
        signOutStep="Sign out to log in."
        title="Email verified"
      />
    );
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
        <MarkedFieldsAlert errors={fieldErrors} />

        <AuthField
          autoComplete="one-time-code"
          error={fieldErrors.token}
          help="Opening the link in your verification email fills this in."
          id="verification-token"
          label="Verification code"
          maxLength={512}
          onChange={(event) => setToken(event.target.value)}
          type="text"
          value={token}
        />

        <div className="field is-grouped is-align-items-center psl-form-actions">
          <div className="control">
            <button className="button is-primary" disabled={isSubmitting} type="submit">
              <MailCheck aria-hidden="true" size={18} />
              <span>{isSubmitting ? "Verifying" : "Verify email"}</span>
            </button>
          </div>
          {/* Log in sends a signed-in browser straight back here, so its way out is Sign out (#753). */}
          {session.status === "authenticated" || session.status === "unverified" ? (
            <div className="psl-auth-result-alt">
              Wrong account?{" "}
              <button className="psl-match-link" onClick={signOut} type="button">
                Sign out
              </button>
            </div>
          ) : session.status === "loading" ? null : (
            <BackToLogin />
          )}
        </div>
      </form>
    </section>
  );
}
