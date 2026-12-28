import { FormEvent, useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { verifyEmailToken } from "../../api/auth";
import { ApiClientError } from "../../api/client";
import { useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";
import { useConfirmAction } from "../../components/useConfirmAction";
import { AuthField, MarkedFieldsAlert, refusedFields, type FieldErrors } from "./authForm";
import { AuthPage } from "./AuthPage";
import { BackToLogin, LogInResultCard } from "./AuthResultCard";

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
  const [isFromLink] = useState(token !== "");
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
    <AuthPage crest="small">
      {confirmElements}
      <form className="psl-auth-card" onSubmit={handleSubmit}>
        <h1>Verify your email</h1>
        <p>
          Check your email
          {email ? <> at <b>{email}</b></> : null} for the PSL verification message, then open its link.
        </p>
        <MarkedFieldsAlert errors={fieldErrors} />
        <hr className="psl-auth-separator" />

        <AuthField
          autoComplete="one-time-code"
          error={fieldErrors.token}
          help={isFromLink ? "Opening the link in your verification email fills this in." : undefined}
          id="verification-token"
          label="Or paste the code from that email"
          maxLength={512}
          onChange={(event) => setToken(event.target.value)}
          placeholder="Verification code"
          type="text"
          value={token}
        />

        <button className="button psl-button-wide" disabled={isSubmitting} type="submit">
          {isSubmitting ? "Verifying" : "Verify email"}
        </button>
        {/* Log in sends a signed-in browser straight back here, so its way out is Sign out (#753). */}
        {session.status === "loading" ? null : (
          <div className="psl-auth-alt">
            {session.status === "authenticated" || session.status === "unverified" ? (
              <>
                Wrong account?{" "}
                <button className="psl-match-link" onClick={signOut} type="button">
                  Sign out
                </button>
              </>
            ) : (
              <BackToLogin />
            )}
          </div>
        )}
      </form>
    </AuthPage>
  );
}
