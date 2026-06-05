import { FormEvent, useState } from "react";
import { useNavigate } from "react-router-dom";

import { loginUser } from "../../api/auth";
import { ApiClientError } from "../../api/client";
import { useAuthSessionActions } from "../../app/AuthSessionContext";
import { MagicSymbol, type MagicSymbolClass, type MagicSymbolToneClass } from "../../components/MagicSymbol";

const LOGIN_MANA_ICONS: { manaClass: MagicSymbolToneClass; manaIcon: MagicSymbolClass }[] = [
  { manaClass: "mana-white", manaIcon: "ms-w" },
  { manaClass: "mana-blue", manaIcon: "ms-u" },
  { manaClass: "mana-black", manaIcon: "ms-b" },
  { manaClass: "mana-red", manaIcon: "ms-r" },
  { manaClass: "mana-green", manaIcon: "ms-g" }
];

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
        navigate("/home", { replace: true });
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
      <div className="psl-auth-brand login-brand-banner" aria-hidden="true">
        <h1 className="login-banner-title">Progressive Sealed League</h1>
        <div className="psl-mana-row login-mana-row">
          {LOGIN_MANA_ICONS.map((manaSymbol) => (
            <MagicSymbol
              className={`psl-page-mana-symbol ${manaSymbol.manaClass}`}
              key={manaSymbol.manaIcon}
              symbolClass={manaSymbol.manaIcon}
            />
          ))}
        </div>
      </div>
      <form className="box psl-auth-form arcane-card" onSubmit={handleSubmit}>
        <div className="has-text-centered mb-5">
          <p className="league-rune" aria-hidden="true">
            {"\u2726"}
          </p>
          <h2 className="title is-1 login-psl-title">PSL</h2>
          <p className="subtitle login-slogan">
            Build your Deck. Battle each season. Become a legend.
          </p>
        </div>
        <div className="field">
          <label className="label" htmlFor="login-identifier">
            Username/Email
          </label>
          <div className="control">
            <input
              autoComplete="username"
              className="input arcane-input"
              id="login-identifier"
              onChange={(event) => setIdentifier(event.target.value)}
              placeholder="Planeswalker name"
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
              className="input arcane-input"
              id="login-password"
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Password"
              type="password"
              value={password}
            />
          </div>
        </div>

        {errorMessage ? <p className="help is-danger">{errorMessage}</p> : null}

        <div className="field is-grouped is-align-items-center psl-form-actions">
          <div className="control">
            <button
              className="button is-primary psl-login-button login-button is-fullwidth"
              disabled={isSubmitting}
              type="submit"
            >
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
