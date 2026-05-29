import { LogIn } from "lucide-react";
import { FormEvent, useState } from "react";
import { useNavigate } from "react-router-dom";

import { loginUser } from "../../api/auth";
import { ApiClientError } from "../../api/client";
import { useAuthSessionActions } from "../../app/AuthSessionContext";

export function LoginPage() {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { setSession } = useAuthSessionActions();
  const navigate = useNavigate();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    if (!identifier.trim() || !password) {
      setErrorMessage("Enter your email or username and password.");
      return;
    }

    setIsSubmitting(true);
    try {
      const nextSession = await loginUser({ identifier, password });
      setSession(nextSession);

      if (nextSession.status === "authenticated") {
        navigate("/profile", { replace: true });
      } else if (nextSession.status === "unverified") {
        navigate("/verification-required", { replace: true });
      } else if (nextSession.status === "disabled") {
        setErrorMessage("This account cannot access PSL.");
      }
    } catch (error) {
      setErrorMessage(error instanceof ApiClientError ? error.userMessage : safeFormError());
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <section className="section psl-page-section psl-auth-page">
      <form className="box psl-auth-form" onSubmit={handleSubmit}>
        <div className="field">
          <label className="label" htmlFor="login-identifier">
            Username/Email
          </label>
          <div className="control">
            <input
              autoComplete="username"
              className="input"
              id="login-identifier"
              onChange={(event) => setIdentifier(event.target.value)}
              type="text"
              value={identifier}
            />
          </div>
        </div>

        <div className="field">
          <label className="label" htmlFor="login-password">
            Password
          </label>
          <div className="control">
            <input
              autoComplete="current-password"
              className="input"
              id="login-password"
              onChange={(event) => setPassword(event.target.value)}
              type="password"
              value={password}
            />
          </div>
        </div>

        {errorMessage ? <p className="help is-danger">{errorMessage}</p> : null}

        <div className="field is-grouped is-align-items-center psl-form-actions">
          <div className="control">
            <button
              className="button is-primary psl-login-button"
              disabled={isSubmitting}
              type="submit"
            >
              <LogIn aria-hidden="true" size={18} />
              <span>{isSubmitting ? "Logging in" : "Log in"}</span>
            </button>
          </div>
        </div>
      </form>
    </section>
  );
}

function safeFormError(): string {
  return "We could not complete that request. Please try again.";
}
