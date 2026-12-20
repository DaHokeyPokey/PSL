import { FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { loginUser } from "../../api/auth";
import { useAuthSessionActions } from "../../app/AuthSessionContext";
import { AuthField, formErrorMessage, MarkedFieldsAlert, passwordLength, type FieldErrors } from "./authForm";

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
    <section className="section psl-page-section psl-auth-page psl-login-page arcane-login-surface">
      <form
        aria-busy={isSubmitting}
        aria-labelledby="login-title"
        className="box psl-auth-form psl-login-form arcane-card"
        onSubmit={handleSubmit}
      >
        <div className="has-text-centered login-heading">
          <div className="login-symbol-frame">
            <img
              alt="PSL league symbol"
              className="login-symbol-image"
              height="320"
              src="/psl-symbol.png"
              width="320"
            />
          </div>
          <h1 className="title is-3 login-form-title" id="login-title">
            Log in
          </h1>
          <p className="subtitle login-slogan">
            Build your Deck. Battle each season. Become a legend.
          </p>
        </div>
        <MarkedFieldsAlert errors={fieldErrors} />

        <AuthField
          aria-invalid={Boolean(errorMessage)}
          autoComplete="username"
          className="input arcane-input"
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
          aria-describedby={errorMessage ? "login-error" : undefined}
          aria-invalid={Boolean(errorMessage)}
          autoComplete="current-password"
          className="input arcane-input"
          error={fieldErrors.password}
          id="login-password"
          label="Password"
          onChange={(event) => setPassword(event.target.value)}
          placeholder="Password"
          type="password"
          value={password}
        />

        {errorMessage ? (
          <p className="notification is-danger is-light login-error" id="login-error" role="alert">
            {errorMessage}
          </p>
        ) : null}

        <div className="field is-grouped is-align-items-center is-justify-content-center psl-form-actions login-action-row">
          <div className="control">
            <button
              className="button is-primary psl-login-button login-button"
              disabled={isSubmitting}
              type="submit"
            >
              <span>{isSubmitting ? "Logging in" : "Log in"}</span>
            </button>
          </div>
          <div className="control">
            <Link className="button login-secondary-button" to="/reset-password">
              Reset password
            </Link>
          </div>
        </div>
      </form>
    </section>
  );
}
