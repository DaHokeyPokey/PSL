import {
  Database,
  Home,
  LogIn,
  LogOut,
  Search,
  ShieldCheck,
  Trophy,
  UserPlus
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, Outlet, useNavigate } from "react-router-dom";

import { loadCurrentUser, logoutUser } from "../api/auth";
import type { AuthSessionState } from "../types/auth";
import { AuthSessionContext } from "./AuthSessionContext";

export function AppShell() {
  const [session, setSession] = useState<AuthSessionState>({ status: "loading" });
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const navigate = useNavigate();

  const refreshSession = useCallback(async () => {
    const nextSession = await loadCurrentUser();
    setSession(nextSession);
    return nextSession;
  }, []);

  useEffect(() => {
    let isMounted = true;

    void loadCurrentUser().then((nextSession) => {
      if (isMounted) {
        setSession(nextSession);
      }
    });

    return () => {
      isMounted = false;
    };
  }, []);

  const authContext = useMemo(
    () => ({ refreshSession, session, setSession }),
    [refreshSession, session]
  );

  async function handleLogout() {
    setIsLoggingOut(true);
    try {
      await logoutUser();
    } finally {
      setSession({ status: "unauthenticated" });
      setIsLoggingOut(false);
      navigate("/login", { replace: true });
    }
  }

  return (
    <AuthSessionContext.Provider value={authContext}>
      <div className="psl-app">
        <header className="navbar psl-navbar" aria-label="main navigation">
          <div className="navbar-brand">
            <Link className="navbar-item psl-brand" to="/home">
              <ShieldCheck aria-hidden="true" size={22} />
              <span>PSL</span>
            </Link>
          </div>
          <nav className="navbar-menu is-active">
            <div className="navbar-start">
              <Link className="navbar-item" to="/home">
                <Home aria-hidden="true" size={18} />
                <span>Home</span>
              </Link>
              {session.status === "authenticated" ? (
                <Link className="navbar-item" to="/cards">
                  <Search aria-hidden="true" size={18} />
                  <span>Cards</span>
                </Link>
              ) : null}
              {session.status === "authenticated" ? (
                <Link className="navbar-item" to="/leagues">
                  <Trophy aria-hidden="true" size={18} />
                  <span>Leagues</span>
                </Link>
              ) : null}
              {session.status === "authenticated" && session.user.roles.includes("admin") ? (
                <Link className="navbar-item" to="/admin/scryfall-sync">
                  <Database aria-hidden="true" size={18} />
                  <span>Scryfall sync</span>
                </Link>
              ) : null}
            </div>
            <div className="navbar-end">
              <div className="navbar-item psl-session-label">{sessionLabel(session)}</div>
              <NavActions
                isLoggingOut={isLoggingOut}
                onLogout={handleLogout}
                session={session}
              />
            </div>
          </nav>
        </header>
        <main className="psl-main">
          <div className="container">
            <SessionNotice session={session} />
            <Outlet />
          </div>
        </main>
      </div>
    </AuthSessionContext.Provider>
  );
}

function NavActions({
  isLoggingOut,
  onLogout,
  session
}: {
  isLoggingOut: boolean;
  onLogout: () => void;
  session: AuthSessionState;
}) {
  if (session.status === "authenticated" || session.status === "unverified") {
    return (
      <div className="navbar-item psl-navbar-actions">
        <button
          className="button is-light is-small"
          disabled={isLoggingOut}
          onClick={onLogout}
          type="button"
        >
          <LogOut aria-hidden="true" size={16} />
          <span>{isLoggingOut ? "Logging out" : "Log out"}</span>
        </button>
      </div>
    );
  }

  return (
    <div className="navbar-item psl-navbar-actions">
      <Link className="button is-light is-small" to="/login">
        <LogIn aria-hidden="true" size={16} />
        <span>Log in</span>
      </Link>
      <Link className="button is-primary is-small" to="/signup">
        <UserPlus aria-hidden="true" size={16} />
        <span>Sign up</span>
      </Link>
    </div>
  );
}

function SessionNotice({ session }: { session: AuthSessionState }) {
  if (session.status === "loading") {
    return (
      <div className="notification is-info is-light" role="status">
        Loading your PSL session...
      </div>
    );
  }

  if (session.status === "error") {
    return <div className="notification is-warning is-light">{session.message}</div>;
  }

  if (session.status === "unauthenticated") {
    return <div className="notification is-link is-light">Sign in to continue.</div>;
  }

  if (session.status === "unverified") {
    return <div className="notification is-warning is-light">Verify your email to continue.</div>;
  }

  if (session.status === "disabled") {
    return <div className="notification is-danger is-light">This account cannot access PSL.</div>;
  }

  return null;
}

function sessionLabel(session: AuthSessionState): string {
  if (session.status === "authenticated") {
    return `Signed in as ${session.user.displayName ?? session.user.username}`;
  }

  if (session.status === "unverified" && session.user) {
    return `Signed in as ${session.user.displayName ?? session.user.username}`;
  }

  if (session.status === "loading") {
    return "Checking session";
  }

  return "Not signed in";
}
