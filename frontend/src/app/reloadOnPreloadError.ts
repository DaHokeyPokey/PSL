const RELOADED_BUILD_KEY = "psl:preload-error-reloaded-build";

// After an update the old build's page chunks are gone, so reload to load the new build. Once per
// build: if the build the tab reloads into fails too, the failure surfaces instead of a reload loop.
export function reloadOnPreloadError(event: Event, buildKey: string): void {
  try {
    if (window.sessionStorage.getItem(RELOADED_BUILD_KEY) === buildKey) {
      return;
    }
    window.sessionStorage.setItem(RELOADED_BUILD_KEY, buildKey);
  } catch {
    // Without sessionStorage nothing stops a reload loop, so let the failure surface instead.
    return;
  }
  event.preventDefault();
  window.location.reload();
}

// main.tsx imports this module, so it is bundled into the entry chunk, whose hashed URL names the build.
export const buildKey = import.meta.url;

window.addEventListener("vite:preloadError", (event) => reloadOnPreloadError(event, buildKey));
