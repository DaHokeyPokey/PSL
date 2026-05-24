import { UserPlus } from "lucide-react";
import { FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { registerUser } from "../../api/auth";
import { ApiClientError } from "../../api/client";

export function SignupPage() {
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const navigate = useNavigate();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    if (!email.trim() || !username.trim() || !password) {
      setErrorMessage("Enter an email, username, and password.");
      return;
    }

    setIsSubmitting(true);
    try {
      const nextSession = await registerUser({ displayName, email, password, username });
      const verificationEmail =
        nextSession.status === "unverified" ? nextSession.user?.email ?? email : email;
      navigate("/verification-required", {
        replace: true,
        state: { email: verificationEmail }
      });
    } catch (error) {
      setErrorMessage(error instanceof ApiClientError ? error.userMessage : safeFormError());
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <section className="section psl-page-section psl-auth-page">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Join PSL</p>
        <h1>Sign up</h1>
        <p>Create an account, then verify your email before entering the app.</p>
      </div>

      <form className="box psl-auth-form" onSubmit={handleSubmit}>
        <div className="field">
          <label className="label" htmlFor="signup-email">
            Email
          </label>
          <div className="control">
            <input
              autoComplete="email"
              className="input"
              id="signup-email"
              onChange={(event) => setEmail(event.target.value)}
              type="email"
              value={email}
            />
          </div>
        </div>

        <div className="field">
          <label className="label" htmlFor="signup-username">
            Username
          </label>
          <div className="control">
            <input
              autoComplete="username"
              className="input"
              id="signup-username"
              onChange={(event) => setUsername(event.target.value)}
              type="text"
              value={username}
            />
          </div>
        </div>

        <div className="field">
          <label className="label" htmlFor="signup-display-name">
            Display name
          </label>
          <div className="control">
            <input
              autoComplete="name"
              className="input"
              id="signup-display-name"
              onChange={(event) => setDisplayName(event.target.value)}
              type="text"
              value={displayName}
            />
          </div>
        </div>

        <div className="field">
          <label className="label" htmlFor="signup-password">
            Password
          </label>
          <div className="control">
            <input
              autoComplete="new-password"
              className="input"
              id="signup-password"
              onChange={(event) => setPassword(event.target.value)}
              type="password"
              value={password}
            />
          </div>
          <p className="help">Use 12 to 128 characters.</p>
        </div>

        {errorMessage ? <p className="help is-danger">{errorMessage}</p> : null}

        <div className="field is-grouped is-align-items-center psl-form-actions">
          <div className="control">
            <button className="button is-primary" disabled={isSubmitting} type="submit">
              <UserPlus aria-hidden="true" size={18} />
              <span>{isSubmitting ? "Creating account" : "Create account"}</span>
            </button>
          </div>
          <Link to="/login">Log in instead</Link>
        </div>
      </form>
    </section>
  );
}

function safeFormError(): string {
  return "We could not complete that request. Please try again.";
}
