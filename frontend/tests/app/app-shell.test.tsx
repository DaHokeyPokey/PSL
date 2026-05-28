import { MemoryRouter } from "react-router-dom";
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

function emptyNotificationsResponse(): Response {
  return jsonResponse({
    items: [],
    pagination: { limit: 25, offset: 0, has_more: false }
  });
}

function adminNotificationResponse(): Response {
  return jsonResponse({
    items: [
      {
        id: "admin-notification-1",
        season_id: null,
        actor_user_id: null,
        type: "admin_system",
        status: "unread",
        title: "Admin action required",
        body: "Review the system queue.",
        resource_type: "admin_task",
        resource_id: null,
        metadata: {},
        read_at: null,
        archived_at: null,
        created_at: "2026-05-25T12:00:00Z"
      }
    ],
    pagination: { limit: 100, offset: 0, has_more: false }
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

  it("shows authenticated nav links and opens the profile menu", async () => {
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
    const user = userEvent.setup();

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Profile" })).toBeTruthy();
    });
    expect(screen.queryByText("Signed in as Planeswalker")).toBeNull();
    expect(screen.queryByText(/manage season notifications/i)).toBeNull();
    expect(screen.queryByRole("link", { name: "Home" })).toBeNull();
    expect(screen.getByRole("link", { name: "PSL" }).getAttribute("href")).toBe("/profile");
    expect(screen.queryByRole("link", { name: "Profile" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Sign up" })).toBeNull();
    expect(screen.getByRole("link", { name: "Seasons" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Log out" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open user menu" }));

    expect(screen.getByText("Notifications")).toBeTruthy();
    expect(await screen.findByText("No unread notifications.")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Account settings" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Site settings" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Commissioner portal" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Admin portal" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Report a bug" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Log out" })).toBeTruthy();
  });

  it("groups admin notifications in the profile menu for admins", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          user: {
            id: "user-1",
            email: "admin@example.test",
            username: "admin",
            display_name: "Admin",
            email_verified: true,
            disabled: false,
            global_roles: ["admin"]
          }
        })
      )
      .mockResolvedValueOnce(adminNotificationResponse()) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Profile" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));

    expect(await screen.findByLabelText("1 unread notification")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Admin notifications" })).toBeTruthy();
    expect(screen.getByText("Admin action required")).toBeTruthy();
  });

  it("logs out from the profile menu", async () => {
    const fetchMock = vi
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
      .mockResolvedValueOnce(emptyNotificationsResponse())
      .mockResolvedValueOnce(new Response(undefined, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Profile" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Log out" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/auth/logout",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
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
