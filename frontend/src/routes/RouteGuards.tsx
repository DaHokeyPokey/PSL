import { useState } from "react";
import { Navigate, Outlet, useLocation, type Path } from "react-router-dom";

import { useAuthSession } from "../app/AuthSessionContext";
import { isViewerWindowPath, ViewerWindowFrame, viewerWindowTitle } from "../app/viewerWindows";
import { hasAnyPermission } from "../auth/permissions";
import { DisabledSessionCard, FailedSessionCard } from "../features/auth/AuthResultCard";

export function RequireAuthenticated() {
  const session = useAuthSession();
  const location = useLocation();
  // Only a visitor who arrived logged out comes back here; after a logout or a disabled account (#753), the next sign-in
  // starts over.
  const [startsOver, setStartsOver] = useState(false);
  if ((session.status === "authenticated" || session.status === "disabled") && !startsOver) {
    setStartsOver(true);
  }

  if (session.status === "loading") {
    return <RouteStatus message="Checking your PSL session..." />;
  }

  if (session.status === "unauthenticated") {
    // A session the server ended says why on the sign-in page, and signing in comes back here (#589).
    const state = session.message
      ? { from: location, infoMessage: session.message }
      : startsOver
        ? undefined
        : { from: location };
    return <Navigate replace state={state} to="/login" />;
  }

  if (session.status === "unverified") {
    return <Navigate replace to="/verification-required" />;
  }

  if (session.status === "disabled") {
    return <DisabledSessionCard />;
  }

  if (session.status === "error") {
    return <FailedSessionCard message={session.message} />;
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
    return <DisabledSessionCard />;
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

export function RouteStatus({ message, tone = "info" }: { message: string; tone?: "info" | "warning" }) {
  const { pathname } = useLocation();
  const status = (
    <div className={`notification is-${tone} is-light`} role="status">
      {message}
    </div>
  );
  // A window keeps its frame and title around the message, not a bare page (#755).
  if (isViewerWindowPath(pathname)) {
    return <ViewerWindowFrame title={viewerWindowTitle(pathname)}>{status}</ViewerWindowFrame>;
  }
  return <section className="section psl-page-section">{status}</section>;
}
