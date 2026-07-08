import { UserPlus } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { registerUser } from "../../api/auth";
import { ApiClientError } from "../../api/client";

export function SignupPage() {
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [password, setPassword] = useState("");
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();
  const [inviteToken] = useState(() => searchParams.get("token")?.trim() ?? "");

  useEffect(() => {
    if (!searchParams.has("token")) {
      return;
    }

    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.delete("token");
    setSearchParams(nextSearchParams, { replace: true });
  }, [searchParams, setSearchParams]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    if (!inviteToken) {
      setErrorMessage("Use the signup link from your PSL invite email.");
      return;
    }

    if (!email.trim() || !username.trim() || !password) {
      setErrorMessage("Enter an email, username, and password.");
      return;
    }

    setIsSubmitting(true);
    try {
      await registerUser({ displayName, email, inviteToken, password, username });
      setSuccessMessage("Account created. You can now log in.");
      setDisplayName("");
      setEmail("");
      setPassword("");
      setUsername("");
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
        <p>
          {inviteToken
            ? "Create your account from your PSL beta invite. This invite link verifies your email."
            : "PSL beta signup is invite-only. Use the signup link from your invite email to create an account."}
        </p>
      </div>

      {!inviteToken ? (
        <div className="box psl-auth-form">
          <p>Ask your league admin for an invite if you need beta access.</p>
          <Link to="/login">Return to login</Link>
        </div>
      ) : (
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
        {successMessage ? <p className="help is-success">{successMessage}</p> : null}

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
      )}
    </section>
  );
}

function safeFormError(): string {
  return "We could not complete that request. Please try again.";
}
