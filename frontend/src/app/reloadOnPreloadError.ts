import { appNow } from "./sandboxClock";

const RELOADED_AT_KEY = "psl:preload-error-reloaded-at";
// Covers the reload itself; short enough that a later update can reload the tab again.
const RELOAD_GUARD_MS = 10_000;

// After an update the old build's page chunks are gone, so reload once to load the new build.
export function reloadOnPreloadError(event: Event): void {
  try {
    const now = appNow();
    if (now - Number(window.sessionStorage.getItem(RELOADED_AT_KEY)) < RELOAD_GUARD_MS) {
      return;
    }
    window.sessionStorage.setItem(RELOADED_AT_KEY, String(now));
  } catch {
    // Without sessionStorage nothing stops a reload loop, so let the failure surface instead.
    return;
  }
  event.preventDefault();
  window.location.reload();
}

window.addEventListener("vite:preloadError", reloadOnPreloadError);
