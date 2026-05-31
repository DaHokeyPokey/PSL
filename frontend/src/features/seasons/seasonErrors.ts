import { ApiClientError } from "../../api/client";

export function safeSeasonError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}
