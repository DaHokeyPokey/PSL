/// <reference types="node" />

import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";

import { AppRoutes } from "../../src/routes/AppRoutes";

const appStyles = readFileSync("src/styles/app.css", "utf-8");
const normalizedAppStyles = appStyles.replace(/\r\n/g, "\n");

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
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-psl-theme");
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
            roles: ["member"],
            permissions: ["season_overview.read"]
          }
        })
      )
      .mockResolvedValueOnce(emptyNotificationsResponse()) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });
    expect(screen.getByRole("img", { name: "planeswalker profile picture" })).toBeTruthy();
    expect(screen.getByText("Win rate")).toBeTruthy();
    expect(screen.getByText("Current record")).toBeTruthy();
    expect(screen.queryByText(/Current Season/i)).toBeNull();
    expect(screen.getByRole("navigation", { name: "Profile sections" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dashboard" }).getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(screen.getByRole("button", { name: "Vault" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Decks" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Season History" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Dashboard" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Vault" }));
    expect(screen.getByRole("heading", { level: 2, name: "Vault" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Vault" }).getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(screen.queryByText("Signed in as Planeswalker")).toBeNull();
    expect(screen.queryByText(/manage season notifications/i)).toBeNull();
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("href")).toBe("/home");
    expect(screen.getByRole("link", { name: "PSL" }).getAttribute("href")).toBe("/home");
    expect(screen.queryByRole("link", { name: "Profile" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Sign up" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Seasons" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Commissioner portal" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Admin portal" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Scryfall sync" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Log out" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open user menu" }));

    expect(screen.getByText("Notifications")).toBeTruthy();
    expect(await screen.findByText("No unread notifications.")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Account settings" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Site settings" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Commissioner portal" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Admin portal" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Report a bug" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Log out" })).toBeTruthy();

    await user.unhover(screen.getByRole("button", { name: "Open user menu" }));

    await waitFor(() => {
      expect(screen.queryByRole("menuitem", { name: "Log out" })).toBeNull();
    });
  });

  it("keeps Admin portal out of the global nav even with Admin permissions", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        user: {
          id: "user-1",
          email: "sync@example.test",
          username: "sync_operator",
          display_name: "Sync Operator",
          email_verified: true,
          disabled: false,
          roles: ["member"],
          permissions: ["scryfall_sync.read"]
        }
      })
    ) as unknown as typeof fetch;

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "sync_operator" })).toBeTruthy();
    });
    expect(screen.queryByRole("link", { name: "Admin portal" })).toBeNull();
  });

  it("keeps Commissioner portal out of the global nav and profile menu", async () => {
    window.localStorage.setItem(
      "psl-last-commissioner-portal-path",
      "/commissioner/seasons/season-1/schedule"
    );
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          user: {
            id: "user-1",
            email: "commissioner@example.test",
            username: "commish",
            display_name: "Commissioner",
            email_verified: true,
            disabled: false,
            roles: ["member"],
            permissions: ["season_settings.write"]
          }
        })
      )
      .mockResolvedValueOnce(emptyNotificationsResponse()) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "commish" })).toBeTruthy();
    });
    expect(screen.queryByRole("link", { name: "Commissioner portal" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    expect(screen.queryByRole("menuitem", { name: "Commissioner portal" })).toBeNull();
  });

  it("groups admin notifications in the profile menu for users with Admin permissions", async () => {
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
            roles: ["member"],
            permissions: ["role_management.read"]
          }
        })
      )
      .mockResolvedValueOnce(adminNotificationResponse()) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "admin" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));

    expect(await screen.findByLabelText("1 unread notification")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Admin notifications" })).toBeTruthy();
    expect(screen.getByText("Admin action required")).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Admin portal" })).toBeNull();
  });

  it("toggles light and dark mode from the profile menu", async () => {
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
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-psl-theme")).toBe("dark");
    });

    expect(screen.queryByRole("switch", { name: "Switch to light mode" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open user menu" }));

    const notificationsLabel = screen.getByText("Notifications");
    const themeMenuItem = screen.getByRole("menuitemcheckbox", { name: "Light mode" });
    const accountSettingsItem = screen.getByRole("menuitem", { name: "Account settings" });
    expect(notificationsLabel.compareDocumentPosition(themeMenuItem) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(themeMenuItem.compareDocumentPosition(accountSettingsItem) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(themeMenuItem.getAttribute("aria-checked")).toBe("false");

    await user.click(themeMenuItem);

    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-psl-theme")).toBe("light");
    });
    expect(window.localStorage.getItem("psl-theme")).toBe("light");
    expect(screen.getByRole("menuitemcheckbox", { name: "Light mode" }).getAttribute("aria-checked")).toBe(
      "true"
    );

    await user.click(screen.getByRole("menuitemcheckbox", { name: "Light mode" }));

    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-psl-theme")).toBe("dark");
    });
    expect(window.localStorage.getItem("psl-theme")).toBe("dark");
  });

  it("self-hosts the display fonts and uses the example theme tokens", () => {
    expect(appStyles).toContain('@font-face');
    expect(appStyles).toContain('@import "../assets/mana-font/css/mana.css";');
    expect(appStyles).toContain('url("../assets/fonts/Cinzel-latin.woff2")');
    expect(appStyles).toContain('url("../assets/fonts/CormorantGaramond-latin.woff2")');
    expect(appStyles).toContain(':root[data-psl-theme="light"]');
    expect(appStyles).toContain("--bg-primary: #f4ead2;");
    expect(appStyles).toContain("--card-bg: rgba(255, 248, 230, 0.88);");
    expect(appStyles).toContain("--accent-gold: #b8862f;");
    expect(appStyles).toContain(".psl-home-card-row");
  });

  it("clears clicked navbar focus backgrounds and button shadows", () => {
    expect(normalizedAppStyles).toContain(
      ".psl-navbar .navbar-item:focus,\n.psl-navbar .navbar-item:focus-within,\n.psl-navbar .navbar-item:active {\n  --bulma-navbar-item-background-a: 0;\n  background-color: transparent;\n  color: var(--psl-text);\n  outline: none;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-navbar .navbar-item:hover,\n.psl-navbar .navbar-item:focus-visible {\n  --bulma-navbar-item-background-a: 0;\n  background-color: transparent;\n  color: var(--psl-cream);\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-navbar .button {\n  box-shadow: none;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-navbar .button:focus,\n.psl-navbar .button:focus-visible,\n.psl-navbar .button:focus-within,\n.psl-navbar .button:active {\n  box-shadow: none;\n  outline: none;\n}"
    );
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
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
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
