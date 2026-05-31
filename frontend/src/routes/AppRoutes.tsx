import { Navigate, Route, Routes } from "react-router-dom";

import { AppShell } from "../app/AppShell";
import { COMMISSIONER_PORTAL_PERMISSIONS } from "../auth/permissions";
import { AdminSyncPage } from "../features/admin/AdminSyncPage";
import { LoginPage } from "../features/auth/LoginPage";
import { SignupPage } from "../features/auth/SignupPage";
import { VerificationRequiredPage } from "../features/auth/VerificationRequiredPage";
import { CardSearchPage } from "../features/cards/CardSearchPage";
import { CommissionerPortalPage } from "../features/commissioner/CommissionerPortalPage";
import { ProfilePage } from "../features/profile/ProfilePage";
import { SeasonDetailPage } from "../features/seasons/SeasonDetailPage";
import { SeasonInvitePage } from "../features/seasons/SeasonInvitePage";
import { SeasonSearchPage } from "../features/seasons/SeasonSearchPage";
import {
  RedirectAuthenticated,
  RequireAnyPermission,
  RequireAuthenticated,
  RequirePermission
} from "./RouteGuards";

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<Navigate replace to="/login" />} />
        <Route element={<RedirectAuthenticated />}>
          <Route path="login" element={<LoginPage />} />
          <Route path="signup" element={<SignupPage />} />
        </Route>
        <Route path="verification-required" element={<VerificationRequiredPage />} />
        <Route path="verify-email" element={<VerificationRequiredPage />} />
        <Route element={<RequireAuthenticated />}>
          <Route path="home" element={<Navigate replace to="/profile" />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="cards" element={<CardSearchPage />} />
          <Route path="seasons" element={<SeasonSearchPage />} />
          <Route path="seasons/:seasonId" element={<SeasonDetailPage />} />
          <Route path="season-invites" element={<SeasonInvitePage />} />
          <Route element={<RequireAnyPermission permissions={COMMISSIONER_PORTAL_PERMISSIONS} />}>
            <Route path="commissioner" element={<CommissionerPortalPage />} />
            <Route path="commissioner/seasons/:seasonId" element={<CommissionerPortalPage />} />
            <Route
              path="commissioner/seasons/:seasonId/:section"
              element={<CommissionerPortalPage />}
            />
          </Route>
          <Route element={<RequirePermission permission="scryfall_sync.read" />}>
            <Route path="admin/scryfall-sync" element={<AdminSyncPage />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate replace to="/login" />} />
      </Route>
    </Routes>
  );
}
