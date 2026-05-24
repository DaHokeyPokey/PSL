import { createContext, useContext } from "react";
import type { AuthSessionState } from "../types/auth";

export const AuthSessionContext = createContext<AuthSessionState>({ status: "loading" });

export function useAuthSession(): AuthSessionState {
  return useContext(AuthSessionContext);
}
