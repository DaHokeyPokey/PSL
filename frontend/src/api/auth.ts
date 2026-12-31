import { ApiClientError, apiFetch, type ApiFetchOptions } from "./client";
import type {
  ChangePasswordPayload,
  CurrentUser,
  CurrentUserSession,
  LoginPayload,
  RegisterPayload,
  ResetPasswordPayload
} from "../types/auth";

const SESSION_ERROR_MESSAGE = "We could not load your session. Please try again.";

// Called as each request that can end or replace this browser's session starts: a sign-out, a password change or reset
// (both end every session of their account), a session check. The call it returns runs once that request has answered.
// The shell's Sign in again step waits for them, so no sign-in races one for the session cookie (#939). The step's own
// sign-in is not one of them.
let onSessionRequest: (() => () => void) | null = null;

export function setSessionRequestHandler(handler: (() => () => void) | null): void {
  onSessionRequest = handler;
}

async function sessionRequest<TResponse>(path: string, options?: ApiFetchOptions): Promise<TResponse> {
  const answered = onSessionRequest?.();
  try {
    return await apiFetch<TResponse>(path, options);
  } finally {
    answered?.();
  }
}

export async function loadCurrentUser(): Promise<CurrentUserSession> {
  try {
    const response = await sessionRequest<unknown>("/auth/me");
    return sessionFromResponse(response);
  } catch (error) {
    if (error instanceof ApiClientError) {
      return mapApiErrorToSession(error);
    }

    return { message: SESSION_ERROR_MESSAGE, status: "error" };
  }
}

export async function loginUser(payload: LoginPayload): Promise<CurrentUserSession> {
  const response = await apiFetch<unknown>("/auth/login", {
    body: {
      identifier: payload.identifier,
      password: payload.password
    },
    method: "POST"
  });
  return sessionFromResponse(response);
}

export async function registerUser(payload: RegisterPayload): Promise<CurrentUserSession> {
  const response = await apiFetch<unknown>("/auth/register", {
    body: {
      invite_token: payload.inviteToken,
      password: payload.password,
      username: payload.username
    },
    method: "POST"
  });
  return sessionFromResponse(response);
}

export async function verifyEmailToken(token: string): Promise<CurrentUser> {
  const response = await apiFetch<unknown>("/auth/verify-email", {
    body: { token },
    method: "POST"
  });
  return normalizeCurrentUser(response);
}

export async function requestPasswordReset(email: string): Promise<string> {
  const response = await apiFetch<unknown>("/auth/password-reset/request", {
    body: { email },
    method: "POST"
  });
  return readMessage(response);
}

export async function resetPasswordWithToken(payload: ResetPasswordPayload): Promise<string> {
  const response = await sessionRequest<unknown>("/auth/password-reset/confirm", {
    body: {
      password: payload.password,
      token: payload.token
    },
    method: "POST"
  });
  return readMessage(response);
}

export async function changePassword(payload: ChangePasswordPayload): Promise<string> {
  const response = await sessionRequest<unknown>("/auth/password-change", {
    body: {
      current_password: payload.currentPassword,
      new_password: payload.newPassword
    },
    method: "POST"
  });
  return readMessage(response);
}

export async function logoutUser(): Promise<void> {
  await sessionRequest<undefined>("/auth/logout", { method: "POST" });
}

function sessionFromResponse(response: unknown): CurrentUserSession {
  const user = normalizeCurrentUser(response);

  if (user.disabled) {
    return { status: "disabled" };
  }

  if (!user.emailVerified) {
    return { status: "unverified", user };
  }

  return { status: "authenticated", user };
}

function mapApiErrorToSession(error: ApiClientError): CurrentUserSession {
  if (error.status === 401) {
    return { status: "unauthenticated" };
  }

  const code = error.code ?? "";

  if (error.status === 403 && code.includes("disabled")) {
    return { status: "disabled" };
  }

  if (error.status === 403 && (code.includes("unverified") || code.includes("verification"))) {
    return { status: "unverified" };
  }

  return { message: SESSION_ERROR_MESSAGE, status: "error" };
}

function normalizeCurrentUser(response: unknown): CurrentUser {
  const body = unwrapUser(response);
  const status = readOptionalString(body, "status");

  return {
    id: readRequiredString(body, "id"),
    email: readRequiredString(body, "email"),
    username: readRequiredString(body, "username"),
    displayName: readOptionalString(body, "displayName", "display_name"),
    emailVerified: readBoolean(body, false, "emailVerified", "email_verified", "isEmailVerified"),
    timezone: readOptionalString(body, "timezone"),
    disabled: readBoolean(body, status === "disabled", "disabled", "isDisabled"),
    roles: readStringArray(body, "roles", "global_roles"),
    permissions: readStringArray(body, "permissions"),
    titles: readStringArray(body, "titles", "profile_titles", "player_titles")
  };
}

function readMessage(response: unknown): string {
  if (!isRecord(response) || typeof response.message !== "string" || response.message.trim() === "") {
    throw new Error("Invalid auth message response.");
  }

  return response.message;
}

function unwrapUser(response: unknown): Record<string, unknown> {
  if (!isRecord(response)) {
    throw new Error("Invalid current user response.");
  }

  const nestedUser = response.user;

  if (isRecord(nestedUser)) {
    return nestedUser;
  }

  return response;
}

function readRequiredString(value: Record<string, unknown>, field: string): string {
  const fieldValue = value[field];

  if (typeof fieldValue !== "string" || fieldValue.trim() === "") {
    throw new Error("Invalid current user response.");
  }

  return fieldValue;
}

function readOptionalString(value: Record<string, unknown>, ...fields: string[]): string | null {
  for (const field of fields) {
    const fieldValue = value[field];

    if (typeof fieldValue === "string" && fieldValue.trim() !== "") {
      return fieldValue;
    }
  }

  return null;
}

function readBoolean(
  value: Record<string, unknown>,
  fallback: boolean,
  ...fields: string[]
): boolean {
  for (const field of fields) {
    const fieldValue = value[field];

    if (typeof fieldValue === "boolean") {
      return fieldValue;
    }
  }

  return fallback;
}

function readStringArray(value: Record<string, unknown>, ...fields: string[]): string[] {
  for (const field of fields) {
    const fieldValue = value[field];

    if (Array.isArray(fieldValue)) {
      return fieldValue.filter((role): role is string => typeof role === "string");
    }
  }

  return [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
