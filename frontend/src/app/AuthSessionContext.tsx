import { createContext, useContext } from "react";
import type { ProfileDetail } from "../api/profile";
import type { AuthSessionState } from "../types/auth";

// The part of the profile the top-bar user menu shows.
export type MenuProfile = Pick<ProfileDetail, "avatarUrl" | "currentSeason">;

export interface AuthSessionContextValue {
  refreshSession: () => Promise<AuthSessionState>;
  session: AuthSessionState;
  setSession: (session: AuthSessionState) => void;
  // The Profile page hands over a saved profile, so the user menu shows a new picture at once.
  syncMenuProfile: (profile: MenuProfile) => void;
}

export const AuthSessionContext = createContext<AuthSessionContextValue>({
  refreshSession: async () => ({ status: "loading" }),
  session: { status: "loading" },
  setSession: () => undefined,
  syncMenuProfile: () => undefined
});

export function useAuthSession(): AuthSessionState {
  return useContext(AuthSessionContext).session;
}

export function useAuthSessionActions(): Pick<
  AuthSessionContextValue,
  "refreshSession" | "setSession" | "syncMenuProfile"
> {
  const { refreshSession, setSession, syncMenuProfile } = useContext(AuthSessionContext);
  return { refreshSession, setSession, syncMenuProfile };
}
