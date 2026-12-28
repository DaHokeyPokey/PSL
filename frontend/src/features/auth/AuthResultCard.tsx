import { CircleCheck, Clock, Lock, Mail, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { useAuthSession, useAuthSessionActions } from "../../app/AuthSessionContext";
import { isViewerWindowPath } from "../../app/viewerWindows";
import { AuthPage } from "./AuthPage";

const TONE_ICONS = { done: CircleCheck, info: Mail, warn: Clock };

interface AuthResultCardProps {
  // The next step: one button, and under it an optional .psl-auth-alt line.
  children?: ReactNode;
  // In place of the tone's own.
  icon?: LucideIcon;
  message: ReactNode;
  // Under the app navbar, whose page title is the h1 (#684), as on the season invite page (#754).
  pageTitled?: boolean;
  title: string;
  // None shows no icon.
  tone?: keyof typeof TONE_ICONS;
}

// The page that replaces a finished sign-in form (#752) or a page that can't show (#753): what happened and the next
// step. Its heading takes the focus, so a screen reader reads it and no toast is needed.
export function AuthResultCard({ children, icon, message, pageTitled, title, tone }: AuthResultCardProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const isInWindow = isViewerWindowPath(useLocation().pathname);
  // A window's title is its h1.
  const Heading = isInWindow || pageTitled ? "h2" : "h1";
  const Icon = icon ?? (tone && TONE_ICONS[tone]);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <AuthPage>
      <div className="psl-auth-card">
        {Icon ? (
          <span aria-hidden="true" className={`psl-auth-result-icon is-${tone}`}>
            <Icon size={24} />
          </span>
        ) : null}
        <Heading ref={headingRef} tabIndex={-1}>
          {title}
        </Heading>
        <p>{message}</p>
        {children}
      </div>
    </AuthPage>
  );
}

// While the session check runs (#750): the mockup draws the sign-in pages' with the crest, the others' without.
export function SessionCheckCard({ crest }: { crest?: "small" }) {
  return (
    <AuthPage crest={crest}>
      <div className="psl-auth-card psl-auth-checking" role="status">
        <span aria-hidden="true" className="psl-auth-spinner" />
        Checking your PSL session...
      </div>
    </AuthPage>
  );
}

// A disabled account (#753). The server ended its session and cleared the cookie before it refused, so logging in as
// someone else only clears the app's own state, and the page this player was on. A window has no room for Log in.
export function DisabledSessionCard() {
  const { setSession } = useAuthSessionActions();
  const navigate = useNavigate();
  const isInWindow = isViewerWindowPath(useLocation().pathname);

  function logInAsSomeoneElse() {
    setSession({ status: "unauthenticated" });
    navigate("/login", { replace: true });
  }

  return (
    <AuthResultCard icon={Lock} message="This account cannot access PSL." title="Can't sign in" tone="warn">
      {isInWindow ? null : (
        <button className="button psl-button-wide" onClick={logInAsSomeoneElse} type="button">
          Log in as someone else
        </button>
      )}
    </AuthResultCard>
  );
}

// A session that failed to load (#753).
export function FailedSessionCard({ message }: { message: string }) {
  const { refreshSession } = useAuthSessionActions();
  // One retry at a time from this card; the shell keeps only the latest session check's answer.
  const [isRetrying, setIsRetrying] = useState(false);

  async function retrySession() {
    setIsRetrying(true);
    try {
      await refreshSession();
    } finally {
      setIsRetrying(false);
    }
  }

  return (
    <AuthResultCard message={message} title="Couldn't load your session">
      <div className="psl-auth-actions">
        <button
          className="button is-primary psl-button-tall"
          disabled={isRetrying}
          onClick={() => void retrySession()}
          type="button"
        >
          {isRetrying ? "Trying again" : "Try again"}
        </button>
      </div>
    </AuthResultCard>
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
