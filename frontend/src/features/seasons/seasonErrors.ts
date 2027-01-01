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

// A window's address names what it shows (#755): an id the server can't find, or can't even read, gets the window's
// not-found message, never a form's "Check the highlighted fields".
export function safeSeasonWindowError(error: unknown, notFound: string, fallback = notFound): string {
  if (error instanceof ApiClientError && (error.kind === "validation" || error.status === 404)) {
    return notFound;
  }

  return safeSeasonError(error, fallback);
}

// The server refused a settings save made from an older copy of the season (#909); the page reloads the season.
export function isSeasonSettingsStale(error: unknown): error is ApiClientError {
  return error instanceof ApiClientError && error.code === "season_settings_stale";
}

// The same for a rules save (#969): the page reloads the rules and keeps the text typed into the editor.
export function isSeasonRulesStale(error: unknown): error is ApiClientError {
  return error instanceof ApiClientError && error.code === "season_rules_stale";
}
