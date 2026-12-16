import { StrictMode } from "react";
import { MemoryDataRouter } from "../dataRouter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { confirmStep } from "../confirmStep";

import {
  appDate,
  appNow,
  SANDBOX_OFFSET_STORAGE_KEY,
  SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY,
  SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY,
  syncSandboxClock
} from "../../src/app/sandboxClock";
import { AppRoutes } from "../../src/routes/AppRoutes";

vi.unmock("../../src/api/sandbox");

const REAL_NOW = new Date("2026-06-03T12:00:00Z");
// The server's 10-year limit (MAX_CLOCK_OFFSET, 3653 days).
const MAX_OFFSET_SECONDS = 3653 * 86_400;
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

// Signs in and out like a user; answerStatus answers each /sandbox/status request.
function createAppFetch(answerStatus: () => Promise<Response>) {
  let signedIn = false;
  return vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === "/api/v1/auth/login") {
      signedIn = true;
      return verifiedUserResponse();
    }
    if (path === "/api/v1/auth/logout") {
      signedIn = false;
      return new Response(null, { status: 204 });
    }
    if (path === "/api/v1/auth/me") {
      return signedIn
        ? verifiedUserResponse()
        : jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 });
    }
    if (path === "/api/v1/sandbox/status") {
      return answerStatus();
    }
    // The pages' own requests do not matter here.
    return jsonResponse({ error: { code: "not_found", message: "Not Found" } }, { status: 404 });
  });
}

function statusCallCount(fetchMock: ReturnType<typeof createAppFetch>): number {
  return fetchMock.mock.calls.filter(([input]) => String(input) === "/api/v1/sandbox/status").length;
}

// StrictMode like main.tsx, so doubled effects would show up as extra status requests.
function renderAppAtLogin() {
  render(
    <StrictMode>
      <MemoryDataRouter initialEntries={["/login"]}>
        <AppRoutes />
      </MemoryDataRouter>
    </StrictMode>
  );
}

async function signIn(user: UserEvent) {
  const form = await screen.findByRole("form", { name: "Log in" });
  await user.type(within(form).getByLabelText("Username or email"), "planeswalker");
  await user.type(within(form).getByLabelText("Password"), "correct horse battery");
  await user.click(within(form).getByRole("button", { name: "Log in" }));
  // Home, not just the signed-in shell: the shell shows before the move off /login, which closes an open user menu.
  await screen.findByRole("navigation", { name: "League destinations" });
}

async function logOut(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: "Open user menu" }));
  await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
  await confirmStep(user, "Sign out");
  await screen.findByRole("form", { name: "Log in" });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  localStorage.removeItem(SANDBOX_OFFSET_STORAGE_KEY);
  localStorage.removeItem(SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY);
  localStorage.removeItem(SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY);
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
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "1.5");
    expect(appNow()).toBe(REAL_NOW.getTime());
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, String(MAX_OFFSET_SECONDS + 1));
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

  it.each([1.5, MAX_OFFSET_SECONDS + 1])(
    "never stores or reloads for a served offset outside the server's limits (%s)",
    async (offsetSeconds) => {
      const reload = stubReload();
      localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "3600");
      globalThis.fetch = vi.fn(async () => sandboxStatusResponse(offsetSeconds)) as unknown as typeof fetch;

      await syncSandboxClock();

      expect(localStorage.getItem(SANDBOX_OFFSET_STORAGE_KEY)).toBe("3600");
      expect(reload).not.toHaveBeenCalled();
    }
  );

  // The bar's last height is the stored "on" answer: an "off" answer forgets it, nothing else does (#687).
  it.each([
    ["off (404)", async () => sandboxOffResponse(), null],
    ["on", async () => sandboxStatusResponse(0), "120"],
    [
      "unreachable",
      async () => {
        throw new TypeError("Failed to fetch");
      },
      "120"
    ]
  ])("keeps the sandbox bar's stored heights only while the answer is not off: %s", async (_name, answer, stored) => {
    stubReload();
    localStorage.setItem(SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY, "120");
    localStorage.setItem(SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY, "120");
    globalThis.fetch = vi.fn(answer) as unknown as typeof fetch;

    await syncSandboxClock();

    expect(localStorage.getItem(SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY)).toBe(stored);
    expect(localStorage.getItem(SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY)).toBe(stored);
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
  it("checks once per sign-in, never while signed out or on navigation, and applies each answer", async () => {
    const reload = stubReload();
    localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, "3600");
    // First sign-in: the sandbox is on with the stored offset. Second: the sandbox is off.
    const answers = [sandboxStatusResponse(3600), sandboxOffResponse()];
    const fetchMock = createAppFetch(async () => answers.shift() ?? sandboxOffResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAppAtLogin();

    await screen.findByRole("form", { name: "Log in" });
    expect(statusCallCount(fetchMock)).toBe(0);

    await signIn(user);
    await waitFor(() => {
      expect(statusCallCount(fetchMock)).toBe(1);
    });
    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    await user.click(screen.getByRole("link", { name: "Go to Home" }));
    expect(statusCallCount(fetchMock)).toBe(1);
    expect(localStorage.getItem(SANDBOX_OFFSET_STORAGE_KEY)).toBe("3600");

    await logOut(user);
    expect(statusCallCount(fetchMock)).toBe(1);

    await signIn(user);
    await waitFor(() => {
      expect(localStorage.getItem(SANDBOX_OFFSET_STORAGE_KEY)).toBeNull();
    });
    expect(statusCallCount(fetchMock)).toBe(2);
    expect(reload).not.toHaveBeenCalled();
  });

  function sandboxSlot(): HTMLElement | null {
    const element = screen.getByRole("navigation", { name: "main navigation" }).nextElementSibling;
    return element instanceof HTMLElement && element.classList.contains("psl-sandbox-toolbar-placeholder")
      ? element
      : null;
  }

  it("holds the bar's last height below the navbar while the status loads, then the bar takes it (#687)", async () => {
    stubReload();
    localStorage.setItem(SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY, "120");
    // The bar measures itself once it shows; jsdom has no layout.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(96);
    let answerStatus: (response: Response) => void = () => undefined;
    globalThis.fetch = createAppFetch(
      () =>
        new Promise<Response>((resolve) => {
          answerStatus = resolve;
        })
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAppAtLogin();
    await signIn(user);

    const slot = sandboxSlot();
    expect(slot?.className).toBe("psl-sandbox-toolbar psl-sandbox-toolbar-placeholder");
    expect(slot?.getAttribute("aria-hidden")).toBe("true");
    expect(slot?.style.height).toBe("120px");
    expect(slot?.childElementCount).toBe(0);

    answerStatus(sandboxStatusResponse(0));

    const toolbar = await screen.findByRole("region", { name: "Sandbox tools" });
    expect(screen.getByRole("navigation", { name: "main navigation" }).nextElementSibling).toBe(toolbar);
    expect(slot?.isConnected).toBe(false);
    // The new answer's bar is the height the next page load holds.
    expect(localStorage.getItem(SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY)).toBe("96");
  });

  it("holds nothing while the status loads once the last answer was off, or with no answer yet (#687)", async () => {
    stubReload();
    localStorage.setItem(SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY, "120");
    const answers: Array<(response: Response) => void> = [];
    const fetchMock = createAppFetch(
      () =>
        new Promise<Response>((resolve) => {
          answers.push(resolve);
        })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAppAtLogin();
    await signIn(user);
    expect(sandboxSlot()).not.toBeNull();

    answers[0]?.(sandboxOffResponse());
    await waitFor(() => {
      expect(sandboxSlot()).toBeNull();
    });
    expect(localStorage.getItem(SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY)).toBeNull();
    expect(screen.queryByRole("region", { name: "Sandbox tools" })).toBeNull();

    // Signed in again: the last answer was off, and the status is still loading.
    await logOut(user);
    await signIn(user);
    await waitFor(() => {
      expect(statusCallCount(fetchMock)).toBe(2);
    });
    expect(sandboxSlot()).toBeNull();
    answers[1]?.(sandboxOffResponse());
  });

  it("holds nothing while the status loads when this browser has no answer yet (#687)", async () => {
    stubReload();
    const fetchMock = createAppFetch(() => new Promise<Response>(() => undefined));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAppAtLogin();
    await signIn(user);
    await waitFor(() => {
      expect(statusCallCount(fetchMock)).toBe(1);
    });

    expect(sandboxSlot()).toBeNull();
    expect(screen.getByRole("navigation", { name: "main navigation" }).nextElementSibling?.tagName).toBe("MAIN");
  });

  it("ignores a status answer that arrives after the user signed out", async () => {
    const reload = stubReload();
    let answerFirstStatus: (response: Response) => void = () => undefined;
    const fetchMock = createAppFetch(
      () =>
        new Promise<Response>((resolve) => {
          answerFirstStatus = resolve;
        })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAppAtLogin();
    await signIn(user);
    await waitFor(() => {
      expect(statusCallCount(fetchMock)).toBe(1);
    });
    await logOut(user);

    const lateAnswer = sandboxStatusResponse(86_400);
    const readLateAnswer = vi.spyOn(lateAnswer, "json");
    answerFirstStatus(lateAnswer);
    await waitFor(() => {
      expect(readLateAnswer).toHaveBeenCalled();
    });
    // Once the body is read, the rest of the handling is microtasks, done by the next macrotask.
    await readLateAnswer.mock.results[0]?.value;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(localStorage.getItem(SANDBOX_OFFSET_STORAGE_KEY)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });
});
