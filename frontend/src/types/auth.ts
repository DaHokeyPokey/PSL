export interface CurrentUser {
  id: string;
  email: string;
  username: string;
  displayName: string | null;
  emailVerified: boolean;
  disabled: boolean;
  roles: string[];
}

export type CurrentUserSession =
  | { status: "authenticated"; user: CurrentUser }
  | { status: "unauthenticated" }
  | { status: "unverified"; user?: CurrentUser }
  | { status: "disabled" }
  | { status: "error"; message: string };

export type AuthSessionState = CurrentUserSession | { status: "loading" };
