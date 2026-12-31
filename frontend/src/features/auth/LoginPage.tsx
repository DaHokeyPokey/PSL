import { Link, useNavigate } from "react-router-dom";

import { useAuthSessionActions } from "../../app/AuthSessionContext";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { SignInForm } from "../../components/SignInForm";
import type { CurrentUserSession } from "../../types/auth";
import { AuthPage } from "./AuthPage";

export function LoginPage() {
  const { setSession } = useAuthSessionActions();
  const navigate = useNavigate();

  function handleSignedIn(nextSession: CurrentUserSession) {
    setSession(nextSession);

    // RedirectAuthenticated handles a successful login once the session is set.
    if (nextSession.status === "unverified") {
      navigate("/verification-required", { replace: true });
    }
  }

  return (
    <AuthPage crest="large">
      <SignInForm
        aria-labelledby="login-title"
        className="psl-auth-card is-log-in"
        footer={
          <>
            <hr className="psl-auth-separator" />
            <div className="psl-auth-alt">
              <ShortOnPhones short="New to PSL? Sign-up is by invite.">
                New to PSL? Sign-up is by invite. Open the link in your invite email.
              </ShortOnPhones>
            </div>
          </>
        }
        idPrefix="login"
        onSignedIn={handleSignedIn}
        passwordAction={
          <Link className="psl-match-link psl-auth-field-action" to="/reset-password">
            Forgot your password?
          </Link>
        }
      >
        <h1 id="login-title">Log in</h1>
        <p className="psl-auth-sub">Build your Deck. Battle each season. Become a legend.</p>
      </SignInForm>
    </AuthPage>
  );
}
