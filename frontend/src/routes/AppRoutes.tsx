import { Navigate, Route, Routes } from "react-router-dom";

import { AppShell } from "../app/AppShell";
import { AuthPlaceholderPage } from "../features/auth/AuthPlaceholderPage";
import { HomePage } from "../features/home/HomePage";

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<Navigate replace to="/home" />} />
        <Route path="home" element={<HomePage />} />
        <Route
          path="login"
          element={<AuthPlaceholderPage title="Log in" intent="login form" />}
        />
        <Route
          path="signup"
          element={<AuthPlaceholderPage title="Sign up" intent="signup form" />}
        />
        <Route
          path="verification-required"
          element={
            <AuthPlaceholderPage
              title="Verification required"
              intent="email verification screen"
            />
          }
        />
        <Route path="*" element={<Navigate replace to="/home" />} />
      </Route>
    </Routes>
  );
}
