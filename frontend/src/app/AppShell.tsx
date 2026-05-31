import {
  Archive,
  Bell,
  Bug,
  Check,
  ExternalLink,
  LogOut,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Trophy,
  UserCheck
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Outlet, useNavigate } from "react-router-dom";

import { loadCurrentUser, logoutUser } from "../api/auth";
import { ApiClientError } from "../api/client";
import {
  approveSeasonJoinRequest,
  archiveNotification,
  listNotifications,
  markNotificationRead
} from "../api/seasons";
import type { SeasonNotification } from "../api/seasons";
import {
  ADMIN_PORTAL_PERMISSIONS,
  COMMISSIONER_PORTAL_PERMISSIONS,
  hasAnyPermission,
} from "../auth/permissions";
import type { AuthSessionState } from "../types/auth";
import { AuthSessionContext } from "./AuthSessionContext";

const ADMIN_NOTIFICATION_PERMISSIONS = [
  "audit.read",
  "role_management.read",
  "scryfall_sync.read",
  "site_health.read",
  "user_management.read"
];

const COMMISSIONER_NOTIFICATION_TYPES = new Set([
  "invite_capacity_failed",
  "invite_declined",
  "season_join_request"
]);

type PslTheme = "dark" | "light";

const THEME_STORAGE_KEY = "psl-theme";
const PROFILE_MENU_CLOSE_DELAY_MS = 120;
const LAST_COMMISSIONER_PORTAL_PATH_STORAGE_KEY = "psl-last-commissioner-portal-path";
const COMMISSIONER_PORTAL_PATH_PATTERN =
  /^\/commissioner\/seasons\/[^/]+(?:\/(?:archives|disputes|participants|playoffs|schedule|settings))?$/;

export function AppShell() {
  const [session, setSession] = useState<AuthSessionState>({ status: "loading" });
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [theme, setTheme] = useState<PslTheme>(() => readStoredTheme());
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

  const canViewAdminPortal =
    session.status === "authenticated" &&
    hasAnyPermission(session.user.permissions, ADMIN_PORTAL_PERMISSIONS);
  const canViewCommissionerPortal =
    session.status === "authenticated" &&
    hasAnyPermission(session.user.permissions, COMMISSIONER_PORTAL_PERMISSIONS);
  const commissionerPortalPath = canViewCommissionerPortal
    ? readStoredCommissionerPortalPath() ?? "/commissioner"
    : "/commissioner";

  return (
    <AuthSessionContext.Provider value={authContext}>
      <div className="psl-app">
        <header className="navbar psl-navbar" aria-label="main navigation">
          <div className="navbar-brand">
            {session.status === "authenticated" ? (
              <Link className="navbar-item psl-brand" aria-label="PSL" to="/profile">
                <ShieldCheck aria-hidden="true" size={22} />
                <span>PSL</span>
              </Link>
            ) : (
              <div className="navbar-item psl-brand" aria-label="PSL">
                <ShieldCheck aria-hidden="true" size={22} />
                <span>PSL</span>
              </div>
            )}
          </div>
          <nav className="navbar-menu is-active">
            <div className="navbar-start">
              {session.status === "authenticated" ? (
                <Link className="navbar-item" to="/cards">
                  <Search aria-hidden="true" size={18} />
                  <span>Cards</span>
                </Link>
              ) : null}
              {canViewCommissionerPortal ? (
                <Link className="navbar-item" to={commissionerPortalPath}>
                  <Trophy aria-hidden="true" size={18} />
                  <span>Commissioner portal</span>
                </Link>
              ) : null}
              {canViewAdminPortal ? (
                <Link className="navbar-item" to="/admin">
                  <ShieldCheck aria-hidden="true" size={18} />
                  <span>Admin portal</span>
                </Link>
              ) : null}
            </div>
            <div className="navbar-end">
              <NavActions
                isLoggingOut={isLoggingOut}
                onLogout={handleLogout}
                onToggleTheme={handleToggleTheme}
                session={session}
                theme={theme}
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
  onToggleTheme,
  session,
  theme
}: {
  isLoggingOut: boolean;
  onLogout: () => void;
  onToggleTheme: () => void;
  session: AuthSessionState;
  theme: PslTheme;
}) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuCloseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      clearMenuCloseTimer();
    };
  }, []);

  function clearMenuCloseTimer() {
    if (menuCloseTimerRef.current !== null) {
      window.clearTimeout(menuCloseTimerRef.current);
      menuCloseTimerRef.current = null;
    }
  }

  function scheduleMenuClose() {
    clearMenuCloseTimer();
    menuCloseTimerRef.current = window.setTimeout(() => {
      setIsMenuOpen(false);
      menuCloseTimerRef.current = null;
    }, PROFILE_MENU_CLOSE_DELAY_MS);
  }

  if (session.status === "authenticated" || session.status === "unverified") {
    const initials = session.user ? userInitials(session.user.displayName, session.user.username) : "?";
    const canLoadNotifications = session.status === "authenticated";
    const canViewAdminNotifications =
      session.status === "authenticated" &&
      hasAnyPermission(session.user.permissions, ADMIN_NOTIFICATION_PERMISSIONS);
    const canViewCommissionerPortal =
      session.status === "authenticated" &&
      hasAnyPermission(session.user.permissions, COMMISSIONER_PORTAL_PERMISSIONS);
    const canViewAdminPortal =
      session.status === "authenticated" &&
      hasAnyPermission(session.user.permissions, ADMIN_PORTAL_PERMISSIONS);
    const commissionerPortalPath = readStoredCommissionerPortalPath() ?? "/commissioner";

    return (
      <div className="navbar-item psl-navbar-actions">
        <div
          className={`psl-profile-menu ${isMenuOpen ? "is-open" : ""}`}
          onMouseEnter={clearMenuCloseTimer}
          onMouseLeave={scheduleMenuClose}
          onPointerEnter={clearMenuCloseTimer}
          onPointerLeave={scheduleMenuClose}
        >
          <button
            aria-expanded={isMenuOpen}
            aria-haspopup="menu"
            aria-label="Open user menu"
            className="button psl-avatar-button"
            disabled={isLoggingOut}
            onClick={() => {
              clearMenuCloseTimer();
              setIsMenuOpen((current) => !current);
            }}
            type="button"
          >
            <span aria-hidden="true">{initials}</span>
          </button>
          {isMenuOpen ? (
            <div className="psl-profile-menu-list" role="menu">
              {canLoadNotifications ? (
                <>
                  <ProfileNotificationsMenu
                    canViewAdminNotifications={canViewAdminNotifications}
                    isOpen={isMenuOpen}
                  />
                  <div className="psl-profile-menu-divider" />
                </>
              ) : null}
              <ProfileThemeMenuItem onToggle={onToggleTheme} theme={theme} />
              <button className="psl-profile-menu-item" disabled role="menuitem" type="button">
                <Settings aria-hidden="true" size={16} />
                <span>Account settings</span>
              </button>
              <button className="psl-profile-menu-item" disabled role="menuitem" type="button">
                <SlidersHorizontal aria-hidden="true" size={16} />
                <span>Site settings</span>
              </button>
              {canViewCommissionerPortal ? (
                <Link className="psl-profile-menu-item" role="menuitem" to={commissionerPortalPath}>
                  <Trophy aria-hidden="true" size={16} />
                  <span>Commissioner portal</span>
                </Link>
              ) : (
                <button className="psl-profile-menu-item" disabled role="menuitem" type="button">
                  <Trophy aria-hidden="true" size={16} />
                  <span>Commissioner portal</span>
                </button>
              )}
              {canViewAdminPortal ? (
                <Link className="psl-profile-menu-item" role="menuitem" to="/admin">
                  <ShieldCheck aria-hidden="true" size={16} />
                  <span>Admin portal</span>
                </Link>
              ) : (
                <button className="psl-profile-menu-item" disabled role="menuitem" type="button">
                  <ShieldCheck aria-hidden="true" size={16} />
                  <span>Admin portal</span>
                </button>
              )}
              <button className="psl-profile-menu-item" disabled role="menuitem" type="button">
                <Bug aria-hidden="true" size={16} />
                <span>Report a bug</span>
              </button>
              <button
                className="psl-profile-menu-item"
                disabled={isLoggingOut}
                onClick={onLogout}
                role="menuitem"
                type="button"
              >
                <LogOut aria-hidden="true" size={16} />
                <span>{isLoggingOut ? "Logging out" : "Log out"}</span>
              </button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return null;
}

function ProfileThemeMenuItem({ onToggle, theme }: { onToggle: () => void; theme: PslTheme }) {
  const isLight = theme === "light";
  const Icon = isLight ? Sun : Moon;

  return (
    <button
      aria-checked={isLight}
      className="psl-profile-menu-item psl-profile-theme-item"
      onClick={onToggle}
      role="menuitemcheckbox"
      type="button"
    >
      <span className="psl-profile-theme-label">
        <Icon aria-hidden="true" size={16} />
        <span>Light mode</span>
      </span>
      <span aria-hidden="true" className="psl-profile-theme-toggle">
        <span />
      </span>
    </button>
  );
}

function readStoredTheme(): PslTheme {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function readStoredCommissionerPortalPath(): string | null {
  try {
    const storedPath = window.localStorage.getItem(LAST_COMMISSIONER_PORTAL_PATH_STORAGE_KEY);
    return storedPath && COMMISSIONER_PORTAL_PATH_PATTERN.test(storedPath) ? storedPath : null;
  } catch {
    return null;
  }
}

function ProfileNotificationsMenu({
  canViewAdminNotifications,
  isOpen
}: {
  canViewAdminNotifications: boolean;
  isOpen: boolean;
}) {
  const [notifications, setNotifications] = useState<SeasonNotification[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void listNotifications({ limit: 100, status: "unread" })
      .then((response) => {
        if (isMounted) {
          setNotifications(response.items);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeProfileError(caught, "We could not load notifications."));
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [isOpen]);

  async function handleMarkRead(notificationId: string) {
    setError(null);
    setSuccess(null);
    try {
      const updated = await markNotificationRead(notificationId);
      setNotifications((current) =>
        current.filter((notification) => notification.id !== updated.id)
      );
    } catch (caught) {
      setError(safeProfileError(caught, "We could not update this notification."));
    }
  }

  async function handleArchive(notificationId: string) {
    setError(null);
    setSuccess(null);
    try {
      const updated = await archiveNotification(notificationId);
      setNotifications((current) =>
        current.filter((notification) => notification.id !== updated.id)
      );
    } catch (caught) {
      setError(safeProfileError(caught, "We could not archive this notification."));
    }
  }

  async function handleApproveJoinRequest(notification: SeasonNotification) {
    if (!notification.seasonId || !notification.resourceId) {
      setError("We could not identify this join request.");
      return;
    }

    setError(null);
    setSuccess(null);
    try {
      await approveSeasonJoinRequest(notification.seasonId, notification.resourceId);
      setSuccess("Join request approved.");
    } catch (caught) {
      setError(safeProfileError(caught, "We could not approve this join request."));
    }
  }

  const groupedNotifications = groupNotifications(notifications);
  const visibleGroups = [
    {
      key: "season",
      notifications: groupedNotifications.season,
      title: "Season notifications"
    },
    {
      key: "commissioner",
      notifications: groupedNotifications.commissioner,
      title: "Commissioner notifications"
    },
    {
      key: "admin",
      notifications: canViewAdminNotifications ? groupedNotifications.admin : [],
      title: "Admin notifications"
    }
  ].filter((group) => group.notifications.length > 0);
  const unreadCount = notifications.length;

  return (
    <section className="psl-profile-notifications" aria-labelledby="profile-notifications-menu-heading">
      <div className="psl-profile-notifications-header">
        <span className="psl-profile-notifications-title" id="profile-notifications-menu-heading">
          <Bell aria-hidden="true" size={16} />
          <span>Notifications</span>
        </span>
        {unreadCount > 0 ? (
          <span className="psl-notification-badge" aria-label={unreadLabel(unreadCount)}>
            {unreadCount}
          </span>
        ) : null}
      </div>

      {isLoading ? (
        <div className="psl-profile-notifications-status" role="status">
          Loading notifications...
        </div>
      ) : null}
      {error ? <div className="psl-profile-notifications-error">{error}</div> : null}
      {success ? (
        <div className="psl-profile-notifications-success" role="status">
          {success}
        </div>
      ) : null}
      {!isLoading && !error && unreadCount === 0 ? (
        <p className="psl-profile-notifications-empty">No unread notifications.</p>
      ) : null}
      {!isLoading && !error && visibleGroups.length > 0 ? (
        <div className="psl-profile-notification-groups">
          {visibleGroups.map((group) => (
            <NotificationGroup
              key={group.key}
              notifications={group.notifications}
              onApproveJoinRequest={handleApproveJoinRequest}
              onArchive={handleArchive}
              onMarkRead={handleMarkRead}
              title={group.title}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function NotificationGroup({
  notifications,
  onApproveJoinRequest,
  onArchive,
  onMarkRead,
  title
}: {
  notifications: SeasonNotification[];
  onApproveJoinRequest: (notification: SeasonNotification) => void;
  onArchive: (notificationId: string) => void;
  onMarkRead: (notificationId: string) => void;
  title: string;
}) {
  return (
    <section className="psl-profile-notification-group">
      <h3 className="psl-profile-notification-group-title">{title}</h3>
      <div className="psl-profile-notification-list">
        {notifications.map((notification) => (
          <article
            aria-label={notification.title}
            className="psl-profile-notification-item"
            key={notification.id}
            role="region"
          >
            <div className="psl-profile-notification-copy">
              <h4>{notification.title}</h4>
              {notification.body ? <p>{notification.body}</p> : null}
              {notification.type === "season_invite" ? (
                <p>Open the invite email link to accept or decline.</p>
              ) : null}
            </div>
            <div className="psl-profile-notification-actions">
              {notification.seasonId ? (
                <Link
                  className="button is-small is-light"
                  to={`/seasons/${encodeURIComponent(notification.seasonId)}`}
                >
                  <ExternalLink aria-hidden="true" size={16} />
                  <span>View season</span>
                </Link>
              ) : null}
              {notification.resourceType === "season_join_request" ? (
                <button
                  className="button is-small is-primary"
                  onClick={() => onApproveJoinRequest(notification)}
                  type="button"
                >
                  <UserCheck aria-hidden="true" size={16} />
                  <span>Approve join request</span>
                </button>
              ) : null}
              {notification.status === "unread" ? (
                <button
                  className="button is-small is-primary is-light"
                  onClick={() => onMarkRead(notification.id)}
                  type="button"
                >
                  <Check aria-hidden="true" size={16} />
                  <span>Mark read</span>
                </button>
              ) : null}
              <button
                className="button is-small is-light"
                onClick={() => onArchive(notification.id)}
                type="button"
              >
                <Archive aria-hidden="true" size={16} />
                <span>Archive</span>
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function userInitials(displayName: string | null, username: string): string {
  const source = displayName?.trim() || username.trim();
  const parts = source.split(/\s+/).filter(Boolean);

  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }

  return source.slice(0, 2).toUpperCase();
}

function groupNotifications(notifications: SeasonNotification[]): {
  admin: SeasonNotification[];
  commissioner: SeasonNotification[];
  season: SeasonNotification[];
} {
  return notifications.reduce(
    (groups, notification) => {
      const group = notificationGroup(notification);
      groups[group].push(notification);
      return groups;
    },
    { admin: [], commissioner: [], season: [] } as {
      admin: SeasonNotification[];
      commissioner: SeasonNotification[];
      season: SeasonNotification[];
    }
  );
}

function notificationGroup(notification: SeasonNotification): "admin" | "commissioner" | "season" {
  const metadataScope = notificationMetadataScope(notification);

  if (
    metadataScope === "admin" ||
    notification.type.startsWith("admin_") ||
    notification.resourceType?.startsWith("admin_")
  ) {
    return "admin";
  }

  if (
    metadataScope === "commissioner" ||
    COMMISSIONER_NOTIFICATION_TYPES.has(notification.type)
  ) {
    return "commissioner";
  }

  return "season";
}

function notificationMetadataScope(notification: SeasonNotification): string | null {
  const scope = notification.metadata.scope;
  const notificationScope = notification.metadata.notificationScope;

  if (typeof scope === "string") {
    return scope;
  }

  if (typeof notificationScope === "string") {
    return notificationScope;
  }

  return null;
}

function unreadLabel(count: number): string {
  return `${count} unread ${count === 1 ? "notification" : "notifications"}`;
}

function safeProfileError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}
