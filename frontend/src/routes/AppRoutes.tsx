import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { useAuthSession } from "../app/AuthSessionContext";
import { AppShell } from "../app/AppShell";
import { ADMIN_PORTAL_PERMISSIONS, COMMISSIONER_PORTAL_PERMISSIONS } from "../auth/permissions";
import { AdminPortalPage } from "../features/admin/AdminPortalPage";
import { LoginPage } from "../features/auth/LoginPage";
import { ResetPasswordPage } from "../features/auth/ResetPasswordPage";
import { SignupPage } from "../features/auth/SignupPage";
import { VerificationRequiredPage } from "../features/auth/VerificationRequiredPage";
import { CommissionerPortalPage } from "../features/commissioner/CommissionerPortalPage";
import { SeasonVaultDeckBuilderPage } from "../features/decks/SeasonVaultDeckBuilderPage";
import { HomePage } from "../features/home/HomePage";
import { PlayoffBracketPage, RegularSeasonSnapshotPage } from "../features/playoffs/PlayoffViews";
import { ProfilePage } from "../features/profile/ProfilePage";
import { SeasonMatchPage } from "../features/schedule/ScheduleViews";
import { SeasonDetailPage } from "../features/seasons/SeasonDetailPage";
import { SeasonInvitePage } from "../features/seasons/SeasonInvitePage";
import { SeasonPage } from "../features/seasons/SeasonPage";
import { VaultDeckBuilderPage } from "../features/vault/VaultDeckBuilderPage";
import {
  RedirectAuthenticated,
  RequireAnyPermission,
  RequireAuthenticated
} from "./RouteGuards";

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<Navigate replace to="/login" />} />
        <Route element={<RedirectAuthenticated />}>
          <Route path="login" element={<LoginPage />} />
          <Route path="reset-password" element={<ResetPasswordPage />} />
          <Route path="signup" element={<SignupPage />} />
        </Route>
        <Route path="verification-required" element={<VerificationRequiredPage />} />
        <Route path="verify-email" element={<VerificationRequiredPage />} />
        <Route element={<RequireAuthenticated />}>
          <Route path="home" element={<HomePage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="seasons/:seasonId" element={<SeasonPage />} />
          <Route
            path="seasons/:seasonId/playoff"
            element={<Navigate replace to=".." relative="path" />}
          />
          <Route
            path="seasons/:seasonId/playoffs/:playoffId"
            element={<PlayoffBracketPage />}
          />
          <Route
            path="seasons/:seasonId/playoffs/:playoffId/regular-season"
            element={<RegularSeasonSnapshotPage />}
          />
          <Route
            path="seasons/:seasonId/season-vault-deck-builder"
            element={<SeasonVaultDeckBuilderPage />}
          />
          <Route
            path="seasons/:seasonId/details"
            element={<SeasonDetailPage />}
          />
          <Route path="vault" element={<VaultDeckBuilderPage />} />
          <Route path="seasons" element={<Navigate replace to="/home" />} />
          <Route path="seasons/:seasonId/matches/:matchId" element={<SeasonMatchPage />} />
          <Route path="season-invites" element={<SeasonInvitePage />} />
          <Route element={<RequireAnyPermission allowedRoles={["admin"]} permissions={COMMISSIONER_PORTAL_PERMISSIONS} />}>
            <Route path="commissioner" element={<CommissionerPortalPage />} />
            <Route path="commissioner/create-season" element={<CommissionerPortalPage />} />
            <Route path="commissioner/upcoming-seasons" element={<CommissionerPortalPage />} />
            <Route path="commissioner/seasons/:seasonId" element={<CommissionerPortalPage />} />
            <Route
              path="commissioner/seasons/:seasonId/:section"
              element={<CommissionerPortalPage />}
            />
          </Route>
          <Route element={<RequireAnyPermission allowedRoles={["admin"]} permissions={ADMIN_PORTAL_PERMISSIONS} />}>
            <Route path="admin" element={<AdminPortalPage />} />
            <Route path="admin/:section" element={<AdminPortalPage />} />
          </Route>
        </Route>
        <Route path="*" element={<AuthStateNotFound />} />
      </Route>
    </Routes>
  );
}

function AuthStateNotFound() {
  const session = useAuthSession();
  const location = useLocation();
  const navigate = useNavigate();

  if (session.status === "loading") {
    return (
      <section className="section psl-page-section">
        <div className="notification is-info is-light" role="status">
          Checking your PSL session...
        </div>
      </section>
    );
  }

  if (session.status === "unauthenticated") {
    return <Navigate replace to="/login" />;
  }

  if (session.status === "unverified") {
    return <Navigate replace to="/verification-required" />;
  }

  if (session.status !== "authenticated") {
    return (
      <section className="section psl-page-section">
        <div className="notification is-warning is-light" role="status">
          This page is unavailable.
        </div>
      </section>
    );
  }

  function handleBack() {
    if (location.key === "default") {
      navigate("/home", { replace: true });
      return;
    }

    navigate(-1);
  }

  return (
    <section className="section psl-page-section">
      <div className="box content">
        <h1>Page not found</h1>
        <p>Requested page does not exist.</p>
        <button className="button is-primary" onClick={handleBack} type="button">
          Back
        </button>
      </div>
    </section>
  );
}
