import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";

import { loadCurrentUser, logoutUser } from "../api/auth";
import type { AuthSessionState } from "../types/auth";
import { AuthSessionContext } from "./AuthSessionContext";

type PslTheme = "dark" | "light";

const THEME_STORAGE_KEY = "psl-theme";

export function AppShell() {
  const [session, setSession] = useState<AuthSessionState>({ status: "loading" });
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [theme, setTheme] = useState<PslTheme>(() => readStoredTheme());
  const location = useLocation();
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

  useEffect(() => {
    document.documentElement.setAttribute("data-psl-theme", theme);

    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Theme persistence is a convenience; the live selection still applies.
    }
  }, [theme]);

  const authContext = useMemo(
    () => ({ refreshSession, session, setSession }),
    [refreshSession, session]
  );
  const showNavbar = session.status === "authenticated" || session.status === "unverified";
  const isVaultRoute = location.pathname === "/vault" || location.pathname.startsWith("/vault/");

  function handleToggleTheme() {
    setTheme((current) => (current === "dark" ? "light" : "dark"));
  }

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
        {showNavbar ? (
          <nav
            className={`navbar league-navbar psl-navbar${isVaultRoute ? " psl-navbar-vault" : ""}`}
            aria-label="main navigation"
          >
            <div className="navbar-brand">
              <Link className="navbar-item psl-navbar-brand-link" to="/home" aria-label={isVaultRoute ? "Home" : undefined}>
                {isVaultRoute ? (
                  <span className="psl-navbar-brand-symbol mana-red">
                    <i
                      aria-hidden="true"
                      className="ms ms-r ms-cost ms-shadow psl-mana-icon psl-navbar-brand-icon"
                    />
                  </span>
                ) : (
                  <strong>PSL</strong>
                )}
              </Link>
            </div>

            {isVaultRoute ? (
              <h1 className="psl-navbar-page-title league-title">Vault / Deck Builder</h1>
            ) : null}

            <div className="navbar-menu is-active">
              <div className="navbar-end">
                <div className="navbar-item">
                  <button className="button theme-toggle" onClick={handleToggleTheme} type="button">
                    {theme === "dark" ? "Light Mode" : "Dark Mode"}
                  </button>
                </div>

                <div className="navbar-item">
                  <button
                    className="button logout-button"
                    disabled={isLoggingOut}
                    onClick={handleLogout}
                    type="button"
                  >
                    {isLoggingOut ? "Logging out" : "Logout"}
                  </button>
                </div>
              </div>
            </div>
          </nav>
        ) : null}
        <main className="psl-main">
          <div className="container">
            <Outlet />
          </div>
        </main>
      </div>
    </AuthSessionContext.Provider>
  );
}

function readStoredTheme(): PslTheme {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}
