import { ApiClientError, apiFetch } from "./client";
import type { CurrentUser, CurrentUserSession } from "../types/auth";

const SESSION_ERROR_MESSAGE = "We could not load your session. Please try again.";

export async function loadCurrentUser(): Promise<CurrentUserSession> {
  try {
    const response = await apiFetch<unknown>("/auth/me");
    const user = normalizeCurrentUser(response);

    if (user.disabled) {
      return { status: "disabled" };
    }

    if (!user.emailVerified) {
      return { status: "unverified", user };
    }

    return { status: "authenticated", user };
  } catch (error) {
    if (error instanceof ApiClientError) {
      return mapApiErrorToSession(error);
    }

    return { message: SESSION_ERROR_MESSAGE, status: "error" };
  }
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

  return {
    id: readRequiredString(body, "id"),
    email: readRequiredString(body, "email"),
    username: readRequiredString(body, "username"),
    displayName: readOptionalString(body, "displayName", "display_name"),
    emailVerified: readBoolean(body, false, "emailVerified", "email_verified", "isEmailVerified"),
    disabled: readBoolean(body, false, "disabled", "isDisabled"),
    roles: readStringArray(body, "roles")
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

function readStringArray(value: Record<string, unknown>, field: string): string[] {
  const fieldValue = value[field];

  if (!Array.isArray(fieldValue)) {
    return [];
  }

  return fieldValue.filter((role): role is string => typeof role === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
