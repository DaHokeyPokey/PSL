import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";

import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(permissions: string[] = []): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "admin@example.test",
      username: "admin",
      display_name: "Admin",
      email_verified: true,
      disabled: false,
      roles: ["admin"],
      permissions
    }
  });
}

function rolesResponse(): Response {
  return jsonResponse({
    roles: [
      {
        id: "role-1",
        slug: "admin",
        display_name: "Admin",
        description: "Protected recovery role.",
        is_protected: true,
        is_system: true,
        is_default: false,
        is_admin_role: true,
        deleted_at: null,
        permissions: ["role_management.read", "scryfall_sync.write"]
      },
      {
        id: "role-2",
        slug: "commissioner",
        display_name: "Commissioner",
        description: "Runs seasons.",
        is_protected: false,
        is_system: true,
        is_default: false,
        is_admin_role: false,
        deleted_at: null,
        permissions: ["season_settings.write"]
      }
    ]
  });
}

function permissionsResponse(): Response {
  return jsonResponse({
    permissions: [
      {
        id: "permission-1",
        module_name: "role_management",
        action: "read",
        permission_key: "role_management.read",
        display_name: "Role Management Read",
        description: "View roles.",
        is_wildcard: false,
        is_admin_only: true,
        is_assignable: true
      },
      {
        id: "permission-2",
        module_name: "scryfall_sync",
        action: "write",
        permission_key: "scryfall_sync.write",
        display_name: "Scryfall Sync Write",
        description: "Run Scryfall sync.",
        is_wildcard: false,
        is_admin_only: true,
        is_assignable: true
      }
    ]
  });
}

function syncStatusResponse(): Response {
  return jsonResponse({
    is_running: false,
    latest_run: {
      id: "run-1",
      status: "succeeded",
      started_at: "2026-05-25T12:00:00Z",
      finished_at: "2026-05-25T12:02:00Z",
      sets_seen_count: 2,
      sets_upserted_count: 2,
      sets_failed_count: 0,
      cards_seen_count: 5,
      cards_upserted_count: 5,
      cards_failed_count: 0,
      safe_error_summary: null
    }
  });
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("Admin portal routes", () => {
  it("blocks users without Admin permissions before loading Admin data", async () => {
    const fetchMock = vi.fn(async () => verifiedUserResponse(["season_overview.read"]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin");

    expect(await screen.findByText("You do not have permission to view this page.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("renders Admin sections without a Commissioner portal header link", async () => {
    window.localStorage.setItem(
      "psl-last-commissioner-portal-path",
      "/commissioner/seasons/season-1/schedule"
    );
    const fetchMock = vi.fn(async () =>
      verifiedUserResponse([
        "audit.read",
        "role_management.read",
        "scryfall_sync.read",
        "season_settings.write",
        "site_health.read",
        "user_management.read"
      ])
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin");

    const mainNavigation = await screen.findByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("heading", { name: "Admin portal" })).toBeTruthy();
    const adminHeader = document.querySelector(".psl-admin-header");
    if (!(adminHeader instanceof HTMLElement)) {
      throw new Error("Admin portal header was not rendered.");
    }
    expect(within(adminHeader).getByRole("heading", { name: "Admin portal" })).toBeTruthy();
    expect(within(adminHeader).queryByRole("link", { name: "Commissioner portal" })).toBeNull();
    const sectionNav = screen.getByRole("navigation", { name: "Admin portal sections" });
    expect(within(sectionNav).getByRole("link", { name: "Users" }).getAttribute("href")).toBe(
      "/admin"
    );
    expect(
      within(sectionNav).getByRole("link", { name: "Roles & Permissions" }).getAttribute("href")
    ).toBe("/admin/roles-permissions");
    expect(
      within(sectionNav).getByRole("link", { name: "Scryfall sync" }).getAttribute("href")
    ).toBe("/admin/scryfall-sync");
    expect(within(sectionNav).getByRole("link", { name: "Health" })).toBeTruthy();
    expect(within(sectionNav).getByRole("link", { name: "Audit" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "User list unavailable" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("loads existing RBAC roles and permissions in the portal shell", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["role_management.read"]));
      }
      if (url.includes("/admin/rbac/roles")) {
        return Promise.resolve(rolesResponse());
      }
      if (url.includes("/admin/rbac/permissions")) {
        return Promise.resolve(permissionsResponse());
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/roles-permissions");

    expect(await screen.findByRole("heading", { name: "Roles & Permissions" })).toBeTruthy();
    expect(await screen.findByText("role_management.read")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Role" })).toBeTruthy();
    expect(screen.getAllByText("Admin").length).toBeGreaterThan(0);
    expect(screen.getAllByText("scryfall_sync.write").length).toBeGreaterThan(0);
    expect(screen.getByRole("columnheader", { name: "Module" })).toBeTruthy();
    expect(screen.getByText("Role Management")).toBeTruthy();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/rbac/roles",
        expect.objectContaining({ credentials: "include" })
      );
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/rbac/permissions",
        expect.objectContaining({ credentials: "include" })
      );
    });
  });

  it("reuses the Scryfall sync surface inside the Admin portal shell", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["scryfall_sync.write"]));
      }
      if (url.includes("/admin/scryfall-sync")) {
        return Promise.resolve(syncStatusResponse());
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    expect(await screen.findByRole("heading", { name: "Scryfall sync" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Admin portal sections" })).toBeTruthy();
    expect(await screen.findByText("succeeded")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run sync" })).toBeTruthy();
  });

  it("keeps Health and Audit as non-fetching placeholders without backend details", async () => {
    const fetchMock = vi.fn(async () => verifiedUserResponse(["site_health.read"]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/health");

    expect(await screen.findByRole("heading", { name: "Health" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Status endpoint unavailable" })).toBeTruthy();
    expect(screen.queryByText(/database host/i)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
