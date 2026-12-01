import { afterEach, describe, expect, it, vi } from "vitest";

import { reloadOnPreloadError } from "../../src/app/reloadOnPreloadError";

function stubReload() {
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  return reload;
}

function preloadError(): Event {
  return new Event("vite:preloadError", { cancelable: true });
}

// What Vite dispatches when an open tab can't load a page chunk, for example after an update.
function failChunkLoad(): Event {
  const event = preloadError();
  window.dispatchEvent(event);
  return event;
}

// The same failure in a tab running the build with this key.
function failChunkLoadIn(buildKey: string): Event {
  const event = preloadError();
  reloadOnPreloadError(event, buildKey);
  return event;
}

describe("reload after a page chunk fails to load", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it("reloads the page once to pick up the new version", () => {
    const reload = stubReload();

    const event = failChunkLoad();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("does not reload again when the chunk fails right after that reload", () => {
    const reload = stubReload();

    failChunkLoad();
    const secondFailure = failChunkLoad();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(secondFailure.defaultPrevented).toBe(false);
  });

  it("does not rearm after a slow failed recovery boot", () => {
    const reload = stubReload();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);

    failChunkLoad();
    now.mockReturnValue(1_000_000 + 60_000);
    const secondFailure = failChunkLoad();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(secondFailure.defaultPrevented).toBe(false);
  });

  it("reloads once more when a later deploy's build fails too", () => {
    const reload = stubReload();

    failChunkLoadIn("build-a");
    const laterDeployFailure = failChunkLoadIn("build-b");
    const repeatFailure = failChunkLoadIn("build-b");

    expect(reload).toHaveBeenCalledTimes(2);
    expect(laterDeployFailure.defaultPrevented).toBe(true);
    expect(repeatFailure.defaultPrevented).toBe(false);
  });

  it("does not reload without sessionStorage, so the failure still surfaces", () => {
    const reload = stubReload();
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new DOMException("Storage is blocked.", "SecurityError");
      }
    });

    const event = failChunkLoad();

    expect(reload).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});
