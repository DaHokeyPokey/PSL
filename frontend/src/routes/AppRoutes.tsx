import { Link, Navigate, Route, Routes } from "react-router-dom";

import { AppShell } from "../app/AppShell";
import { ADMIN_PORTAL_PERMISSIONS, COMMISSIONER_PORTAL_PERMISSIONS } from "../auth/permissions";
import { AdminPortalPage } from "../features/admin/AdminPortalPage";
import { AuthPlaceholderPage } from "../features/auth/AuthPlaceholderPage";
import { LoginPage } from "../features/auth/LoginPage";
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

const COMMISSIONER_ROUTE_PERMISSIONS = [
  ...COMMISSIONER_PORTAL_PERMISSIONS,
  ...ADMIN_PORTAL_PERMISSIONS
];

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<Navigate replace to="/login" />} />
        <Route element={<RedirectAuthenticated />}>
          <Route path="login" element={<LoginPage />} />
          <Route
            path="reset-password"
            element={
              <AuthPlaceholderPage
                description="Password reset is not wired yet. This placeholder will be replaced in a later approved auth task."
                intent="password reset flow"
                title="Reset password"
              />
            }
          />
          <Route path="signup" element={<SignupPage />} />
        </Route>
        <Route path="verification-required" element={<VerificationRequiredPage />} />
        <Route path="verify-email" element={<VerificationRequiredPage />} />
        <Route element={<RequireAuthenticated />}>
          <Route path="home" element={<HomePage />} />
          <Route path="history" element={<HistoryPlaceholderPage />} />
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
          <Route element={<RequireAnyPermission permissions={COMMISSIONER_ROUTE_PERMISSIONS} />}>
            <Route path="commissioner" element={<CommissionerPortalPage />} />
            <Route path="commissioner/create-season" element={<CommissionerPortalPage />} />
            <Route path="commissioner/upcoming-seasons" element={<CommissionerPortalPage />} />
            <Route path="commissioner/seasons/:seasonId" element={<CommissionerPortalPage />} />
            <Route
              path="commissioner/seasons/:seasonId/:section"
              element={<CommissionerPortalPage />}
            />
          </Route>
          <Route element={<RequireAnyPermission permissions={ADMIN_PORTAL_PERMISSIONS} />}>
            <Route path="admin" element={<AdminPortalPage />} />
            <Route path="admin/:section" element={<AdminPortalPage />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate replace to="/login" />} />
      </Route>
    </Routes>
  );
}

function HistoryPlaceholderPage() {
  return (
    <section className="section psl-page-section psl-auth-page">
      <div className="box psl-auth-form arcane-card has-text-centered">
        <h1 className="title is-3 login-form-title">History</h1>
        <p className="subtitle login-slogan">
          The graveyard is still face down. Season archives, old match slips, and trophy stories
          will arrive in a later approved slice.
        </p>
        <Link className="button is-primary psl-login-button login-button" to="/home">
          Back to home
        </Link>
      </div>
    </section>
  );
}
