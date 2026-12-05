import { FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { requestPasswordReset, resetPasswordWithToken } from "../../api/auth";
import { ApiClientError } from "../../api/client";
import { useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";

export function ResetPasswordPage() {
  const [email, setEmail] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { confirmAction, confirmElements } = useConfirmAction();
  // A typed email or new password warns before leaving; only whether one is typed is kept, never the text (#361).
  const leaveWarning = useUnsavedChangesWarning(email !== "" || newPassword !== "", "this form");
  const [resetToken] = useState(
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

  // Both forms confirm first; the server's answer shows as a toast, not inline text (#361).
  function runConfirmed(change: () => Promise<string>): Promise<string> {
    setIsSubmitting(true);
    return change()
      .catch((error: unknown) => {
        throw new Error(error instanceof ApiClientError ? error.userMessage : safeFormError());
      })
      .finally(() => setIsSubmitting(false));
  }

  function submitResetRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    if (!email.trim()) {
      setErrorMessage("Enter your email address.");
      return;
    }

    confirmAction({
      confirmLabel: "Send reset instructions",
      message: `Send password reset instructions to ${email.trim()}?`,
      run: () =>
        runConfirmed(async () => {
          const message = await requestPasswordReset(email);
          // Sent, so nothing is left unsaved.
          setEmail("");
          return message;
        }),
      title: "Send reset instructions"
    });
  }

  function submitNewPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    if (!resetToken) {
      setErrorMessage("Use the reset link from your PSL email.");
      return;
    }

    if (!newPassword) {
      setErrorMessage("Enter a new password.");
      return;
    }

    confirmAction({
      confirmLabel: "Reset password",
      message: "Reset your password? You'll use the new password the next time you sign in.",
      run: () =>
        runConfirmed(async () => {
          const message = await resetPasswordWithToken({ password: newPassword, token: resetToken });
          setNewPassword("");
          return message;
        }),
      title: "Reset password"
    });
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

        <form className="box psl-auth-form" onSubmit={submitNewPassword}>
          <div className="field">
            <label className="label" htmlFor="reset-new-password">
              New password
            </label>
            <div className="control">
              <input
                autoComplete="new-password"
                className="input"
                id="reset-new-password"
                maxLength={128}
                minLength={8}
                onChange={(event) => setNewPassword(event.target.value)}
                type="password"
                value={newPassword}
              />
            </div>
            <p className="help">
              Use 8 to 128 characters. Avoid common, repeated, sequential, or account-related passwords.
            </p>
          </div>

          {errorMessage ? <p className="help is-danger">{errorMessage}</p> : null}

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

      <form className="box psl-auth-form" onSubmit={submitResetRequest}>
        <div className="field">
          <label className="label" htmlFor="reset-email">
            Email
          </label>
          <div className="control">
            <input
              autoComplete="email"
              className="input"
              id="reset-email"
              onChange={(event) => setEmail(event.target.value)}
              type="email"
              value={email}
            />
          </div>
        </div>

        {errorMessage ? <p className="help is-danger">{errorMessage}</p> : null}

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

function safeFormError(): string {
  return "We could not complete that request. Please try again.";
}
