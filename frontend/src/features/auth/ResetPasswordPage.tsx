import { FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { requestPasswordReset, resetPasswordWithToken } from "../../api/auth";
import { useAuthSessionActions } from "../../app/AuthSessionContext";
import { useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { AuthResultCard, BackToLogin, LogInResultCard } from "./AuthResultCard";
import {
  AuthField,
  isLinkRefused,
  MarkedFieldsAlert,
  PASSWORD_HELP,
  passwordLength,
  refusedFields,
  type FieldErrors
} from "./authForm";

const EMAIL_INCOMPLETE = "Enter a full email address, like name@example.com.";

export function ResetPasswordPage() {
  const [email, setEmail] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  // The page that replaced the form, or "again": the request form, reopened from one of them.
  const [view, setView] = useState<"again" | "expired" | "reset" | "sent" | null>(null);
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { refreshSession } = useAuthSessionActions();
  const { confirmAction, confirmElements } = useConfirmAction();
  // A typed email or new password warns before leaving; only whether one is typed is kept, never the text (#361).
  const leaveWarning = useUnsavedChangesWarning(view !== "sent" && (email !== "" || newPassword !== ""), "this form");
  const [resetToken, setResetToken] = useState(
    () =>
      new URLSearchParams(location.hash.slice(1)).get("token")?.trim() ??
      searchParams.get("token")?.trim() ??
      "",
  );

  useEffect(() => {
    if (!location.hash && !searchParams.has("token")) {
      return;
    }

    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.delete("token");
    const nextSearch = nextSearchParams.toString();
    navigate(`${location.pathname}${nextSearch ? `?${nextSearch}` : ""}`, { replace: true });
  }, [location.hash, location.pathname, navigate, searchParams]);

  // Both forms confirm first (#361); a result page or the marked field says how it went (#752).
  async function runConfirmed(
    change: () => Promise<unknown>,
    doneView: "reset" | "sent",
    reasons: Record<string, string>
  ) {
    setIsSubmitting(true);
    try {
      await change();
      setNewPassword("");
      setView(doneView);
    } catch (error) {
      if (isLinkRefused(error, "token")) {
        setNewPassword("");
        setView("expired");
      } else {
        setFieldErrors(refusedFields(error, reasons));
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  function submitResetRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    // The server's rule (EMAIL_PATTERN, auth/schemas.py); the browser's own lets a@b through.
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setFieldErrors({ email: email.trim() ? EMAIL_INCOMPLETE : "Enter your email address." });
      return;
    }

    setFieldErrors({});
    confirmAction({
      confirmLabel: "Send reset instructions",
      message: `Send password reset instructions to ${email.trim()}?`,
      run: () => runConfirmed(() => requestPasswordReset(email), "sent", { email: EMAIL_INCOMPLETE }),
      title: "Send reset instructions"
    });
  }

  function submitNewPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    // Over the limit is said here; a maxLength on the field would cut a longer paste without a word (#752).
    if (passwordLength(newPassword) < 8 || passwordLength(newPassword) > 128) {
      setFieldErrors({ password: newPassword ? PASSWORD_HELP : "Enter a new password." });
      return;
    }

    setFieldErrors({});
    confirmAction({
      confirmLabel: "Reset password",
      message: "Reset your password? You'll use the new password the next time you sign in.",
      run: () =>
        runConfirmed(
          async () => {
            await resetPasswordWithToken({ password: newPassword, token: resetToken });
            // The reset ended every session of its account, maybe this browser's, so the result page asks who is still
            // signed in. A check that fails comes back as an error session, never as a throw.
            await refreshSession();
          },
          "reset",
          { password: PASSWORD_HELP }
        ),
      title: "Reset password"
    });
  }

  function requestAgain() {
    setResetToken("");
    setView("again");
  }

  if (view === "sent") {
    return (
      <AuthResultCard
        message={
          <>
            If an account uses <b>{email.trim()}</b>, reset instructions are on their way. The link works for 15
            minutes.
          </>
        }
        title="Check your email"
        tone="info"
      >
        <BackToLogin className="button psl-button-wide" />
        <div className="psl-auth-result-alt">
          No email?
          <Link onClick={requestAgain} to="/reset-password">
            Send it again
          </Link>
        </div>
      </AuthResultCard>
    );
  }

  if (view === "reset") {
    return (
      <LogInResultCard
        logInStep="Log in with your new password."
        signOutStep="Sign out to log in with your new password."
        title="Password reset"
      />
    );
  }

  if (view === "expired") {
    return (
      <AuthResultCard
        message="This reset link has expired or was already used. Reset links work for 15 minutes."
        title="Link expired"
        tone="warn"
      >
        <Link className="button is-primary psl-button-wide" onClick={requestAgain} to="/reset-password">
          Send a new link
        </Link>
        <div className="psl-auth-result-alt">
          <BackToLogin />
        </div>
      </AuthResultCard>
    );
  }

  if (resetToken) {
    return (
      <section className="section psl-page-section psl-auth-page">
        {confirmElements}
        {leaveWarning}
        <div className="content">
          <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Account recovery</p>
          <h1>Set new password</h1>
          <p>Choose a new PSL password from your reset link.</p>
        </div>

        {/* noValidate: the form marks its own field, with its reason, in place of the browser's bubble (#752). */}
        <form className="box psl-auth-form" noValidate onSubmit={submitNewPassword}>
          <MarkedFieldsAlert errors={fieldErrors} />

          <AuthField
            autoComplete="new-password"
            error={fieldErrors.password}
            help={PASSWORD_HELP}
            id="reset-new-password"
            label="New password"
            minLength={8}
            onChange={(event) => setNewPassword(event.target.value)}
            type="password"
            value={newPassword}
          />

          <div className="field is-grouped is-align-items-center psl-form-actions">
            <div className="control">
              <button className="button is-primary" disabled={isSubmitting} type="submit">
                {isSubmitting ? "Resetting password" : "Reset password"}
              </button>
            </div>
            <Link to="/login">Back to log in</Link>
          </div>
        </form>
      </section>
    );
  }

  return (
    <section className="section psl-page-section psl-auth-page">
      {confirmElements}
      {leaveWarning}
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Account recovery</p>
        <h1>Reset password</h1>
        <p>Enter your PSL email and we will send reset instructions if an account exists.</p>
      </div>

      <form className="box psl-auth-form" noValidate onSubmit={submitResetRequest}>
        <MarkedFieldsAlert errors={fieldErrors} />

        <AuthField
          autoComplete="email"
          autoFocus={view === "again"}
          error={fieldErrors.email}
          id="reset-email"
          label="Email"
          maxLength={320}
          onChange={(event) => setEmail(event.target.value)}
          type="email"
          value={email}
        />

        <div className="field is-grouped is-align-items-center psl-form-actions">
          <div className="control">
            <button className="button is-primary" disabled={isSubmitting} type="submit">
              {isSubmitting ? "Sending reset instructions" : "Send reset instructions"}
            </button>
          </div>
          <Link to="/login">Back to log in</Link>
        </div>
      </form>
    </section>
  );
}
