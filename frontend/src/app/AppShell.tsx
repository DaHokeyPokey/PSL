import { createContext, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, matchPath, Outlet, useLocation, useNavigate, type Location } from "react-router-dom";

import { loadCurrentUser, logoutUser, setSessionRequestHandler } from "../api/auth";
import { ApiClientError, setUnauthenticatedHandler, setWriteGate } from "../api/client";
import { loadProfile, loadSignInProfile, type ProfileCurrentSeason } from "../api/profile";
import type { SandboxStatus } from "../api/sandbox";
import { listNotifications } from "../api/seasons";
import { canAccessAdminPortal, canAccessCommissionerPortal } from "../auth/permissions";
import {
  type MagicSymbolClass,
  type MagicSymbolToneClass
} from "../components/MagicSymbol";
import { UnreadBadge, unreadBadgeCount } from "../components/UnreadBadge";
import type { AuthSessionState, CurrentUser, CurrentUserSession } from "../types/auth";
import { AuthSessionContext, currentOrUpcomingSeason, type MenuProfile } from "./AuthSessionContext";
import { setViewerTimeZone } from "./formatTime";
import { playerName } from "./playerName";
import { useReloadOnNewBuild } from "./reloadOnNewBuild";
import { ViewerWindowFrame, viewerWindowTitle } from "./viewerWindows";
import { buildKey } from "./reloadOnPreloadError";
import { SandboxToolbar, SandboxToolbarPlaceholder } from "./SandboxToolbar";
import { syncSandboxClock } from "./sandboxClock";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { FallbackImage } from "../components/FallbackImage";
import { NavigationSuccessToast } from "../components/NavigationSuccessToast";
import { SignInForm } from "../components/SignInForm";
import { useConfirmAction } from "../components/useConfirmAction";
import {
  currentUnsavedChanges,
  leaveWarningMessage,
  type UnsavedChanges
} from "../components/useUnsavedChangesWarning";
import { MatchLoading, MatchShell } from "../features/schedule/MatchShell";

type NavbarPageConfig = {
  iconClass: MagicSymbolClass;
  manaClass: MagicSymbolToneClass;
  // A phone's header shows this in place of the title, as the mockups do (#790).
  shortTitle?: string;
  title: string;
};

export const NavbarTitleContext = createContext<(title: string | null) => void>(() => undefined);
// "true" when this browser's last profile answer had a current or upcoming season, else "false": only then does the
// nav hold the Season link's place while the profile loads, so a seasonless player's nav never moves (#687).
export const SEASON_LINK_STORAGE_KEY = "psl.nav.lastProfileHadSeason";

// The sign-in pages, which have the sign-in mockup's own background (#750).
const SIGN_IN_PATHS = ["/login", "/signup", "/reset-password", "/verification-required", "/verify-email"];

const SESSION_ENDED_MESSAGE = "Your session ended. Sign in again.";
const SESSION_CHECK_FAILED_MESSAGE = "Couldn't check who's signed in. Try again.";

// Who a check of who is signed in found, and the tab's leave-and-return count when it was sent: the writes it lets go
// (#941). No signed-in player has a null id, so NO_CONFIRMATION lets none go.
type WriteConfirmation = { epoch: number; userId: string | null };
const NO_CONFIRMATION: WriteConfirmation = { epoch: 0, userId: null };

// Whoever a session is signed in as, verified or not: the return check and the write gate follow them (#941). Which
// pages they may open still follows the session's status.
function signedInUser(session: AuthSessionState): CurrentUser | null {
  return "user" in session ? (session.user ?? null) : null;
}

// A write the shell's check of who is signed in refused unsent (#941).
function isRefusedWrite(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === "session_check_failed";
}

export function AppShell() {
  const [session, setSessionState] = useState<AuthSessionState>({ status: "loading" });
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  // The unsaved changes of a page whose session the server ended: the page stays, out of reach, under the sign-in step
  // until the player signs in again or the session ends (#939). Set through keepUnsaved, so the ref the 401 handler
  // reads is always the same.
  const [keptUnsaved, setKeptUnsaved] = useState<UnsavedChanges | null>(null);
  const keptUnsavedRef = useRef<UnsavedChanges | null>(null);
  const keepUnsaved = useCallback((unsaved: UnsavedChanges | null) => {
    keptUnsavedRef.current = unsaved;
    setKeptUnsaved(unsaved);
  }, []);
  // Set while the step's sign-in request is out: its answer sets a session cookie, so Leave waits for it.
  const [isSigningInAgain, setIsSigningInAgain] = useState(false);
  // How many requests that can end or replace the session are out (a sign-out, a password change or reset, a session
  // check): the step waits for their answers, so no sign-in races one for the cookie (#939).
  const [sessionRequestsOut, setSessionRequestsOut] = useState(0);
  // The same count, for the return-to-tab check, which reads it before the next render (#941).
  const sessionRequestsOutRef = useRef(0);
  useEffect(() => {
    setSessionRequestHandler(() => {
      setSessionRequestsOut(++sessionRequestsOutRef.current);
      return () => setSessionRequestsOut(--sessionRequestsOutRef.current);
    });
    return () => setSessionRequestHandler(null);
  }, []);
  // Bumped to start the page over, so another account never gets the kept page's edits (#939).
  const [pageKey, setPageKey] = useState(0);
  const signInAgainHeadingId = useId();
  const { awaitingRequest, cancelAction, confirmAction, confirmElements, showSuccess } = useConfirmAction();
  // Signing in is its own confirmation: going from signed out to signed in says who it is (#361).
  const previousSessionStatusRef = useRef(session.status);
  useEffect(() => {
    if (previousSessionStatusRef.current === "unauthenticated" && session.status === "authenticated") {
      showSuccess(`Signed in as ${session.user.username}.`);
    }
    previousSessionStatusRef.current = session.status;
  }, [session, showSuccess]);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [menuProfile, setMenuProfile] = useState<MenuProfile | null>(null);
  // Set when this signed-in period's latest menu profile load failed; it ends the Season link's held slot (#687).
  const [menuProfileFailed, setMenuProfileFailed] = useState(false);
  // The menu's unread count, "" until this open's load answers or when it fails (#690).
  const [menuUnreadBadge, setMenuUnreadBadge] = useState("");
  // Bumped by each menu open, so only the latest open's count shows.
  const menuUnreadLoadRef = useRef(0);
  const [navbarTitleOverride, setNavbarTitleOverride] = useState<{
    pathname: string;
    title: string;
  } | null>(null);
  // undefined until this signed-in period's status check answers; null when the sandbox is off or the check failed.
  const [sandboxStatus, setSandboxStatus] = useState<SandboxStatus | null | undefined>(undefined);
  const location = useLocation();
  const navigate = useNavigate();
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const navMenuRef = useRef<HTMLDivElement | null>(null);
  const navButtonRef = useRef<HTMLButtonElement | null>(null);
  // Phones fold the top bar's links into a menu button (#691). It keeps the location it opened on, so every move
  // shuts it, Back to that same page included: each navigation gives a new location.
  const [navOpenLocation, setNavOpenLocation] = useState<Location | null>(null);
  const isNavOpen = navOpenLocation === location;
  // Bumped by each menu profile load or sync and each change of signed-in user, so only the latest
  // profile answer shows, and only to the user it was loaded for.
  const menuLoadRef = useRef(0);
  const menuUserIdRef = useRef<string | null>(null);
  // Set with each session change, so a request sees the session it starts in. The period is bumped with each
  // change of signed-in user, signing out and in again included, so a late 401 ends only its own period (#589).
  const isSignedInRef = useRef(false);
  const sessionPeriodRef = useRef(0);
  // Bumped by each session check and each session change, so a check's answer is kept only when nothing newer came
  // since: an older Try again's late failure never replaces a session loaded, signed in or signed out after it (#753).
  const sessionCheckRef = useRef(0);
  // Bumped by each check of who is signed in, so a return-to-tab check's answer counts only when no newer check started;
  // a change of signed-in user ends it through the period. A same-player update (a profile save) leaves it be (#941).
  const identityCheckRef = useRef(0);
  // Bumped by each leave of the tab and each return to it, so a check is known by the tab's state when it was sent.
  const tabEpochRef = useRef(0);
  const lastTabEventRef = useRef<"leave" | "return" | null>(null);
  const lastReturnEpochRef = useRef(0);
  // Who the latest check (or sign-in) found signed in, and the tab's state when it was sent: the writes it lets go.
  const confirmedRef = useRef<WriteConfirmation>(NO_CONFIRMATION);
  // Whoever this tab is signed in as, verified or not (signedInUser).
  const tabUserIdRef = useRef<string | null>(null);
  // Paths match as the router matches them: in any case, with or without a trailing slash (#684).
  const isHomePage = matchPath("/home", location.pathname) !== null;
  const isVaultPage = isVaultPath(location.pathname) || isSeasonVaultPath(location.pathname);
  useReloadOnNewBuild(buildKey);

  // Every session change goes through here: times show in the user's profile zone, or the browser's
  // when there is none or no one is signed in. Set before the new session renders. A check passes the tab's state when
  // it was sent, so another player it finds lets writes go only as a check sent then would (#941).
  const setSession = useCallback((nextSession: AuthSessionState, checkedAtEpoch = tabEpochRef.current) => {
    setViewerTimeZone("user" in nextSession ? (nextSession.user?.timezone ?? null) : null);
    sessionCheckRef.current += 1;
    isSignedInRef.current = nextSession.status === "authenticated";
    const nextTabUserId = signedInUser(nextSession)?.id ?? null;
    if (nextTabUserId !== tabUserIdRef.current) {
      tabUserIdRef.current = nextTabUserId;
      confirmedRef.current = { epoch: checkedAtEpoch, userId: nextTabUserId };
      sessionPeriodRef.current += 1;
    }
    const nextUserId = nextSession.status === "authenticated" ? nextSession.user.id : null;
    if (nextUserId !== menuUserIdRef.current) {
      // A new signed-in period (or none) starts with no menu profile and no pending menu load, the user menu shut with
      // no unread count coming, and no sandbox status, so nothing of the last player's shows for the next (#941).
      menuUserIdRef.current = nextUserId;
      menuLoadRef.current += 1;
      menuUnreadLoadRef.current += 1;
      sessionPeriodRef.current += 1;
      setMenuProfile(null);
      setMenuProfileFailed(false);
      setMenuUnreadBadge("");
      setIsUserMenuOpen(false);
      setSandboxStatus(undefined);
      // Signing out or another account ends the sign-in step over a kept page; an update to the same user (a profile
      // save) is not a sign-in, so the step stays (#939).
      keepUnsaved(null);
    }
    setSessionState(nextSession);
  }, [keepUnsaved]);

  // A 401 while signed in means the server ended the session (#589): sign out here too, and the guard
  // sends the player to sign in. Signed out (the sign-in pages, the first session check) a 401 stays the page's own.
  // Each request keeps the period it started in: a late 401 from an ended period leaves a new sign-in alone.
  // A page with unsaved changes stays instead, under the sign-in step, so they aren't dropped unasked (#939); once that
  // step is open, it is the answer to every later 401.
  useEffect(() => {
    setUnauthenticatedHandler(() => {
      const period = sessionPeriodRef.current;
      const startedSignedIn = isSignedInRef.current;
      return () => {
        if (startedSignedIn && sessionPeriodRef.current === period && !keptUnsavedRef.current) {
          const unsaved = currentUnsavedChanges();
          if (unsaved) {
            keepUnsaved(unsaved);
          } else {
            setSession({ message: SESSION_ENDED_MESSAGE, status: "unauthenticated" });
          }
        }
      };
    });
    return () => setUnauthenticatedHandler(null);
  }, [keepUnsaved, setSession]);

  // The shell's own open step (Logout's) spoke for the session that ended and names its page's changes: the sign-in step
  // takes its place, so it can't sign out whoever signs in next (#939). A step already running finishes first, and only
  // a failed one, open again with its error, is closed here.
  useEffect(() => {
    if (keptUnsaved && awaitingRequest) {
      cancelAction();
    }
  }, [awaitingRequest, cancelAction, keptUnsaved]);
  // The same rule for a return to the tab that finds another player (#941), which reads the step when its answer lands.
  const awaitingRequestRef = useRef(awaitingRequest);
  useEffect(() => {
    awaitingRequestRef.current = awaitingRequest;
  });

  const refreshSession = useCallback(async () => {
    const identityCheckId = ++identityCheckRef.current;
    confirmedRef.current = NO_CONFIRMATION;
    const epoch = tabEpochRef.current;
    const checkId = ++sessionCheckRef.current;
    const nextSession = await loadCurrentUser();
    if (sessionCheckRef.current === checkId) {
      setSession(nextSession, epoch);
      const checkedUser = signedInUser(nextSession);
      if (identityCheckRef.current === identityCheckId && checkedUser) {
        confirmedRef.current = { epoch, userId: checkedUser.id };
      }
    }
    return nextSession;
  }, [setSession]);

  // Another tab may have signed out and someone else in, whose cookie this tab's requests would carry (#941): each return
  // to the tab asks who is signed in. One check at a time, not under the sign-in step (which it would close under the
  // player's typing) nor while a request that can end or replace the session is out; a return while one is out asks
  // again once it answers, as that answer was true when it was sent. Nobody signed in is a 401, which the handler above
  // answers as for any request.
  // A write goes out only for the player who made it, confirmed by the latest check (or the sign-in since), which must
  // have started after the tab's latest leave (a blur or a hide) and return (a focus or a show) (AID-963); a check
  // starting voids the last one's confirmation, and one that fails leaves none. Otherwise it waits for the
  // check that is out, or starts one, and is refused unsent unless that check confirms that player; a refused write
  // fails with SESSION_CHECK_FAILED_MESSAGE, so the page keeps its edit for a try that checks again.
  const sessionCheckOutRef = useRef<Promise<void> | null>(null);
  useEffect(() => {
    async function checkOnce(): Promise<void> {
      const epoch = tabEpochRef.current;
      const checkId = ++identityCheckRef.current;
      // The cookie may have changed since the last check, also with no leave between, so its answer lets no write go.
      confirmedRef.current = NO_CONFIRMATION;
      const period = sessionPeriodRef.current;
      const nextSession = await loadCurrentUser();
      const nextUser = signedInUser(nextSession);
      // An answer a newer check or a session change has overtaken confirms no one.
      if (identityCheckRef.current !== checkId || sessionPeriodRef.current !== period) {
        return;
      }
      // The 401 handler above ends only a verified session, so a tab not verified yet that finds nobody signed in (a 401)
      // signs out here, its open step closed. A failure (a 500, no network) confirms no one and changes nothing.
      if (nextSession.status === "unauthenticated" && !isSignedInRef.current) {
        if (awaitingRequestRef.current) {
          cancelAction();
        }
        setSession({ message: SESSION_ENDED_MESSAGE, status: "unauthenticated" });
        return;
      }
      if (!nextUser) {
        return;
      }
      // Another player, verified or not: one who hasn't verified gets Verify your email.
      if (nextUser.id !== tabUserIdRef.current) {
        // Another player gets the page anew, as a sign-in as them through the step does (#939): the edits are dropped.
        const dropped = currentUnsavedChanges() ? " Changes that weren't saved were dropped." : "";
        // The shell's own step (Logout's) spoke for the first player, so confirming it can't sign out this one; a step
        // already running finishes.
        if (awaitingRequestRef.current) {
          cancelAction();
        }
        setPageKey((key) => key + 1);
        setSession(nextSession);
        showSuccess(`Signed in as ${nextUser.username} in another tab.${dropped}`);
      }
      confirmedRef.current = { epoch, userId: nextUser.id };
    }

    function startCheck(): Promise<void> {
      const check = (async () => {
        let epoch: number;
        do {
          epoch = tabEpochRef.current;
          await checkOnce();
        } while (lastReturnEpochRef.current > epoch && tabUserIdRef.current && !keptUnsavedRef.current);
        sessionCheckOutRef.current = null;
      })();
      sessionCheckOutRef.current = check;
      return check;
    }

    // Each event of a leave or a return (blur and hide, focus and show) counts once.
    function onLeave() {
      if (lastTabEventRef.current !== "leave") {
        lastTabEventRef.current = "leave";
        tabEpochRef.current += 1;
      }
    }
    function onReturn() {
      if (lastTabEventRef.current !== "return") {
        lastTabEventRef.current = "return";
        lastReturnEpochRef.current = ++tabEpochRef.current;
      }
      if (
        tabUserIdRef.current &&
        !keptUnsavedRef.current &&
        !sessionCheckOutRef.current &&
        sessionRequestsOutRef.current === 0
      ) {
        void startCheck();
      }
    }
    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        onReturn();
      } else {
        onLeave();
      }
    }
    window.addEventListener("focus", onReturn);
    window.addEventListener("blur", onLeave);
    document.addEventListener("visibilitychange", onVisibilityChange);
    // Not for a signed-out tab's sign-in, nor the sign-in step's, which follows a session the server ended.
    setWriteGate(() => {
      const userId = tabUserIdRef.current;
      if (!userId || keptUnsavedRef.current) {
        return undefined;
      }
      const period = sessionPeriodRef.current;
      const isConfirmed = () =>
        sessionPeriodRef.current === period &&
        confirmedRef.current.epoch === tabEpochRef.current &&
        confirmedRef.current.userId === userId;
      if (isConfirmed()) {
        return undefined;
      }
      return (sessionCheckOutRef.current ?? startCheck()).then(() => {
        if (!isConfirmed()) {
          throw new ApiClientError(null, {
            error: { code: "session_check_failed", message: SESSION_CHECK_FAILED_MESSAGE }
          });
        }
      });
    });
    return () => {
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("blur", onLeave);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      setWriteGate(null);
    };
  }, [cancelAction, setSession, showSuccess]);

  const loadMenuProfile = useCallback(async (load: () => Promise<MenuProfile>) => {
    const loadId = ++menuLoadRef.current;
    try {
      const profile = await load();
      if (menuLoadRef.current === loadId) {
        setMenuProfile({ avatarUrl: profile.avatarUrl, currentSeason: profile.currentSeason });
      }
    } catch {
      // Keep the last loaded profile; a failed first load leaves the menu without one.
      if (menuLoadRef.current === loadId) {
        setMenuProfileFailed(true);
      }
    }
  }, []);

  // A profile the Profile page just saved is newer than any menu load still in flight.
  const syncMenuProfile = useCallback((profile: MenuProfile) => {
    menuLoadRef.current += 1;
    setMenuProfile({ avatarUrl: profile.avatarUrl, currentSeason: profile.currentSeason });
  }, []);

  // A season joined or left since changes the Season link.
  const refreshMenuProfile = useCallback(() => {
    void loadMenuProfile(loadSignInProfile);
  }, [loadMenuProfile]);

  // Each signed-in period loads the menu profile once, so the button shows the picture and the top bar
  // its Season link at once.
  const authenticatedUserId = session.status === "authenticated" ? session.user.id : null;
  useEffect(() => {
    if (authenticatedUserId) {
      void loadMenuProfile(loadSignInProfile);
    }
  }, [authenticatedUserId, loadMenuProfile]);

  // Each profile answer says whether the next page load holds the Season link's place.
  useEffect(() => {
    if (menuProfile) {
      storeProfileHadSeason(currentSeasonPath(menuProfile.currentSeason) !== null);
    }
  }, [menuProfile]);

  useEffect(() => {
    let isMounted = true;
    const checkId = ++sessionCheckRef.current;
    const epoch = tabEpochRef.current;

    void loadCurrentUser().then((nextSession) => {
      if (isMounted && sessionCheckRef.current === checkId) {
        setSession(nextSession, epoch);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [setSession]);

  // The sandbox status route needs a signed-in user: check once per signed-in period. Leaving
  // "authenticated" or another player's session (#941) ends the period, so a late answer is ignored and the next
  // sign-in checks again.
  useEffect(() => {
    if (!authenticatedUserId) {
      return;
    }
    let isCurrent = true;
    void syncSandboxClock(() => isCurrent).then((status) => {
      if (isCurrent) {
        setSandboxStatus(status);
      }
    });
    return () => {
      isCurrent = false;
    };
  }, [authenticatedUserId]);

  useEffect(() => {
    const theme = "dark";
    document.documentElement.setAttribute("data-psl-theme", theme);
    // Bulma follows the device's light/dark setting unless its data-theme pins the scheme.
    document.documentElement.setAttribute("data-theme", theme);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("psl-document-vault", isVaultPage);

    return () => {
      document.documentElement.classList.remove("psl-document-vault");
    };
  }, [isVaultPage]);

  useEffect(() => {
    if (session.status !== "authenticated") {
      setIsUserMenuOpen(false);
      setSandboxStatus(undefined);
    }
  }, [session.status]);

  useEffect(() => {
    setIsUserMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!isUserMenuOpen) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      if (
        profileMenuRef.current &&
        event.target instanceof Node &&
        !profileMenuRef.current.contains(event.target)
      ) {
        setIsUserMenuOpen(false);
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsUserMenuOpen(false);
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [isUserMenuOpen]);

  // The phone menu lies over the page (#790): a tap outside it or Escape shuts it, as the user menu does. Escape from
  // inside it gives the keyboard back to the menu button. Pointer events, so a finger's tap counts as a mouse's.
  useEffect(() => {
    if (!isNavOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (
        target instanceof Node &&
        !navMenuRef.current?.contains(target) &&
        !navButtonRef.current?.contains(target)
      ) {
        setNavOpenLocation(null);
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (document.activeElement instanceof Node && navMenuRef.current?.contains(document.activeElement)) {
          navButtonRef.current?.focus();
        }
        setNavOpenLocation(null);
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [isNavOpen]);

  // Pages get the latest handleLogout under one identity, so the context doesn't change with every render.
  const handleLogoutRef = useRef(handleLogout);
  useEffect(() => {
    handleLogoutRef.current = handleLogout;
  });
  const signOut = useCallback(() => handleLogoutRef.current(), []);

  const menuCurrentSeason = menuProfile?.currentSeason ?? null;
  const authContext = useMemo(
    () => ({
      currentSeason: menuCurrentSeason,
      refreshMenuProfile,
      refreshSession,
      session,
      setSession,
      signOut,
      syncMenuProfile
    }),
    [menuCurrentSeason, refreshMenuProfile, refreshSession, session, setSession, signOut, syncMenuProfile]
  );
  // A viewer's own window (#475) has its slim header instead of the navbar, and no sandbox toolbar (#524).
  const isViewerWindow = matchPath({ path: "/window", end: false }, location.pathname) !== null;
  const navbarPage = getNavbarPageConfig(location.pathname);
  // A members-only page (one with a navbar title) keeps its navbar through the session check, its controls' places held
  // and no one's data in it, so the header does not drop in when the check answers (#770).
  const isSessionPending = session.status === "loading";
  const showNavbar =
    !isViewerWindow &&
    (session.status === "authenticated" ||
      session.status === "unverified" ||
      (isSessionPending && navbarPage !== null));
  const routeSeasonName = routeSeasonNameFromState(location.state);
  const seasonVaultTitle = isSeasonVaultPath(location.pathname) ? routeSeasonName : null;
  // The season page names its season in its own header band, so its top bar says just "Season" (#704).
  const seasonRouteTitle =
    isSeasonRoutePath(location.pathname) && !isSeasonPagePath(location.pathname) ? routeSeasonName : null;
  // Until the check answers, the route's title only: a reload keeps the history entry's saved season name (#770).
  const navbarTitle = isSessionPending
    ? navbarPage?.title
    : navbarTitleOverride && navbarTitleOverride.pathname === location.pathname
      ? navbarTitleOverride.title
      : seasonVaultTitle ?? seasonRouteTitle ?? navbarPage?.title;
  const navbarShortTitle = navbarTitle === navbarPage?.title ? navbarPage?.shortTitle : undefined;
  // Home's hero name is its h1 once Home shows (D-216); until then the title stays the page's one h1 (#684).
  const NavbarTitleTag = isHomePage && session.status === "authenticated" ? "p" : "h1";
  const setNavbarTitle = useCallback(
    (title: string | null) => {
      setNavbarTitleOverride(title ? { pathname: location.pathname, title } : null);
    },
    [location.pathname]
  );
  const mainClassName = [
    "psl-main",
    isHomePage ? "psl-main-home" : null,
    isVaultPage ? "psl-main-vault" : null
  ]
    .filter(Boolean)
    .join(" ");
  const isSignInPage = SIGN_IN_PATHS.some((path) => matchPath(path, location.pathname));
  const appClassName = [
    "psl-app",
    isVaultPage ? "psl-app-vault" : null,
    isSignInPage ? "psl-app-sign-in" : null
  ]
    .filter(Boolean)
    .join(" ");

  function handleLogout() {
    setIsUserMenuOpen(false);
    const unsaved = currentUnsavedChanges();
    async function signOut() {
      setIsLoggingOut(true);
      const period = sessionPeriodRef.current;
      try {
        await logoutUser();
      } catch (error) {
        // Refused unsent because someone else is signed in now, or nobody (#941): no one of this step's is left to sign out.
        if (isRefusedWrite(error) && sessionPeriodRef.current !== period) {
          return null;
        }
        // Signed out only once the server ended the session; a 401 says it already had (#940).
        if (!(error instanceof ApiClientError && error.status === 401)) {
          throw new Error("Sign out failed. Try again.");
        }
      } finally {
        setIsLoggingOut(false);
      }
      // Only now: a failed sign-out stays on the page with the edits, and its leave warning still asks.
      unsaved?.allowLeaving();
      setSession({ status: "unauthenticated" });
      navigate("/login", { replace: true });
    }
    // Signing out confirms first; the message shows on the sign-in page, which keeps this shell (#361).
    // With unsaved changes, it asks the page's leave warning instead: Stay keeps the session and the edits.
    confirmAction(
      unsaved
        ? {
            cancelLabel: "Stay",
            confirmLabel: "Leave without saving",
            danger: true,
            message: leaveWarningMessage(unsaved.label),
            run: signOut,
            success: "Signed out.",
            title: "Leave without saving?"
          }
        : { confirmLabel: "Sign out", message: "Sign out?", run: signOut, success: "Signed out.", title: "Sign out" }
    );
  }

  // The kept page stays only for the account that made its edits; anyone else gets the page anew (#939). Checked against
  // who is signed in when the answer lands, so even a late answer never keeps another account's page.
  function handleSignedInAgain(nextSession: CurrentUserSession) {
    if (nextSession.status !== "authenticated" || nextSession.user.id !== menuUserIdRef.current) {
      setPageKey((key) => key + 1);
    }
    // A new period, so a late 401 from a request of the ended session leaves this sign-in alone.
    sessionPeriodRef.current += 1;
    keepUnsaved(null);
    setSession(nextSession);
    if (nextSession.status === "authenticated") {
      showSuccess(`Signed in as ${nextSession.user.username}.`);
    }
  }

  async function handleUserMenuToggle() {
    const isOpening = !isUserMenuOpen;
    setIsUserMenuOpen(isOpening);
    // One menu at a time: a keyboard press opens this one without the tap outside that shuts the phone menu (#790).
    setNavOpenLocation(null);

    // Every open loads the profile again, so a season joined or a picture changed since shows, and the unread count.
    if (isOpening && session.status === "authenticated") {
      void loadMenuProfile(loadProfile);
      // On Profile the menu leaves Notifications out, so there is no count to load.
      if (currentMenuSection(location.pathname) !== "profile") {
        await loadMenuUnreadBadge();
      }
    }
  }

  // The same unread list Home's count reads (#690); no page asks for it until the menu opens.
  async function loadMenuUnreadBadge() {
    const loadId = ++menuUnreadLoadRef.current;
    setMenuUnreadBadge("");
    try {
      const { items, pagination } = await listNotifications({ status: "unread" });
      if (menuUnreadLoadRef.current === loadId) {
        setMenuUnreadBadge(unreadBadgeCount(items, pagination.hasMore));
      }
    } catch {
      // Notifications shows without a count.
    }
  }

  function handleUserMenuMouseLeave() {
    setIsUserMenuOpen(false);
  }

  function handleUserMenuNavigation(path: string) {
    setIsUserMenuOpen(false);
    navigate(path);
  }

  const avatarLabel =
    session.status === "authenticated"
      ? playerName(session.user)
      : session.status === "unverified" && session.user
        ? playerName(session.user)
        : "PSL";
  const seasonPath = menuProfile ? currentSeasonPath(menuProfile.currentSeason) : null;
  const seasonState = menuProfile ? currentSeasonState(menuProfile.currentSeason) : undefined;
  const seasonLinkLabel = seasonState?.seasonName ? `Season: ${seasonState.seasonName}` : "Season";
  const isOnCurrentSeason =
    seasonPath !== null && matchPath({ path: seasonPath, end: false }, location.pathname) !== null;
  const menuItems =
    session.status === "authenticated"
      ? buildUserMenuItems({
          currentPath: location.pathname,
          unreadBadge: menuUnreadBadge,
          user: session.user
        })
      : [];

  return (
    <AuthSessionContext.Provider value={authContext}>
      <div className={appClassName} inert={keptUnsaved !== null}>
        {showNavbar ? (
          <nav
            className={`navbar league-navbar psl-navbar${navbarPage ? " psl-navbar-page" : ""}`}
            aria-label="main navigation"
          >
            <div className="navbar-brand">
              <Link className="navbar-item psl-navbar-brand-link" to="/home" aria-label="Home">
                <img
                  alt="PSL league symbol"
                  className="psl-navbar-brand-image"
                  height="96"
                  src="/psl-symbol.png"
                  width="96"
                />
              </Link>
              {/* Screens under 1024px fold the links below behind this button (#691, AID-703); wider ones hide it. */}
              {session.status === "authenticated" ? (
                <button
                  aria-controls="psl-primary-destinations"
                  aria-expanded={isNavOpen}
                  aria-label="Menu"
                  className="button psl-navbar-burger"
                  onClick={() => {
                    setNavOpenLocation(isNavOpen ? null : location);
                    // One menu at a time, as the user menu's button does (#790).
                    setIsUserMenuOpen(false);
                  }}
                  ref={navButtonRef}
                  type="button"
                >
                  <span aria-hidden="true">☰</span>
                </button>
              ) : isSessionPending ? (
                <span aria-hidden="true" className="button psl-navbar-burger psl-navbar-item-placeholder" />
              ) : null}
            </div>

            {navbarTitle ? (
              <NavbarTitleTag className="psl-navbar-page-title league-title">
                {navbarShortTitle ? (
                  <>
                    <span className="psl-navbar-title-long">{navbarTitle}</span>
                    <span aria-hidden="true" className="psl-navbar-title-short">
                      {navbarShortTitle}
                    </span>
                  </>
                ) : (
                  navbarTitle
                )}
              </NavbarTitleTag>
            ) : null}

            <div className="navbar-menu is-active">
              {session.status === "authenticated" ? (
                <div
                  aria-label="Primary destinations"
                  className={`navbar-start${isNavOpen ? " is-open" : ""}`}
                  id="psl-primary-destinations"
                  ref={navMenuRef}
                  role="navigation"
                >
                  <Link
                    aria-current={isHomePage ? "page" : undefined}
                    aria-label="Go to Home"
                    className="navbar-item"
                    to="/home"
                  >
                    Home
                  </Link>
                  <Link
                    aria-current={matchPath("/profile", location.pathname) ? "page" : undefined}
                    aria-label="Go to Profile"
                    className="navbar-item"
                    to="/profile"
                  >
                    Profile
                  </Link>
                  {seasonPath ? (
                    <Link
                      aria-current={isOnCurrentSeason ? "page" : undefined}
                      aria-label={seasonLinkLabel}
                      className="navbar-item"
                      state={seasonState}
                      title={seasonLinkLabel}
                      to={seasonPath}
                    >
                      Season
                    </Link>
                  ) : menuProfile === null && !menuProfileFailed && lastProfileHadSeason() ? (
                    // Holds the link's place until the profile says if there is a season, so nothing moves (#687).
                    <span aria-hidden="true" className="navbar-item psl-navbar-item-placeholder">
                      Season
                    </span>
                  ) : null}
                  <Link
                    // The current season's workspace marks the Season link instead.
                    aria-current={isVaultPage && !isOnCurrentSeason ? "page" : undefined}
                    aria-label="Go to Vault / Deck Builder"
                    className="navbar-item"
                    to="/vault"
                  >
                    Vault / Deck Builder
                  </Link>
                </div>
              ) : isSessionPending ? (
                // The links' places; Season's only when its slot above would be held (#687).
                <div aria-hidden="true" className="navbar-start">
                  {["Home", "Profile", ...(lastProfileHadSeason() ? ["Season"] : []), "Vault / Deck Builder"].map(
                    (label) => (
                      <span className="navbar-item psl-navbar-item-placeholder" key={label}>
                        {label}
                      </span>
                    )
                  )}
                </div>
              ) : null}
              <div className="navbar-end">
                <div className="navbar-item">
                  <div
                    className={`psl-profile-menu${isUserMenuOpen ? " is-open" : ""}`}
                    ref={profileMenuRef}
                  >
                    {isSessionPending ? (
                      <span aria-hidden="true" className="button psl-avatar-button psl-navbar-item-placeholder" />
                    ) : (
                      <button
                        aria-expanded={isUserMenuOpen}
                        aria-haspopup="menu"
                        aria-label="Open user menu"
                        className="button psl-avatar-button"
                        onClick={() => void handleUserMenuToggle()}
                        type="button"
                      >
                        <FallbackImage
                          alt=""
                          className="psl-avatar-image"
                          fallback={
                            <span aria-hidden="true" className="psl-avatar-initials">
                              {avatarInitials(avatarLabel)}
                            </span>
                          }
                          src={menuProfile?.avatarUrl ?? null}
                        />
                      </button>
                    )}

                    {isUserMenuOpen ? (
                      <div className="psl-profile-menu-list" onMouseLeave={handleUserMenuMouseLeave} role="menu">
                        {menuItems.map((item) => (
                          <button
                            // The count is named in words, not read as a bare number.
                            aria-label={item.badge ? `${item.label}, ${item.badge} unread` : undefined}
                            className="psl-profile-menu-item"
                            key={item.label}
                            onClick={() => handleUserMenuNavigation(item.path)}
                            role="menuitem"
                            type="button"
                          >
                            {item.label}
                            <UnreadBadge count={item.badge ?? ""} />
                          </button>
                        ))}
                        <div className="psl-profile-menu-divider" />
                        <button
                          className="psl-profile-menu-item"
                          disabled={isLoggingOut}
                          onClick={handleLogout}
                          role="menuitem"
                          type="button"
                        >
                          {isLoggingOut ? "Logging out" : "Logout"}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          </nav>
        ) : null}
        {!isViewerWindow && session.status === "authenticated" && sandboxStatus ? (
          // Keyed by player, so its picks start over with another player's status (#941).
          <SandboxToolbar key={sandboxStatus.currentUserId} status={sandboxStatus} />
        ) : null}
        {!isViewerWindow && session.status === "authenticated" && sandboxStatus === undefined ? (
          <SandboxToolbarPlaceholder />
        ) : null}
        <main className={mainClassName}>
          <div className="container">
            <NavbarTitleContext.Provider value={setNavbarTitle}>
              <Suspense
                fallback={
                  isSeasonMatchPath(location.pathname) ? (
                    <MatchShell busy>
                      <MatchLoading />
                    </MatchShell>
                  ) : (
                    <RouteLoadingState windowTitle={isViewerWindow ? viewerWindowTitle(location.pathname) : null} />
                  )
                }
              >
                <NavigationSuccessToast />
                <Outlet key={pageKey} />
                {/* After the page, so Sign out's confirm step opens over any dialog the page has open (#361). */}
                {confirmElements}
              </Suspense>
            </NavbarTitleContext.Provider>
          </div>
        </main>
      </div>
      {/* Outside the inert shell, over the kept page and any dialog it has open. No Escape: sign in or leave. A request
          that can end or replace the session and is still out (a confirmed Sign out, a password change) decides first:
          its answer ends the session (Log in) or, failing, gives way to this step, so no sign-in races it. */}
      <ConfirmationDialog
        actions={
          <button
            className="button is-danger"
            disabled={isSigningInAgain}
            onClick={() => setSession({ message: SESSION_ENDED_MESSAGE, status: "unauthenticated" })}
            type="button"
          >
            Leave without saving
          </button>
        }
        headingId={signInAgainHeadingId}
        isOpen={keptUnsaved !== null && sessionRequestsOut === 0}
        title="Sign in again"
      >
        <p>
          {`Your session ended. Sign in again to keep your unsaved changes to ${keptUnsaved?.label}, then save them.`}
        </p>
        <SignInForm idPrefix="sign-in-again" onPendingChange={setIsSigningInAgain} onSignedIn={handleSignedInAgain} />
      </ConfirmationDialog>
    </AuthSessionContext.Provider>
  );
}

// A window's loading line sits in the window's frame, under its title (#755).
function RouteLoadingState({ windowTitle }: { windowTitle: string | null }) {
  const status = (
    <div aria-label="Loading page…" aria-live="polite" className="box psl-route-loading" role="status">
      Loading page…
    </div>
  );
  return windowTitle ? (
    <ViewerWindowFrame title={windowTitle}>{status}</ViewerWindowFrame>
  ) : (
    <section aria-busy="true" className="section psl-page-section">
      {status}
    </section>
  );
}

function routeSeasonNameFromState(state: unknown): string | null {
  if (typeof state !== "object" || state === null || !("seasonName" in state)) {
    return null;
  }

  const seasonName = (state as { seasonName?: unknown }).seasonName;
  return typeof seasonName === "string" && seasonName.trim() ? seasonName : null;
}

export function getNavbarPageConfig(pathname: string): NavbarPageConfig | null {
  if (matchPath("/home", pathname)) {
    return {
      iconClass: "ms-w",
      manaClass: "mana-white",
      shortTitle: "PSL",
      title: "Progressive Sealed League"
    };
  }

  if (matchPath("/profile", pathname)) {
    return {
      iconClass: "ms-w",
      manaClass: "mana-white",
      title: "Profile"
    };
  }

  if (isVaultPath(pathname)) {
    return {
      iconClass: "ms-r",
      manaClass: "mana-red",
      title: "Vault / Deck Builder"
    };
  }

  if (isSeasonVaultPath(pathname)) {
    return {
      iconClass: "ms-r",
      manaClass: "mana-red",
      title: "Season Pool / Decks"
    };
  }

  if (isSeasonPagePath(pathname) || isSeasonMatchPath(pathname)) {
    return {
      iconClass: "ms-u",
      manaClass: "mana-blue",
      title: "Season"
    };
  }

  if (isSeasonRoutePath(pathname)) {
    return {
      iconClass: "ms-u",
      manaClass: "mana-blue",
      title: "Season / Playoffs"
    };
  }

  if (matchPath("/season-invites", pathname)) {
    return {
      iconClass: "ms-w",
      manaClass: "mana-white",
      title: "Season Invite"
    };
  }

  if (isCommissionerPath(pathname)) {
    return {
      iconClass: "ms-c",
      manaClass: "mana-commander",
      title: "Commissioner portal"
    };
  }

  if (isAdminPath(pathname)) {
    return {
      iconClass: "ms-planeswalker",
      manaClass: "mana-planeswalker",
      title: "Admin portal"
    };
  }

  return null;
}

function isVaultPath(pathname: string): boolean {
  return matchPath({ path: "/vault", end: false }, pathname) !== null;
}

function isSeasonVaultPath(pathname: string): boolean {
  return /^\/seasons\/[^/]+\/season-vault-deck-builder(?:\/|$)/i.test(pathname);
}

// The season page itself, not its match, playoff or workspace pages.
function isSeasonPagePath(pathname: string): boolean {
  return matchPath("/seasons/:seasonId", pathname) !== null;
}

// A match's page, titled Season until its season's name loads (#792).
function isSeasonMatchPath(pathname: string): boolean {
  return matchPath("/seasons/:seasonId/matches/:matchId", pathname) !== null;
}

function isSeasonRoutePath(pathname: string): boolean {
  return /^\/seasons\/[^/]+(?:\/|$)/i.test(pathname);
}

function isCommissionerPath(pathname: string): boolean {
  return matchPath({ path: "/commissioner", end: false }, pathname) !== null;
}

function isAdminPath(pathname: string): boolean {
  return matchPath({ path: "/admin", end: false }, pathname) !== null;
}

function currentMenuSection(pathname: string): "admin" | "commissioner" | "profile" | null {
  if (matchPath("/profile", pathname)) {
    return "profile";
  }

  if (isCommissionerPath(pathname)) {
    return "commissioner";
  }

  if (isAdminPath(pathname)) {
    return "admin";
  }

  return null;
}

function currentSeasonPath(currentSeason: ProfileCurrentSeason): string | null {
  const season = currentOrUpcomingSeason(currentSeason);
  return season ? `/seasons/${season.seasonId}` : null;
}

// Blocked storage only means the Season link's place is not held while the profile loads.
function lastProfileHadSeason(): boolean {
  try {
    return window.localStorage.getItem(SEASON_LINK_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function storeProfileHadSeason(hadSeason: boolean): void {
  try {
    window.localStorage.setItem(SEASON_LINK_STORAGE_KEY, String(hadSeason));
  } catch {
    // Nothing to do: see lastProfileHadSeason.
  }
}

function currentSeasonState(currentSeason: ProfileCurrentSeason): { seasonName: string | null } {
  return { seasonName: currentSeason.seasonName };
}

function buildUserMenuItems({
  currentPath,
  unreadBadge,
  user
}: {
  currentPath: string;
  unreadBadge: string;
  user: CurrentUser;
}) {
  const currentSection = currentMenuSection(currentPath);
  type UserMenuItem = {
    badge?: string;
    label: string;
    path: string;
  };

  // Home, Profile, Season and Vault / Deck Builder are the top bar's links, so they are not here (#690). Commissioner and
  // Admin show to whom Home shows their tiles. On Profile, its own buttons open Notifications and Settings.
  const items: Array<UserMenuItem | null> = [
    !canAccessCommissionerPortal(user) || currentSection === "commissioner"
      ? null
      : { label: "Commissioner", path: "/commissioner" },
    !canAccessAdminPortal(user) || currentSection === "admin" ? null : { label: "Admin", path: "/admin" },
    currentSection === "profile"
      ? null
      : { badge: unreadBadge, label: "Notifications", path: "/profile?tab=notifications" },
    currentSection === "profile" ? null : { label: "Settings", path: "/profile?tab=settings" }
  ];

  return items.filter((item): item is UserMenuItem => item !== null);
}

function avatarInitials(value: string): string {
  const tokens = value
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2);

  if (tokens.length === 0) {
    return "PS";
  }

  return tokens.map((token) => token[0]?.toUpperCase() ?? "").join("");
}
