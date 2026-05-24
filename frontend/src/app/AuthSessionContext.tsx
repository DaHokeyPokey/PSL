import { createContext, useContext } from "react";
import type { AuthSessionState } from "../types/auth";

export interface AuthSessionContextValue {
  refreshSession: () => Promise<AuthSessionState>;
  session: AuthSessionState;
  setSession: (session: AuthSessionState) => void;
}

export const AuthSessionContext = createContext<AuthSessionContextValue>({
  refreshSession: async () => ({ status: "loading" }),
  session: { status: "loading" },
  setSession: () => undefined
});

export function useAuthSession(): AuthSessionState {
  return useContext(AuthSessionContext).session;
}

export function useAuthSessionActions(): Pick<
  AuthSessionContextValue,
  "refreshSession" | "setSession"
> {
  const { refreshSession, setSession } = useContext(AuthSessionContext);
  return { refreshSession, setSession };
}
