import { FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { registerUser } from "../../api/auth";
import { ApiClientError } from "../../api/client";
import { useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";

const USERNAME_HELP = "Username must be 6 to 15 letters or numbers.";
const PASSWORD_HELP =
  "Use 8 to 128 characters. Avoid common, repeated, sequential, or account-related passwords.";

export function SignupPage() {
  const [confirmPassword, setConfirmPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { confirmAction, confirmElements } = useConfirmAction();
  // Typed entries warn before leaving; only whether one is typed is kept, never the text (#361).
  const leaveWarning = useUnsavedChangesWarning(
    username !== "" || password !== "" || confirmPassword !== "",
    "this form"
  );
  const [inviteToken] = useState(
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

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    const validationError = validateSignup(username, password, confirmPassword);
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    if (!inviteToken) {
      setErrorMessage("Use the signup link from your PSL invite email.");
      return;
    }

    // Creating the account confirms first and says so in a toast (#361).
    confirmAction({
      confirmLabel: "Create account",
      message: `Create the account ${username.trim()}?`,
      run: async () => {
        setIsSubmitting(true);
        try {
          await registerUser({ inviteToken, password, username: username.trim() });
          setConfirmPassword("");
          setPassword("");
          setUsername("");
        } catch (error) {
          throw new Error(error instanceof ApiClientError ? error.userMessage : safeFormError());
        } finally {
          setIsSubmitting(false);
        }
      },
      success: "Account created. You can now log in.",
      title: "Create account"
    });
  }

  return (
    <section className="section psl-page-section psl-auth-page">
      {confirmElements}
      {leaveWarning}
      {!inviteToken ? (
        <div className="box psl-auth-form arcane-card">
          <div className="has-text-centered mb-5">
            <div className="login-symbol-frame">
              <img
                alt="PSL league symbol"
                className="login-symbol-image"
                height="320"
                src="/psl-symbol.png"
                width="320"
              />
            </div>
            <h1 className="title is-3 login-form-title">Sign up</h1>
            <p className="subtitle login-slogan">PSL beta signup is invite-only.</p>
          </div>
          <Link className="button login-secondary-button mt-4" to="/login">
            Return to login
          </Link>
        </div>
      ) : (
        <form className="box psl-auth-form arcane-card" onSubmit={handleSubmit}>
          <div className="has-text-centered mb-5">
            <div className="login-symbol-frame">
              <img
                alt="PSL league symbol"
                className="login-symbol-image"
                height="320"
                src="/psl-symbol.png"
                width="320"
              />
            </div>
            <h1 className="title is-3 login-form-title">Sign up</h1>
            <p className="subtitle login-slogan">Build your Deck. Battle each season. Become a legend.</p>
          </div>

          <div className="field">
            <label className="label" htmlFor="signup-username">
              Username
            </label>
            <div className="control">
              <input
                autoComplete="username"
                className="input arcane-input"
                id="signup-username"
                maxLength={15}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="Planeswalker name"
                type="text"
                value={username}
              />
            </div>
            <p className="help">6 to 15 letters or numbers.</p>
          </div>

          <div className="field">
            <label className="label" htmlFor="signup-password">
              Password
            </label>
            <div className="control">
              <input
                autoComplete="new-password"
                className="input arcane-input"
                id="signup-password"
                maxLength={128}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Password"
                type="password"
                value={password}
              />
            </div>
            <p className="help">{PASSWORD_HELP}</p>
          </div>

          <div className="field">
            <label className="label" htmlFor="signup-confirm-password">
              Confirm password
            </label>
            <div className="control">
              <input
                autoComplete="new-password"
                className="input arcane-input"
                id="signup-confirm-password"
                maxLength={128}
                onChange={(event) => setConfirmPassword(event.target.value)}
                placeholder="Confirm password"
                type="password"
                value={confirmPassword}
              />
            </div>
          </div>

          {errorMessage ? <p className="help is-danger">{errorMessage}</p> : null}

          <div className="field is-grouped is-align-items-center psl-form-actions login-action-row">
            <div className="control">
              <button className="button is-primary psl-login-button login-button" disabled={isSubmitting} type="submit">
                <span>{isSubmitting ? "Creating account" : "Create account"}</span>
              </button>
            </div>
            <div className="control">
              <Link className="button login-secondary-button" to="/login">
                Log in instead
              </Link>
            </div>
          </div>
        </form>
      )}
    </section>
  );
}

function validateSignup(username: string, password: string, confirmPassword: string): string | null {
  if (!/^[A-Za-z0-9]{6,15}$/.test(username.trim())) {
    return USERNAME_HELP;
  }
  if (password.length < 8 || password.length > 128) {
    return PASSWORD_HELP;
  }
  if (password !== confirmPassword) {
    return "Passwords must match.";
  }
  return null;
}

function safeFormError(): string {
  return "We could not complete that request. Please try again.";
}
