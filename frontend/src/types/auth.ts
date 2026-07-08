export interface CurrentUser {
  id: string;
  email: string;
  username: string;
  displayName: string | null;
  emailVerified: boolean;
  disabled: boolean;
  roles: string[];
  permissions: string[];
  titles: string[];
}

export type CurrentUserSession =
  | { status: "authenticated"; user: CurrentUser }
  | { status: "unauthenticated" }
  | { status: "unverified"; user?: CurrentUser }
  | { status: "disabled" }
  | { status: "error"; message: string };

export type AuthSessionState = CurrentUserSession | { status: "loading" };

export interface LoginPayload {
  identifier: string;
  password: string;
}

export interface RegisterPayload {
  displayName: string;
  email: string;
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
