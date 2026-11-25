import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { appDate, appNow, SANDBOX_OFFSET_STORAGE_KEY, syncSandboxClock } from "../../src/app/sandboxClock";
import { AppRoutes } from "../../src/routes/AppRoutes";

vi.unmock("../../src/api/sandbox");

const REAL_NOW = new Date("2026-06-03T12:00:00Z");
const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function sandboxStatusResponse(offsetSeconds: number): Response {
  return jsonResponse({
    enabled: true,
    current_user_id: "user-1",
    clock: {
      now: "2026-06-04T12:00:00Z",
      real_now: "2026-06-03T12:00:00Z",
      offset_seconds: offsetSeconds,
      business_today: "2026-06-04"
    },
    seasons: [],
    users: []
  });
}

function sandboxOffResponse(): Response {
  return jsonResponse({ error: { code: "not_found", message: "Not Found" } }, { status: 404 });
}

function verifiedUserResponse(): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: "Planeswalker",
      email_verified: true,
      disabled: false,
      roles: ["member"],
      permissions: [],
      titles: []
    }
  });
}

function stubReload() {
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  return reload;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  localStorage.removeItem(SANDBOX_OFFSET_STORAGE_KEY);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("appNow", () => {
  it("returns the browser time when no sandbox offset is stored", () => {
    vi.useFakeTimers({ now: REAL_NOW, toFake: ["Date"] });

    expect(appNow()).toBe(REAL_NOW.getTime());
    expect(appDate().toISOString()).toBe("2026-06-03T12:00:00.000Z");
  });

  it("adds the stored sandbox offset to the browser time", () => {
    vi.useFakeTimers({ now: REAL_NOW, toFake: ["Date"] });
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, String(2 * 86_400));

    expect(appNow()).toBe(REAL_NOW.getTime() + 2 * 86_400_000);
    expect(appDate().toISOString()).toBe("2026-06-05T12:00:00.000Z");
  });

  it("falls back to the browser time when storage is blocked or holds junk", () => {
    vi.useFakeTimers({ now: REAL_NOW, toFake: ["Date"] });
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "not-a-number");
    expect(appNow()).toBe(REAL_NOW.getTime());

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Storage blocked");
    });
    expect(appNow()).toBe(REAL_NOW.getTime());
  });
});

describe("syncSandboxClock", () => {
  it("clears the stored offset without reloading when the sandbox is off (404)", async () => {
    const reload = stubReload();
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "3600");
    const fetchMock = vi.fn(async () => sandboxOffResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await syncSandboxClock();

    expect(fetchMock).toHaveBeenCalledWith("/api/v1/sandbox/status", expect.anything());
    expect(localStorage.getItem(SANDBOX_OFFSET_STORAGE_KEY)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("stores a server offset that differs from the stored one and reloads once", async () => {
    const reload = stubReload();
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "3600");
    globalThis.fetch = vi.fn(async () => sandboxStatusResponse(86_400)) as unknown as typeof fetch;

    await syncSandboxClock();

    expect(localStorage.getItem(SANDBOX_OFFSET_STORAGE_KEY)).toBe("86400");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload when the stored offset already matches the server", async () => {
    const reload = stubReload();
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "86400");
    globalThis.fetch = vi.fn(async () => sandboxStatusResponse(86_400)) as unknown as typeof fetch;

    await syncSandboxClock();

    expect(localStorage.getItem(SANDBOX_OFFSET_STORAGE_KEY)).toBe("86400");
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not reload when storage cannot keep the new offset, so it cannot loop", async () => {
    const reload = stubReload();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage blocked");
    });
    globalThis.fetch = vi.fn(async () => sandboxStatusResponse(86_400)) as unknown as typeof fetch;

    await syncSandboxClock();

    expect(reload).not.toHaveBeenCalled();
  });

  it("keeps the stored offset when the status request fails for another reason", async () => {
    const reload = stubReload();
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "3600");
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    await syncSandboxClock();

    expect(localStorage.getItem(SANDBOX_OFFSET_STORAGE_KEY)).toBe("3600");
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("sandbox detection in the app shell", () => {
  it("asks for the sandbox status once after sign-in and treats a 404 as sandbox off", async () => {
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "3600");
    let signedIn = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/auth/login") {
        signedIn = true;
        return verifiedUserResponse();
      }
      if (path === "/api/v1/auth/me") {
        return signedIn
          ? verifiedUserResponse()
          : jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
      }
      // The sandbox is off, so its status route is not mounted; the home page's own requests do not matter here.
      return sandboxOffResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const statusCalls = () =>
      fetchMock.mock.calls.filter(([input]) => String(input) === "/api/v1/sandbox/status").length;
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/login"]}>
        <AppRoutes />
      </MemoryRouter>
    );

    const form = await screen.findByRole("form", { name: "Log in" });
    expect(statusCalls()).toBe(0);
    await user.type(within(form).getByLabelText("Username or email"), "planeswalker");
    await user.type(within(form).getByLabelText("Password"), "correct horse battery");
    await user.click(within(form).getByRole("button", { name: "Log in" }));

    await waitFor(() => {
      expect(localStorage.getItem(SANDBOX_OFFSET_STORAGE_KEY)).toBeNull();
    });
    expect(statusCalls()).toBe(1);
  });
});
