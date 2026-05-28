import {
  Database,
  LogOut,
  Search,
  ShieldCheck,
  Trophy,
  UserRound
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
            <Link className="navbar-item psl-brand" to={brandPath(session)}>
              <ShieldCheck aria-hidden="true" size={22} />
              <span>PSL</span>
            </Link>
          </div>
          <nav className="navbar-menu is-active">
            <div className="navbar-start">
              {session.status === "authenticated" ? (
                <Link className="navbar-item" to="/profile">
                  <UserRound aria-hidden="true" size={18} />
                  <span>Profile</span>
                </Link>
              ) : null}
              {session.status === "authenticated" ? (
                <Link className="navbar-item" to="/cards">
                  <Search aria-hidden="true" size={18} />
                  <span>Cards</span>
                </Link>
              ) : null}
              {session.status === "authenticated" ? (
                <Link className="navbar-item" to="/seasons">
                  <Trophy aria-hidden="true" size={18} />
                  <span>Seasons</span>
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

  return null;
}

function brandPath(session: AuthSessionState): string {
  if (session.status === "authenticated") {
    return "/profile";
  }

  if (session.status === "unverified") {
    return "/verification-required";
  }

  return "/login";
}
