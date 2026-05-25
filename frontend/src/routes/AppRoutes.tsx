import { Navigate, Route, Routes } from "react-router-dom";

import { AppShell } from "../app/AppShell";
import { AdminSyncPage } from "../features/admin/AdminSyncPage";
import { LoginPage } from "../features/auth/LoginPage";
import { SignupPage } from "../features/auth/SignupPage";
import { VerificationRequiredPage } from "../features/auth/VerificationRequiredPage";
import { CardSearchPage } from "../features/cards/CardSearchPage";
import { HomePage } from "../features/home/HomePage";
import { LeagueCreatePage } from "../features/leagues/LeagueCreatePage";
import { LeagueDetailPage } from "../features/leagues/LeagueDetailPage";
import { LeagueInvitePage } from "../features/leagues/LeagueInvitePage";
import { LeagueSearchPage } from "../features/leagues/LeagueSearchPage";
import { RedirectAuthenticated, RequireAuthenticated } from "./RouteGuards";

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<Navigate replace to="/home" />} />
        <Route element={<RedirectAuthenticated />}>
          <Route path="login" element={<LoginPage />} />
          <Route path="signup" element={<SignupPage />} />
        </Route>
        <Route path="verification-required" element={<VerificationRequiredPage />} />
        <Route path="verify-email" element={<VerificationRequiredPage />} />
        <Route element={<RequireAuthenticated />}>
          <Route path="home" element={<HomePage />} />
          <Route path="cards" element={<CardSearchPage />} />
          <Route path="leagues" element={<LeagueSearchPage />} />
          <Route path="leagues/new" element={<LeagueCreatePage />} />
          <Route path="leagues/:leagueId" element={<LeagueDetailPage />} />
          <Route path="league-invites" element={<LeagueInvitePage />} />
          <Route path="admin/scryfall-sync" element={<AdminSyncPage />} />
        </Route>
        <Route path="*" element={<Navigate replace to="/home" />} />
      </Route>
    </Routes>
  );
}
