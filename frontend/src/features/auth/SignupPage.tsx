import { FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { registerUser } from "../../api/auth";
import { useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { AuthResultCard, BackToLogin } from "./AuthResultCard";
import {
  AuthField,
  isLinkRefused,
  MarkedFieldsAlert,
  PASSWORD_HELP,
  refusedFields,
  type FieldErrors
} from "./authForm";

const USERNAME_HELP = '6 to 15 letters or numbers. It can\'t contain "admin" or "commissioner".';

export function SignupPage() {
  const [confirmPassword, setConfirmPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [password, setPassword] = useState("");
  const [result, setResult] = useState<"created" | "expired" | null>(null);
  const [username, setUsername] = useState("");
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { confirmAction, confirmElements } = useConfirmAction();
  // Typed entries warn before leaving; only whether one is typed is kept, never the text (#361).
  const leaveWarning = useUnsavedChangesWarning(
    result === null && (username !== "" || password !== "" || confirmPassword !== ""),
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

  // The result page replaces the form, so nothing typed in it is kept but the username the page names.
  function finish(next: "created" | "expired") {
    setConfirmPassword("");
    setPassword("");
    setResult(next);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const errors = validateSignup(username, password, confirmPassword);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    // Creating the account confirms first (#361); a result page or the marked fields say how it went (#752).
    confirmAction({
      confirmLabel: "Create account",
      message: `Create the account ${username.trim()}?`,
      run: async () => {
        setIsSubmitting(true);
        try {
          await registerUser({ inviteToken, password, username: username.trim() });
          finish("created");
        } catch (error) {
          if (isLinkRefused(error, "invite_token")) {
            finish("expired");
          } else {
            setFieldErrors(refusedFields(error, { username: USERNAME_HELP, password: PASSWORD_HELP }));
          }
        } finally {
          setIsSubmitting(false);
        }
      },
      title: "Create account"
    });
  }

  if (result === "created") {
    return (
      <AuthResultCard
        message={
          <>
            Your account <b>{username.trim()}</b> is ready. Log in to get started.
          </>
        }
        title="Account created"
        tone="done"
      >
        <Link className="button is-primary psl-button-wide" to="/login">
          Log in
        </Link>
      </AuthResultCard>
    );
  }

  if (result === "expired") {
    return (
      <AuthResultCard
        message="This invite link has expired or was already used. Invites work for 7 days. Ask the person who invited you to send a new one."
        title="Invite expired"
        tone="warn"
      >
        <BackToLogin className="button psl-button-wide" />
      </AuthResultCard>
    );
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

          <MarkedFieldsAlert errors={fieldErrors} />

          <AuthField
            autoComplete="username"
            className="input arcane-input"
            error={fieldErrors.username}
            help={USERNAME_HELP}
            id="signup-username"
            label="Username"
            maxLength={15}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="Planeswalker name"
            type="text"
            value={username}
          />

          <AuthField
            autoComplete="new-password"
            className="input arcane-input"
            error={fieldErrors.password}
            help={PASSWORD_HELP}
            id="signup-password"
            label="Password"
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Password"
            type="password"
            value={password}
          />

          <AuthField
            autoComplete="new-password"
            className="input arcane-input"
            error={fieldErrors.confirmPassword}
            id="signup-confirm-password"
            label="Confirm password"
            onChange={(event) => setConfirmPassword(event.target.value)}
            placeholder="Confirm password"
            type="password"
            value={confirmPassword}
          />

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

// The server's username rule (validate_public_username, auth/services.py), so a refusal shows before the confirm step.
// The password fields have no maxLength: it would cut a longer paste without a word (#752).
function validateSignup(username: string, password: string, confirmPassword: string): FieldErrors {
  const errors: FieldErrors = {};
  if (!/^[A-Za-z0-9]{6,15}$/.test(username.trim())) {
    errors.username = "Username must be 6 to 15 letters or numbers.";
  } else if (/admin|commissioner/i.test(username)) {
    errors.username = 'Usernames can\'t contain "admin" or "commissioner".';
  }
  if (password.length < 8 || password.length > 128) {
    errors.password = PASSWORD_HELP;
  }
  if (password !== confirmPassword) {
    errors.confirmPassword = "Passwords must match.";
  }
  return errors;
}
