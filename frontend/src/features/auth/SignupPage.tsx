import { FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { registerUser } from "../../api/auth";
import { useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import {
  AuthField,
  isLinkRefused,
  MarkedFieldsAlert,
  PASSWORD_HELP,
  passwordLength,
  refusedFields,
  type FieldErrors
} from "./authForm";
import { AuthPage } from "./AuthPage";
import { AuthResultCard, BackToLogin, LogInResultCard } from "./AuthResultCard";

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
    const createdName = <b>{username.trim()}</b>;
    return (
      <LogInResultCard
        logInStep="Log in to get started."
        outcome={<>Your account {createdName} is ready.</>}
        signOutStep={<>Sign out to log in as {createdName}.</>}
        title="Account created"
      />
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
    <AuthPage crest="small">
      {confirmElements}
      {leaveWarning}
      {!inviteToken ? (
        <div className="psl-auth-card">
          <h1>Sign up</h1>
          <p className="psl-auth-sub">PSL beta signup is invite-only.</p>
          <p className="psl-auth-how">
            A league commissioner or admin sends invites by email. Open the sign-up link in that email to create your
            account.
          </p>
          <BackToLogin className="button psl-button-wide" />
        </div>
      ) : (
        <form className="psl-auth-card" onSubmit={handleSubmit}>
          <h1>Sign up</h1>
          <p className="psl-auth-sub">You're invited to PSL. Choose your username and password.</p>
          <MarkedFieldsAlert errors={fieldErrors} />

          <AuthField
            autoComplete="username"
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
            error={fieldErrors.confirmPassword}
            id="signup-confirm-password"
            label="Confirm password"
            onChange={(event) => setConfirmPassword(event.target.value)}
            placeholder="Confirm password"
            type="password"
            value={confirmPassword}
          />

          <button className="button is-primary psl-button-wide" disabled={isSubmitting} type="submit">
            {isSubmitting ? "Creating account" : "Create account"}
          </button>
          <div className="psl-auth-alt">
            Already have an account?{" "}
            <Link to="/login">Log in</Link>
          </div>
        </form>
      )}
    </AuthPage>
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
  if (passwordLength(password) < 8 || passwordLength(password) > 128) {
    errors.password = PASSWORD_HELP;
  }
  if (password !== confirmPassword) {
    errors.confirmPassword = "Passwords must match.";
  }
  return errors;
}
