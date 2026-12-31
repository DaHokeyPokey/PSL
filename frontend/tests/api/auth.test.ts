import { afterEach, describe, expect, it, vi } from "vitest";

import {
  changePassword,
  loadCurrentUser,
  loginUser,
  logoutUser,
  registerUser,
  requestPasswordReset,
  resetPasswordWithToken,
  setSessionRequestHandler,
  verifyEmailToken
} from "../../src/api/auth";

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

// The shell's Sign in again step waits while any of these is out (#939).
describe("setSessionRequestHandler", () => {
  afterEach(() => setSessionRequestHandler(null));

  it.each([
    ["a sign-out", () => logoutUser(), 1],
    ["a password change", () => changePassword({ currentPassword: "Current1!", newPassword: "Passw0rd!" }), 1],
    ["a password reset", () => resetPasswordWithToken({ password: "Passw0rd!", token: "token-1" }), 1],
    ["a session check", () => loadCurrentUser(), 1],
    ["a sign-in", () => loginUser({ identifier: "planeswalker", password: "Passw0rd!" }), 0]
  ])("tells the shell while %s is out, as one that can end or replace the session", async (_label, request, counted) => {
    let answer: (response: Response) => void = () => undefined;
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        })
    ) as unknown as typeof fetch;
    let out = 0;
    setSessionRequestHandler(() => {
      out += 1;
      return () => {
        out -= 1;
      };
    });

    const pending = request().catch(() => undefined);
    expect(out).toBe(counted);
    answer(jsonResponse({ error: { code: "server_error", message: "Try again." } }, { status: 503 }));
    await pending;

    // Over once it answers, failed or not.
    expect(out).toBe(0);
  });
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
          roles: ["member"],
          permissions: ["profile_vault.read", "scryfall_sync.write"],
          titles: ["League Champion", "Draft Master"]
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const session = await loadCurrentUser();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/me",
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
        timezone: null,
        disabled: false,
        roles: ["member"],
        permissions: ["profile_vault.read", "scryfall_sync.write"],
        titles: ["League Champion", "Draft Master"]
      }
    });
  });

  it("reads the signed-in user's own timezone from /auth/me", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        user: {
          id: "user-1",
          email: "player@example.test",
          username: "planeswalker",
          display_name: "Planeswalker",
          email_verified: true,
          timezone: "America/Chicago"
        }
      })
    ) as unknown as typeof fetch;

    await expect(loadCurrentUser()).resolves.toMatchObject({
      status: "authenticated",
      user: { timezone: "America/Chicago" }
    });
  });

  it("normalizes backend global roles from /auth/me", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        user: {
          id: "user-1",
          email: "player@example.test",
          username: "planeswalker",
          display_name: "Planeswalker",
          email_verified: true,
          disabled: false,
          global_roles: ["admin"]
        }
      })
    ) as unknown as typeof fetch;

    await expect(loadCurrentUser()).resolves.toMatchObject({
      status: "authenticated",
      user: { roles: ["admin"] }
    });
  });

  it("defaults missing permission lists to an empty array for older auth responses", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        user: {
          id: "user-1",
          email: "player@example.test",
          username: "planeswalker",
          display_name: "Planeswalker",
          email_verified: true,
          disabled: false,
          global_roles: ["admin"]
        }
      })
    ) as unknown as typeof fetch;

    await expect(loadCurrentUser()).resolves.toMatchObject({
      status: "authenticated",
      user: { permissions: [] }
    });
  });

  it("defaults missing profile titles to an empty array for older auth responses", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        user: {
          id: "user-1",
          email: "player@example.test",
          username: "planeswalker",
          display_name: "Planeswalker",
          email_verified: true,
          disabled: false,
          global_roles: ["admin"]
        }
      })
    ) as unknown as typeof fetch;

    await expect(loadCurrentUser()).resolves.toMatchObject({
      status: "authenticated",
      user: { titles: [] }
    });
  });

  it("maps missing sessions to unauthenticated state", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        { error: { code: "unauthenticated", message: "Authentication required." } },
        { status: 401 }
      )
    ) as unknown as typeof fetch;

    await expect(loadCurrentUser()).resolves.toEqual({ status: "unauthenticated" });
  });

  it("retains session-specific messaging for unexpected session failures", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ detail: "database unavailable" }, { status: 500 })
    ) as unknown as typeof fetch;

    await expect(loadCurrentUser()).resolves.toEqual({
      message: "We could not load your session. Please try again.",
      status: "error"
    });
  });

  it("retains session-specific messaging when session loading cannot reach the server", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    await expect(loadCurrentUser()).resolves.toEqual({
      message: "We could not load your session. Please try again.",
      status: "error"
    });
  });
});

describe("auth mutations", () => {
  it("submits login credentials and normalizes the authenticated user", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        user: {
          id: "user-1",
          email: "player@example.test",
          username: "planeswalker",
          display_name: "Planeswalker",
          email_verified: true,
          disabled: false,
          global_roles: ["member"],
          permissions: ["season_overview.read"]
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      loginUser({
        identifier: "player@example.test",
        password: "Passw0rd!"
      })
    ).resolves.toEqual({
      status: "authenticated",
      user: {
        id: "user-1",
        email: "player@example.test",
        username: "planeswalker",
        displayName: "Planeswalker",
        emailVerified: true,
        timezone: null,
        disabled: false,
        roles: ["member"],
        permissions: ["season_overview.read"],
        titles: []
      }
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/login",
      expect.objectContaining({
        body: JSON.stringify({
          identifier: "player@example.test",
          password: "Passw0rd!"
        }),
        credentials: "include",
        method: "POST"
      })
    );
  });

  it("submits invite signup values using the backend register contract", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          user: {
            id: "user-2",
            email: "new@example.test",
            username: "NewPlayer",
            display_name: null,
            email_verified: true,
            disabled: false,
            global_roles: []
          },
          verification_required: true
        },
        { status: 201 }
      )
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      registerUser({
        inviteToken: "signup-invite-token",
        password: "Passw0rd!",
        username: "NewPlayer"
      })
    ).resolves.toMatchObject({
      status: "authenticated",
      user: { email: "new@example.test", username: "NewPlayer" }
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/register",
      expect.objectContaining({
        body: JSON.stringify({
          invite_token: "signup-invite-token",
          password: "Passw0rd!",
          username: "NewPlayer"
        }),
        credentials: "include",
        method: "POST"
      })
    );
  });

  it("submits verification tokens in the request body", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        user: {
          id: "user-2",
          email: "new@example.test",
          username: "new_player",
          display_name: "New Player",
          email_verified: true,
          disabled: false,
          global_roles: [],
          permissions: ["user_dashboard.read"]
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(verifyEmailToken("verification-token-value")).resolves.toMatchObject({
      emailVerified: true,
      timezone: null,
      permissions: ["user_dashboard.read"],
      username: "new_player"
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/verify-email",
      expect.objectContaining({
        body: JSON.stringify({ token: "verification-token-value" }),
        credentials: "include",
        method: "POST"
      })
    );
  });

  it("requests password reset with a generic response", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ message: "If an account exists, reset instructions were sent." }, { status: 202 })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(requestPasswordReset("Player@Example.com")).resolves.toEqual(
      "If an account exists, reset instructions were sent."
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/password-reset/request",
      expect.objectContaining({
        body: JSON.stringify({ email: "Player@Example.com" }),
        credentials: "include",
        method: "POST"
      })
    );
  });

  it("submits password reset tokens and new passwords", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ message: "Password reset." }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      resetPasswordWithToken({ password: "Passw0rd!", token: "raw-reset-token" })
    ).resolves.toEqual("Password reset.");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/password-reset/confirm",
      expect.objectContaining({
        body: JSON.stringify({ password: "Passw0rd!", token: "raw-reset-token" }),
        credentials: "include",
        method: "POST"
      })
    );
  });

  it("submits authenticated password changes", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ message: "Password changed." }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      changePassword({
        currentPassword: "Current1!",
        newPassword: "Passw0rd!"
      })
    ).resolves.toEqual("Password changed.");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/password-change",
      expect.objectContaining({
        body: JSON.stringify({
          current_password: "Current1!",
          new_password: "Passw0rd!"
        }),
        credentials: "include",
        method: "POST"
      })
    );
  });

  it("logs out through the backend session endpoint", async () => {
    const fetchMock = vi.fn(async () => new Response(undefined, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await logoutUser();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/logout",
      expect.objectContaining({
        credentials: "include",
        method: "POST"
      })
    );
  });
});
