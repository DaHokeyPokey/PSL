import { afterEach, describe, expect, it, vi } from "vitest";

import { loadCurrentUser } from "../../src/api/auth";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("loadCurrentUser", () => {
  it("loads /auth/me with cookie credentials and normalizes the current user", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        user: {
          id: "user-1",
          email: "player@example.test",
          username: "planeswalker",
          display_name: "Planeswalker",
          email_verified: true,
          disabled: false,
          roles: ["user"]
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const session = await loadCurrentUser();

    expect(fetchMock).toHaveBeenCalledWith(
      "/auth/me",
      expect.objectContaining({
        credentials: "include",
        headers: expect.objectContaining({ Accept: "application/json" })
      })
    );
    expect(session).toEqual({
      status: "authenticated",
      user: {
        id: "user-1",
        email: "player@example.test",
        username: "planeswalker",
        displayName: "Planeswalker",
        emailVerified: true,
        disabled: false,
        roles: ["user"]
      }
    });
  });

  it("maps missing sessions to unauthenticated state", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ code: "auth.unauthenticated" }, { status: 401 })
    ) as unknown as typeof fetch;

    await expect(loadCurrentUser()).resolves.toEqual({ status: "unauthenticated" });
  });

  it("returns a safe generic error state for unexpected failures", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ detail: "database unavailable" }, { status: 500 })
    ) as unknown as typeof fetch;

    await expect(loadCurrentUser()).resolves.toEqual({
      message: "We could not load your session. Please try again.",
      status: "error"
    });
  });
});
