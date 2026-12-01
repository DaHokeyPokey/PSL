import { afterEach, describe, expect, it, vi } from "vitest";

import "../../src/app/reloadOnPreloadError";

function stubReload() {
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  return reload;
}

// What Vite dispatches when an open tab can't load a page chunk, for example after an update.
function failChunkLoad(): Event {
  const event = new Event("vite:preloadError", { cancelable: true });
  window.dispatchEvent(event);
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

  it("reloads again for a later update once the guard has passed", () => {
    const reload = stubReload();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);

    failChunkLoad();
    now.mockReturnValue(1_000_000 + 10_001);
    failChunkLoad();

    expect(reload).toHaveBeenCalledTimes(2);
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
