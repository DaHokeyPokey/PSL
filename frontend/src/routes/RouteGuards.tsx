import { useState, type ReactNode } from "react";
import { Navigate, Outlet, useLocation, type Path } from "react-router-dom";

import { useAuthSession, useAuthSessionActions } from "../app/AuthSessionContext";
import { isViewerWindowPath, ViewerWindowFrame, viewerWindowTitle } from "../app/viewerWindows";
import { hasAnyPermission } from "../auth/permissions";

export function RequireAuthenticated() {
  const session = useAuthSession();
  const { refreshSession } = useAuthSessionActions();
  const location = useLocation();
  // Only a visitor who arrived logged out comes back here; someone who just logged out starts over.
  const [wasAuthenticated, setWasAuthenticated] = useState(false);
  // One retry at a time, so a late failed retry cannot replace a session that has since recovered.
  const [isRetrying, setIsRetrying] = useState(false);
  if (session.status === "authenticated" && !wasAuthenticated) {
    setWasAuthenticated(true);
  }

  async function retrySession() {
    setIsRetrying(true);
    try {
      await refreshSession();
    } finally {
      setIsRetrying(false);
    }
  }

  if (session.status === "loading") {
    return <RouteStatus message="Checking your PSL session..." />;
  }

  if (session.status === "unauthenticated") {
    // A session the server ended says why on the sign-in page, and signing in comes back here (#589).
    const state = session.message
      ? { from: location, successMessage: session.message }
      : wasAuthenticated
        ? undefined
        : { from: location };
    return <Navigate replace state={state} to="/login" />;
  }

  if (session.status === "unverified") {
    return <Navigate replace to="/verification-required" />;
  }

  if (session.status === "disabled") {
    return <RouteStatus message="This account cannot access PSL." tone="danger" />;
  }

  if (session.status === "error") {
    return (
      <RouteStatus message={session.message} tone="warning">
        <button
          className="button is-primary"
          disabled={isRetrying}
          onClick={() => void retrySession()}
          type="button"
        >
          {isRetrying ? "Trying again" : "Try again"}
        </button>
      </RouteStatus>
    );
  }

  return <Outlet />;
}

function pathAfterLogin(state: unknown): string {
  const from = (state as { from?: Partial<Path> } | null)?.from;
  const path = `${from?.pathname ?? ""}${from?.search ?? ""}${from?.hash ?? ""}`;
  // "//host" is protocol-relative, so it would leave this site.
  return path.startsWith("/") && !path.startsWith("//") ? path : "/home";
}

export function RedirectAuthenticated() {
  const session = useAuthSession();
  const location = useLocation();

  if (session.status === "loading") {
    return <RouteStatus message="Checking your PSL session..." />;
  }

  if (session.status === "authenticated") {
    return <Navigate replace to={pathAfterLogin(location.state)} />;
  }

  if (session.status === "unverified") {
    return <Navigate replace to="/verification-required" />;
  }

  if (session.status === "disabled") {
    return <RouteStatus message="This account cannot access PSL." tone="danger" />;
  }

  return <Outlet />;
}

export function RequireAnyPermission({
  allowedRoles = [],
  permissions
}: {
  allowedRoles?: readonly string[];
  permissions: readonly string[];
}) {
  const session = useAuthSession();

  if (session.status === "loading") {
    return <RouteStatus message="Checking your PSL session..." />;
  }

  if (session.status !== "authenticated") {
    return <RouteStatus message="You do not have permission to view this page." tone="warning" />;
  }

  const hasAllowedRole = allowedRoles.some((role) => session.user.roles.includes(role));

  if (!hasAllowedRole && !hasAnyPermission(session.user.permissions, permissions)) {
    return <RouteStatus message="You do not have permission to view this page." tone="warning" />;
  }

  return <Outlet />;
}

function RouteStatus({
  children,
  message,
  tone = "info"
}: {
  children?: ReactNode;
  message: string;
  tone?: "danger" | "info" | "warning";
}) {
  const { pathname } = useLocation();
  const status = (
    <>
      <div className={`notification is-${tone} is-light`} role="status">
        {message}
      </div>
      {children}
    </>
  );
  // A window keeps its frame and title around the message, not a bare page (#755).
  if (isViewerWindowPath(pathname)) {
    return <ViewerWindowFrame title={viewerWindowTitle(pathname)}>{status}</ViewerWindowFrame>;
  }
  return <section className="section psl-page-section">{status}</section>;
}
