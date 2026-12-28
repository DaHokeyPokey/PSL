import { lazy } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { useAuthSession } from "../app/AuthSessionContext";
import { AppShell, getNavbarPageConfig } from "../app/AppShell";
import { isViewerWindowPath } from "../app/viewerWindows";
import { ADMIN_PORTAL_PERMISSIONS, COMMISSIONER_PORTAL_PERMISSIONS } from "../auth/permissions";
import { AuthCrest, AuthPage } from "../features/auth/AuthPage";
import {
  AuthResultCard,
  DisabledSessionCard,
  FailedSessionCard,
  SessionCheckCard
} from "../features/auth/AuthResultCard";
import { LoginPage } from "../features/auth/LoginPage";
import { ResetPasswordPage } from "../features/auth/ResetPasswordPage";
import { SignupPage } from "../features/auth/SignupPage";
import { VerificationRequiredPage } from "../features/auth/VerificationRequiredPage";
import { HomePage } from "../features/home/HomePage";
import { RedirectAuthenticated, RequireAnyPermission, RequireAuthenticated } from "./RouteGuards";

const AdminPortalPage = lazy(() =>
  import("../features/admin/AdminPortalPage").then(({ AdminPortalPage }) => ({
    default: AdminPortalPage
  }))
);
const CommissionerPortalPage = lazy(() =>
  import("../features/commissioner/CommissionerPortalPage").then(({ CommissionerPortalPage }) => ({
    default: CommissionerPortalPage
  }))
);
const PlayoffBracketPage = lazy(() =>
  import("../features/playoffs/PlayoffViews").then(({ PlayoffBracketPage }) => ({
    default: PlayoffBracketPage
  }))
);
const ProfilePage = lazy(() =>
  import("../features/profile/ProfilePage").then(({ ProfilePage }) => ({
    default: ProfilePage
  }))
);
const RegularSeasonSnapshotPage = lazy(() =>
  import("../features/playoffs/PlayoffViews").then(({ RegularSeasonSnapshotPage }) => ({
    default: RegularSeasonSnapshotPage
  }))
);
const SeasonInvitePage = lazy(() =>
  import("../features/seasons/SeasonInvitePage").then(({ SeasonInvitePage }) => ({
    default: SeasonInvitePage
  }))
);
const SeasonMatchPage = lazy(() =>
  import("../features/schedule/ScheduleViews").then(({ SeasonMatchPage }) => ({
    default: SeasonMatchPage
  }))
);
const SeasonPage = lazy(() =>
  import("../features/seasons/SeasonPage").then(({ SeasonPage }) => ({
    default: SeasonPage
  }))
);
const SeasonPlayerPoolWindow = lazy(() =>
  import("../features/seasons/SeasonPlayerPoolModal").then(({ SeasonPlayerPoolWindow }) => ({
    default: SeasonPlayerPoolWindow
  }))
);
const SeasonRulesVersionWindow = lazy(() =>
  import("../features/commissioner/SeasonRulesSection").then(({ SeasonRulesVersionWindow }) => ({
    default: SeasonRulesVersionWindow
  }))
);
const SeasonRulesWindow = lazy(() =>
  import("../features/seasons/SeasonPage").then(({ SeasonRulesWindow }) => ({
    default: SeasonRulesWindow
  }))
);
const SeasonVaultDeckBuilderPage = lazy(() =>
  import("../features/decks/SeasonVaultDeckBuilderPage").then(({ SeasonVaultDeckBuilderPage }) => ({
    default: SeasonVaultDeckBuilderPage
  }))
);
const SubmittedDeckWindow = lazy(() =>
  import("../features/results/SubmittedDeckModal").then(({ SubmittedDeckWindow }) => ({
    default: SubmittedDeckWindow
  }))
);
const ImportWindow = lazy(() =>
  import("../features/vault/ImportWizardDialog").then(({ ImportWindow }) => ({
    default: ImportWindow
  }))
);
const WeeklyAddWindow = lazy(() =>
  import("../features/decks/WeeklyAddWindow").then(({ WeeklyAddWindow }) => ({
    default: WeeklyAddWindow
  }))
);
const VaultDeckBuilderPage = lazy(() =>
  import("../features/vault/VaultDeckBuilderPage").then(({ VaultDeckBuilderPage }) => ({
    default: VaultDeckBuilderPage
  }))
);

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<Navigate replace to="/login" />} />
        <Route element={<RedirectAuthenticated />}>
          <Route path="login" element={<LoginPage />} />
        </Route>
        {/* Open in a signed-in browser too, so an invite or reset link keeps its token (#643). */}
        <Route path="reset-password" element={<ResetPasswordPage />} />
        <Route path="signup" element={<SignupPage />} />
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
          {/* Retired: its commissioner tools are the portal's Manage Season section (#521). */}
          <Route
            path="seasons/:seasonId/details"
            element={<Navigate replace to=".." relative="path" />}
          />
          <Route path="vault" element={<VaultDeckBuilderPage />} />
          <Route path="seasons" element={<Navigate replace to="/home" />} />
          <Route path="seasons/:seasonId/matches/:matchId" element={<SeasonMatchPage />} />
          <Route path="season-invites" element={<SeasonInvitePage />} />
          {/* Viewers in their own browser windows (#475), behind the same guards as the pages that open them. Cards
              open in-page (#523). */}
          <Route path="window/seasons/:seasonId/rules" element={<SeasonRulesWindow />} />
          <Route path="window/seasons/:seasonId/pools/:userId" element={<SeasonPlayerPoolWindow />} />
          <Route
            path="window/seasons/:seasonId/matches/:matchId/decks/:submissionId"
            element={<SubmittedDeckWindow />}
          />
          <Route path="window/seasons/:seasonId/weekly-add" element={<WeeklyAddWindow />} />
          <Route path="window/import" element={<ImportWindow />} />
          <Route
            element={
              <RequireAnyPermission
                allowedRoles={["admin"]}
                permissions={COMMISSIONER_PORTAL_PERMISSIONS}
              />
            }
          >
            <Route path="commissioner" element={<CommissionerPortalPage />} />
            <Route path="commissioner/create-season" element={<CommissionerPortalPage />} />
            <Route path="commissioner/upcoming-seasons" element={<CommissionerPortalPage />} />
            <Route path="commissioner/seasons/:seasonId" element={<CommissionerPortalPage />} />
            <Route
              path="commissioner/seasons/:seasonId/:section"
              element={<CommissionerPortalPage />}
            />
            <Route
              path="window/seasons/:seasonId/rules/versions/:versionId"
              element={<SeasonRulesVersionWindow />}
            />
          </Route>
          <Route
            element={
              <RequireAnyPermission allowedRoles={["admin"]} permissions={ADMIN_PORTAL_PERMISSIONS} />
            }
          >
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
    return <SessionCheckCard />;
  }

  if (session.status === "unauthenticated") {
    return <Navigate replace to="/login" />;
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

  // Back would send a window to Home with the site's navigation (#753).
  if (isViewerWindowPath(location.pathname)) {
    return (
      <AuthResultCard message="That page doesn't exist or has moved." title="Page not found">
        <div className="psl-auth-actions">
          <button className="button psl-button-tall" onClick={() => window.close()} type="button">
            Close
          </button>
        </div>
      </AuthResultCard>
    );
  }

  function handleBack() {
    if (location.key === "default") {
      navigate("/home", { replace: true });
      return;
    }

    navigate(-1);
  }

  // Under a section's page title, the navbar's h1, this is an h2 (#684).
  const Heading = getNavbarPageConfig(location.pathname) ? "h2" : "h1";

  return (
    <AuthPage>
      <div className="psl-auth-card is-not-found">
        <AuthCrest size="small" />
        <span className="psl-auth-code">404</span>
        <Heading>Page not found</Heading>
        <p>That page doesn't exist or has moved. Check the address, or head back.</p>
        <div className="psl-auth-actions">
          <button className="button psl-button-tall" onClick={handleBack} type="button">
            <span>
              <span aria-hidden="true">‹ </span>Back
            </span>
          </button>
          <Link className="button is-primary psl-button-tall" to="/home">
            Go to Home
          </Link>
        </div>
      </div>
    </AuthPage>
  );
}
