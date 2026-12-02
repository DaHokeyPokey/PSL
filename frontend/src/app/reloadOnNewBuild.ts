import { useCallback, useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

import { appNow } from "./sandboxClock";

const FULL_LOADED_BUILD_KEY = "psl:new-build-full-loaded";
const CHECK_INTERVAL_MS = 60_000;
// A production build's entry chunk. The dev server runs /src/main.tsx, so there is no build to compare.
const HASHED_ENTRY_PATH = /^\/assets\/index-[\w-]+\.js$/;

// True when the served index.html names an entry chunk other than the running build's.
async function isNewBuildServed(entryPath: string): Promise<boolean> {
  try {
    const response = await fetch("/", { cache: "no-cache" });
    // fetch hands a revalidated 304 back as the cached 200 page, so anything else is a failed check.
    if (response.status !== 200) {
      return false;
    }
    const page = new DOMParser().parseFromString(await response.text(), "text/html");
    const servedEntryPath = page.querySelector('script[type="module"][src]')?.getAttribute("src");
    return Boolean(servedEntryPath) && servedEntryPath !== entryPath;
  } catch {
    return false;
  }
}

// Once per build, like reloadOnPreloadError: a full load that lands on a build that still looks old can't repeat.
function claimFullLoad(buildKey: string): boolean {
  try {
    if (window.sessionStorage.getItem(FULL_LOADED_BUILD_KEY) === buildKey) {
      return false;
    }
    window.sessionStorage.setItem(FULL_LOADED_BUILD_KEY, buildKey);
    return true;
  } catch {
    // Without sessionStorage nothing stops a full-load loop, so stay in-app.
    return false;
  }
}

// An open tab keeps running its build after an update. Check index.html after a page change (at most once a
// minute) and when the tab is shown again; once a new build is served, the next page change loads it in full.
export function useReloadOnNewBuild(buildKey: string): void {
  const location = useLocation();
  const shownPathname = useRef(location.pathname);
  const lastCheckAt = useRef(-Infinity);
  const newBuildServed = useRef(false);
  const entryPath = new URL(buildKey).pathname;

  const checkForNewBuild = useCallback(() => {
    if (!HASHED_ENTRY_PATH.test(entryPath) || newBuildServed.current) {
      return;
    }
    lastCheckAt.current = appNow();
    void isNewBuildServed(entryPath).then((isNew) => {
      if (isNew) {
        newBuildServed.current = true;
      }
    });
  }, [entryPath]);

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible") {
        checkForNewBuild();
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [checkForNewBuild]);

  useEffect(() => {
    if (location.pathname === shownPathname.current) {
      return;
    }
    shownPathname.current = location.pathname;
    if (newBuildServed.current) {
      if (claimFullLoad(buildKey)) {
        // Prefix the origin: a pathname that starts with // would otherwise name another host.
        window.location.assign(`${window.location.origin}${location.pathname}${location.search}${location.hash}`);
      }
      return;
    }
    if (appNow() - lastCheckAt.current >= CHECK_INTERVAL_MS) {
      checkForNewBuild();
    }
  }, [buildKey, checkForNewBuild, location]);
}
