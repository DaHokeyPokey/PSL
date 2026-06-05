import { ApiClientError, apiFetch } from "./client";
import type { CurrentUser, CurrentUserSession, LoginPayload, RegisterPayload } from "../types/auth";

const SESSION_ERROR_MESSAGE = "We could not load your session. Please try again.";

export async function loadCurrentUser(): Promise<CurrentUserSession> {
  try {
    const response = await apiFetch<unknown>("/auth/me");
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
      display_name: payload.displayName.trim() || null,
      email: payload.email,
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

export async function logoutUser(): Promise<void> {
  await apiFetch<undefined>("/auth/logout", { method: "POST" });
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
    disabled: readBoolean(body, status === "disabled", "disabled", "isDisabled"),
    roles: readStringArray(body, "roles", "global_roles"),
    permissions: readStringArray(body, "permissions"),
    titles: readStringArray(body, "titles", "profile_titles", "player_titles")
  };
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
