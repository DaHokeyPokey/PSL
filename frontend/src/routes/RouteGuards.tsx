import { useState } from "react";
import { Navigate, Outlet, useLocation, type Path } from "react-router-dom";

import { useAuthSession } from "../app/AuthSessionContext";
import { hasAnyPermission, hasPermission } from "../auth/permissions";

export function RequireAuthenticated() {
  const session = useAuthSession();
  const location = useLocation();
  // Only a visitor who arrived logged out comes back here; someone who just logged out starts over.
  const [wasAuthenticated, setWasAuthenticated] = useState(false);
  if (session.status === "authenticated" && !wasAuthenticated) {
    setWasAuthenticated(true);
  }

  if (session.status === "loading") {
    return <RouteStatus message="Checking your PSL session..." />;
  }

  if (session.status === "unauthenticated") {
    return <Navigate replace state={wasAuthenticated ? undefined : { from: location }} to="/login" />;
  }

  if (session.status === "unverified") {
    return <Navigate replace to="/verification-required" />;
  }

  if (session.status === "disabled") {
    return <RouteStatus message="This account cannot access PSL." tone="danger" />;
  }

  if (session.status === "error") {
    return <RouteStatus message={session.message} tone="warning" />;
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

export function RequirePermission({ permission }: { permission: string }) {
  const session = useAuthSession();

  if (session.status === "loading") {
    return <RouteStatus message="Checking your PSL session..." />;
  }

  if (session.status !== "authenticated") {
    return <RouteStatus message="You do not have permission to view this page." tone="warning" />;
  }

  if (!hasPermission(session.user.permissions, permission)) {
    return <RouteStatus message="You do not have permission to view this page." tone="warning" />;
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
  message,
  tone = "info"
}: {
  message: string;
  tone?: "danger" | "info" | "warning";
}) {
  return (
    <section className="section psl-page-section">
      <div className={`notification is-${tone} is-light`} role="status">
        {message}
      </div>
    </section>
  );
}
