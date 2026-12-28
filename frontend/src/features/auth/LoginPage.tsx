import { FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { loginUser } from "../../api/auth";
import { useAuthSessionActions } from "../../app/AuthSessionContext";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { AuthAlert, AuthField, formErrorMessage, MarkedFieldsAlert, passwordLength, type FieldErrors } from "./authForm";
import { AuthPage } from "./AuthPage";

export function LoginPage() {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { setSession } = useAuthSessionActions();
  const navigate = useNavigate();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setFieldErrors({});

    if (!identifier.trim() || !password) {
      setErrorMessage("Enter your email or username and password.");
      return;
    }
    // Said here, not cut by a maxLength: a pasted password cut short would come back as a wrong one (#752).
    if (passwordLength(password) > 128) {
      setFieldErrors({ password: "PSL passwords have 128 characters at most, and this one is longer." });
      return;
    }

    setIsSubmitting(true);
    try {
      const nextSession = await loginUser({ identifier, password });
      setSession(nextSession);

      // RedirectAuthenticated handles a successful login once the session is set.
      if (nextSession.status === "unverified") {
        navigate("/verification-required", { replace: true });
      }
    } catch (error) {
      setErrorMessage(formErrorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AuthPage crest="large">
      <form
        aria-busy={isSubmitting}
        aria-labelledby="login-title"
        className="psl-auth-card is-log-in"
        onSubmit={handleSubmit}
      >
        <h1 id="login-title">Log in</h1>
        <p className="psl-auth-sub">Build your Deck. Battle each season. Become a legend.</p>
        <MarkedFieldsAlert errors={fieldErrors} />
        {errorMessage ? <AuthAlert id="login-error">{errorMessage}</AuthAlert> : null}

        <AuthField
          aria-invalid={Boolean(errorMessage)}
          autoComplete="username"
          help="Use your PSL username or account email."
          id="login-identifier"
          label="Username or email"
          maxLength={320}
          onChange={(event) => setIdentifier(event.target.value)}
          placeholder="Planeswalker name"
          type="text"
          value={identifier}
        />

        <AuthField
          action={
            <Link className="psl-match-link psl-auth-field-action" to="/reset-password">
              Forgot your password?
            </Link>
          }
          aria-describedby={errorMessage ? "login-error" : undefined}
          aria-invalid={Boolean(errorMessage)}
          autoComplete="current-password"
          error={fieldErrors.password}
          id="login-password"
          label="Password"
          onChange={(event) => setPassword(event.target.value)}
          placeholder="Password"
          type="password"
          value={password}
        />

        <button className="button is-primary psl-button-wide" disabled={isSubmitting} type="submit">
          {isSubmitting ? "Logging in" : "Log in"}
        </button>
        <hr className="psl-auth-separator" />
        <div className="psl-auth-alt">
          <ShortOnPhones short="New to PSL? Sign-up is by invite.">
            New to PSL? Sign-up is by invite. Open the link in your invite email.
          </ShortOnPhones>
        </div>
      </form>
    </AuthPage>
  );
}
