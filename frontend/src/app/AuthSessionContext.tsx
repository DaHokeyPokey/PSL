import { createContext, useContext } from "react";
import type { ProfileCurrentSeason, ProfileDetail } from "../api/profile";
import type { AuthSessionState } from "../types/auth";

// The part of the profile the top-bar user menu shows.
export type MenuProfile = Pick<ProfileDetail, "avatarUrl" | "currentSeason">;

// The season the top-bar Season link and the Vault's Season Pool and Season Decks modules open (#470, #471).
export type CurrentSeason = { seasonId: string; seasonName: string | null };

export interface AuthSessionContextValue {
  // The menu profile's current season, so pages need not load the profile again; null until it loads.
  currentSeason: ProfileCurrentSeason | null;
  refreshSession: () => Promise<AuthSessionState>;
  session: AuthSessionState;
  setSession: (session: AuthSessionState) => void;
  // The Profile page hands over a saved profile, so the user menu shows a new picture at once.
  syncMenuProfile: (profile: MenuProfile) => void;
  // Joining or leaving a season changes the top bar's Season link and the user menu's Season entry.
  refreshMenuProfile: () => void;
  // Marking a notification read changes the top bar's Profile count (#697).
  refreshUnreadCount: () => void;
}

export const AuthSessionContext = createContext<AuthSessionContextValue>({
  currentSeason: null,
  refreshMenuProfile: () => undefined,
  refreshUnreadCount: () => undefined,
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
  "refreshMenuProfile" | "refreshSession" | "refreshUnreadCount" | "setSession" | "syncMenuProfile"
> {
  const { refreshMenuProfile, refreshSession, refreshUnreadCount, setSession, syncMenuProfile } =
    useContext(AuthSessionContext);
  return { refreshMenuProfile, refreshSession, refreshUnreadCount, setSession, syncMenuProfile };
}

// A current or upcoming season with an id; any other state has no season to open.
export function currentOrUpcomingSeason(currentSeason: ProfileCurrentSeason | null): CurrentSeason | null {
  if (
    currentSeason &&
    (currentSeason.state === "current" || currentSeason.state === "upcoming") &&
    currentSeason.seasonId
  ) {
    return { seasonId: currentSeason.seasonId, seasonName: currentSeason.seasonName };
  }
  return null;
}

export function useCurrentSeason(): CurrentSeason | null {
  return currentOrUpcomingSeason(useContext(AuthSessionContext).currentSeason);
}
