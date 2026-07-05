import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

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

function membersResponse(): Response {
  return jsonResponse({
    items: [
      {
        id: "user-2",
        username: "embermage",
        display_name: "Ember Mage",
        status: "active",
        email_verified: true,
        last_login_at: "2026-07-04T11:00:00Z",
        created_at: "2026-06-01T12:00:00Z",
        roles: ["member"],
        effective_permissions: ["season_vault.read"]
      }
    ],
    pagination: { limit: 25, offset: 0, has_more: false }
  });
}

function memberRolesResponse(roles: string[] = ["member", "scorekeeper"]): Response {
  return jsonResponse({ user_id: "user-2", roles });
}

function healthResponse(): Response {
  return jsonResponse({
    overall_status: "healthy",
    database_status: "healthy",
    connection_status: "connected",
    recent_error_count: 0,
    recent_warning_count: 1,
    last_checked_at: "2026-07-04T12:00:00Z",
    latest_sync_status: "succeeded",
    latest_sync_finished_at: "2026-07-04T11:00:00Z"
  });
}

function auditLogsResponse(): Response {
  return jsonResponse({
    items: [
      {
        id: "audit-1",
        action: "role.user_role_grant",
        outcome: "succeeded",
        actor_user_id: "user-1",
        resource_type: "user",
        resource_id: "user-2",
        season_id: null,
        request_id: "request-1",
        metadata: { role: "scorekeeper" },
        created_at: "2026-07-04T12:00:00Z"
      }
    ],
    pagination: { limit: 25, offset: 0, has_more: false }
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
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(
          verifiedUserResponse([
            "audit.read",
            "role_management.read",
            "scryfall_sync.read",
            "season_settings.write",
            "site_health.read",
            "user_management.read"
          ])
        );
      }
      if (url.includes("/admin/rbac/roles")) {
        return Promise.resolve(rolesResponse());
      }
      if (url.includes("/admin/members")) {
        return Promise.resolve(membersResponse());
      }
      return Promise.resolve(jsonResponse({}));
    });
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
    expect(within(sectionNav).getByRole("link", { name: "Members" }).getAttribute("href")).toBe(
      "/admin"
    );
    expect(
      within(sectionNav).getByRole("link", { name: "Roles & Permissions" }).getAttribute("href")
    ).toBe("/admin/roles-permissions");
    expect(
      within(sectionNav).getByRole("link", { name: "Scryfall sync" }).getAttribute("href")
    ).toBe("/admin/scryfall-sync");
    expect(within(sectionNav).getByRole("link", { name: "Database health" })).toBeTruthy();
    expect(within(sectionNav).getByRole("link", { name: "Website logs" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Members" })).toBeTruthy();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/members?limit=25&offset=0",
        expect.objectContaining({ credentials: "include" })
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("loads members and assigns roles through the Admin member workbench", async () => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["user_management.read", "role_management.read"]));
      }
      if (url.includes("/admin/rbac/roles")) {
        return Promise.resolve(rolesResponse());
      }
      if (url.includes("/admin/members/user-2/roles") && init?.method === "POST") {
        return Promise.resolve(memberRolesResponse());
      }
      if (url.includes("/admin/members")) {
        return Promise.resolve(membersResponse());
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin");

    expect(await screen.findByRole("heading", { name: "Members" })).toBeTruthy();
    expect(await screen.findByText("embermage")).toBeTruthy();
    expect(screen.getByText("season_vault.read")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search members"), { target: { value: "ember" } });
    fireEvent.click(screen.getByRole("button", { name: "Search members" }));
    fireEvent.change(screen.getByLabelText("Role to assign"), { target: { value: "commissioner" } });
    fireEvent.click(screen.getByRole("button", { name: "Assign role to embermage" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/members?limit=25&offset=0&query=ember",
        expect.objectContaining({ credentials: "include" })
      );
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/members/user-2/roles",
        expect.objectContaining({
          body: JSON.stringify({ role_slug: "commissioner" }),
          method: "POST"
        })
      );
    });
    expect(await screen.findByText("Role assigned to embermage.")).toBeTruthy();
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
    expect(screen.getAllByText("Admin").length).toBeGreaterThan(0);
    expect(screen.getAllByText("scryfall_sync.write").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Create role" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Roles" })).toBeTruthy();
    expect(screen.getByText("Selected role")).toBeTruthy();
    expect(screen.getAllByText("Role Management").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("button", { name: "Create role" })).toBeTruthy();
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
    expect(await screen.findAllByText("Succeeded")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Run sync" })).toBeTruthy();
  });

  it("loads database health without exposing backend internals", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["site_health.read"]));
      }
      if (url.includes("/admin/health")) {
        return Promise.resolve(healthResponse());
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/health");

    expect(await screen.findByRole("heading", { name: "Database health" })).toBeTruthy();
    expect(await screen.findByText("Overall status")).toBeTruthy();
    expect(screen.getAllByText("Healthy").length).toBeGreaterThan(0);
    expect(screen.getByText("1 warning")).toBeTruthy();
    expect(screen.queryByText(/database host/i)).toBeNull();
    expect(screen.queryByText(/database_url/i)).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/health",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("loads website logs with filters and safe details", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["audit.read"]));
      }
      if (url.includes("/admin/audit-logs")) {
        return Promise.resolve(auditLogsResponse());
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/audit");

    expect(await screen.findByRole("heading", { name: "Website logs" })).toBeTruthy();
    expect(await screen.findByText("role.user_role_grant")).toBeTruthy();
    expect(screen.getByText("succeeded")).toBeTruthy();
    expect(screen.getByText('"role": "scorekeeper"')).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Log search"), { target: { value: "role" } });
    fireEvent.change(screen.getByLabelText("Outcome"), { target: { value: "succeeded" } });
    fireEvent.click(screen.getByRole("button", { name: "Filter logs" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/audit-logs?limit=25&offset=0&outcome=succeeded&query=role",
        expect.objectContaining({ credentials: "include" })
      );
    });
    expect(screen.queryByText(/ip_hash/i)).toBeNull();
    expect(screen.queryByText(/user_agent_hash/i)).toBeNull();
  });
});
