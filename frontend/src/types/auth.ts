export interface CurrentUser {
  id: string;
  email: string;
  username: string;
  displayName: string | null;
  emailVerified: boolean;
  // The user's profile IANA zone; null means times show in the browser's zone.
  timezone: string | null;
  disabled: boolean;
  roles: string[];
  permissions: string[];
  titles: string[];
}

export type CurrentUserSession =
  | { status: "authenticated"; user: CurrentUser }
  // message: why a signed-in session ended, shown on the sign-in page (#589).
  | { status: "unauthenticated"; message?: string }
  | { status: "unverified"; user?: CurrentUser }
  | { status: "disabled" }
  | { status: "error"; message: string };

export type AuthSessionState = CurrentUserSession | { status: "loading" };

export interface LoginPayload {
  identifier: string;
  password: string;
}

export interface RegisterPayload {
  inviteToken: string;
  password: string;
  username: string;
}

export interface ResetPasswordPayload {
  password: string;
  token: string;
}

export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
}
