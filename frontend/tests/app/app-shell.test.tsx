import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function emptyNotificationsResponse(): Response {
  return jsonResponse({
    items: [],
    pagination: { limit: 25, offset: 0, has_more: false }
  });
}

function renderProfileShell() {
  return render(
    <MemoryRouter initialEntries={["/profile"]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("AppShell", () => {
  it("shows a loading state while the current user request is pending", () => {
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;

    renderProfileShell();

    expect(screen.getByRole("status").textContent).toContain("Checking your PSL session");
  });

  it("shows the authenticated shell without global session status or auth action links", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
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
      )
      .mockResolvedValueOnce(emptyNotificationsResponse()) as unknown as typeof fetch;

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Profile" })).toBeTruthy();
    });
    expect(screen.queryByText("Signed in as Planeswalker")).toBeNull();
    expect(screen.queryByRole("link", { name: "Home" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Sign up" })).toBeNull();
    expect(screen.getByRole("link", { name: "Seasons" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log out" })).toBeTruthy();
  });

  it("keeps backend details out of user-facing session errors", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ detail: "traceback: internal database host" }), {
        headers: { "Content-Type": "application/json" },
        status: 500
      })
    ) as unknown as typeof fetch;

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByText("We could not load your session. Please try again.")).toBeTruthy();
    });
    expect(screen.queryByText(/database host/i)).toBeNull();
  });
});
