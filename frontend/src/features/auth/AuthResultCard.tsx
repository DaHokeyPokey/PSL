import { CircleCheck, Clock, Mail } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";

const TONE_ICONS = { done: CircleCheck, info: Mail, warn: Clock };

interface AuthResultCardProps {
  // The next step: one wide button, and under it an optional .psl-auth-result-alt line.
  children: ReactNode;
  message: ReactNode;
  title: string;
  tone: keyof typeof TONE_ICONS;
}

// The page that replaces a finished sign-in form (#752): what happened and the next step. Its heading takes the focus,
// so a screen reader reads it and no toast is needed.
export function AuthResultCard({ children, message, title, tone }: AuthResultCardProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const Icon = TONE_ICONS[tone];

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <section className="section psl-page-section psl-auth-page">
      <div className="psl-auth-result">
        <span aria-hidden="true" className={`psl-auth-result-icon is-${tone}`}>
          <Icon size={24} />
        </span>
        <h1 ref={headingRef} tabIndex={-1}>
          {title}
        </h1>
        <p>{message}</p>
        {children}
      </div>
    </section>
  );
}

interface LogInResultCardProps {
  logInStep: string;
  outcome?: ReactNode;
  signOutStep: ReactNode;
  title: string;
}

// A finished form whose next step is Log in. A browser still signed in can't reach that form (RedirectAuthenticated), so
// there the card names the account and offers the shell's own sign-out, which asks first and ends on the form.
export function LogInResultCard({ logInStep, outcome, signOutStep, title }: LogInResultCardProps) {
  const session = useAuthSession();
  const { signOut } = useAuthSessionActions();
  const isSignedIn = session.status === "authenticated" || session.status === "unverified";
  const username = isSignedIn ? session.user?.username : undefined;

  return (
    <AuthResultCard
      message={
        <>
          {outcome ? <>{outcome} </> : null}
          {isSignedIn ? (
            <>
              You're still signed in {username ? <>as <b>{username}</b></> : "to another account"}. {signOutStep}
            </>
          ) : (
            logInStep
          )}
        </>
      }
      title={title}
      tone="done"
    >
      {isSignedIn ? (
        <button className="button is-primary psl-button-wide" onClick={signOut} type="button">
          Sign out
        </button>
      ) : (
        <Link className="button is-primary psl-button-wide" to="/login">
          Log in
        </Link>
      )}
    </AuthResultCard>
  );
}

export function BackToLogin({ className }: { className?: string }) {
  return (
    <Link className={className} to="/login">
      <span>
        <span aria-hidden="true">‹ </span>Back to log in
      </span>
    </Link>
  );
}
