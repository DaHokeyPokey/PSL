import { ApiClientError } from "../../api/client";

export function safeSeasonError(error: unknown, fallback: string): string {
  if (
    error instanceof ApiClientError &&
    ["structured", "authentication", "authorization", "validation"].includes(error.kind)
  ) {
    return error.userMessage;
  }

  return fallback;
}
