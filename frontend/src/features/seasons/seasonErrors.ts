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

// A refused rules save whose reload already holds the text typed here (#969): the rules editor and the draft form say
// this instead of "not saved", since nothing is left to save.
export const RULES_MATCH_SAVED_COPY = "These rules were saved elsewhere, and yours match the saved copy.";
