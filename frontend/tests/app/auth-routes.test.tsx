import { useEffect } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(displayName = "Planeswalker"): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: displayName,
      email_verified: true,
      disabled: false,
      global_roles: ["user"]
    }
  });
}

function unverifiedUserResponse(): Response {
  return jsonResponse({
    user: {
      id: "user-2",
      email: "pending@example.test",
      username: "pending_player",
      display_name: "Pending Player",
      email_verified: false,
      disabled: false,
      global_roles: []
    }
  });
}

function renderAt(path: string, onPathChange?: (path: string) => void) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      {onPathChange ? <PathRecorder onPathChange={onPathChange} /> : null}
      <AppRoutes />
    </MemoryRouter>
  );
}

function PathRecorder({ onPathChange }: { onPathChange: (path: string) => void }) {
  const location = useLocation();

  useEffect(() => {
    onPathChange(`${location.pathname}${location.search}`);
  }, [location.pathname, location.search, onPathChange]);

  return null;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("auth route behavior", () => {
  it("uses login as the unauthenticated landing route", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    renderAt("/");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
    });
    expect(screen.queryByText("Account access")).toBeNull();
    expect(screen.queryByText("Use your PSL email or username to continue.")).toBeNull();
    expect(screen.queryByRole("link", { name: "PSL" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Create an account" })).toBeNull();
    expect(screen.queryByRole("link", { name: /home/i })).toBeNull();
    expect(document.querySelectorAll(".login-mana-row .psl-mana-token").length).toBe(5);
  });

  it("redirects unauthenticated users from /profile to the login page", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    renderAt("/profile");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
    });
    expect(screen.queryByRole("heading", { name: "planeswalker" })).toBeNull();
  });

  it("redirects unauthenticated users from /vault to the login page", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    renderAt("/vault");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
    });
    expect(screen.queryByRole("heading", { name: "Vault / Deck Builder" })).toBeNull();
  });

  it("redirects unverified users from /profile to the verification-required page", async () => {
    globalThis.fetch = vi.fn(async () => unverifiedUserResponse()) as unknown as typeof fetch;

    renderAt("/profile");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Verification required" })).toBeTruthy();
    });
    expect(screen.getByText(/pending@example\.test/i)).toBeTruthy();
  });

  it("submits the login form and navigates to home without global session status", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(verifiedUserResponse("Season Player"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/login");

    await user.type(await screen.findByLabelText("Username/Email"), "player@example.test");
    await user.type(screen.getByLabelText("Password"), "correct stable passphrase");
    await user.click(screen.getByRole("button", { name: "Log in" }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Progressive Sealed League" })).toBeTruthy();
    });
    expect(screen.queryByText(/Welcome back/i)).toBeNull();
    expect(screen.queryByText("Signed in as Season Player")).toBeNull();
    expect(screen.queryByText(/manage season notifications/i)).toBeNull();
    expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Sign up" })).toBeNull();
    expect(document.querySelectorAll(".psl-home-card-symbol.psl-mana-token").length).toBeGreaterThanOrEqual(4);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/login",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("submits signup and shows the verification-required page without a token", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }))
      .mockResolvedValueOnce(unverifiedUserResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/signup");

    await user.type(await screen.findByLabelText("Email"), "pending@example.test");
    await user.type(screen.getByLabelText("Username"), "pending_player");
    await user.type(screen.getByLabelText("Display name"), "Pending Player");
    await user.type(screen.getByLabelText("Password"), "correct stable passphrase");
    await user.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Verification required" })).toBeTruthy();
    });
    expect(screen.queryByText("raw-verification-token")).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/auth/register",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("scrubs verification token URLs after capturing the token", async () => {
    const paths: string[] = [];
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 })
    ) as unknown as typeof fetch;

    renderAt("/verify-email?token=raw-verification-token", (path) => paths.push(path));

    expect(await screen.findByDisplayValue("raw-verification-token")).toBeTruthy();
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/verify-email");
    });
  });

  it("logs out through the backend and returns to the login page", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse("Season Player"))
      .mockResolvedValueOnce(new Response(undefined, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/profile");

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("button", { name: "Logout" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/logout",
      expect.objectContaining({ method: "POST" })
    );
  });
});
