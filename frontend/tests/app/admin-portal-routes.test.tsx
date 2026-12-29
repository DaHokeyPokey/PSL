import { MemoryDataRouter } from "../dataRouter";
import { findStepDialog, fireConfirmStep } from "../confirmStep";
import { browserCascadedValue, PHONE_VIEWPORT } from "../cssCascade";
import { switchLocale } from "../locale";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function verifiedUserResponse(permissions: string[] = [], roles: string[] = ["admin"]): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "admin@example.test",
      username: "admin",
      display_name: "Admin",
      email_verified: true,
      disabled: false,
      roles,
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
        id: "role-member",
        slug: "member",
        display_name: "Member",
        description: "Default player access.",
        is_protected: false,
        is_system: true,
        is_default: true,
        is_admin_role: false,
        deleted_at: null,
        permissions: [
          "matches.read",
          "profile_decks.read",
          "profile_decks.write",
          "profile_vault.read",
          "profile_vault.write",
          "season_vault.read",
          "season_vault.write",
          "standings.read",
          "user_dashboard.read"
        ]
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

// A permission any role can be granted, beside the Admin-only ones: the grid offers only these (#695).
const STANDINGS_READ = {
  id: "permission-4",
  module_name: "standings",
  action: "read",
  permission_key: "standings.read",
  display_name: "Standings Read",
  description: "View standings.",
  is_wildcard: false,
  is_admin_only: false,
  is_assignable: true
};

function permissionsResponse(withWebsiteLogs = false, grantable: object[] = []): Response {
  const websiteLogs = {
    id: "permission-3",
    module_name: "audit",
    action: "read",
    permission_key: "audit.read",
    display_name: "Audit Read",
    description: "View website logs.",
    is_wildcard: false,
    is_admin_only: true,
    is_assignable: true
  };
  return jsonResponse({
    permissions: [
      ...(withWebsiteLogs ? [websiteLogs] : []),
      ...grantable,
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

function syncStatusResponse(syncMode = "manual"): Response {
  return jsonResponse({
    is_running: false,
    sync_mode: syncMode,
    latest_run: {
      id: "run-1",
      status: "succeeded",
      started_at: "2026-05-25T12:00:00Z",
      finished_at: "2026-05-25T12:02:00Z",
      sets_seen_count: 1070,
      sets_upserted_count: 1,
      sets_failed_count: 0,
      cards_seen_count: 120278,
      cards_upserted_count: 80781,
      cards_failed_count: 0,
      safe_error_summary: null
    }
  });
}

function membersResponse(count = 1): Response {
  const items = Array.from({ length: count }, (_, index) =>
    index === 0
      ? {
          id: "user-2",
          username: "embermage",
          display_name: "Ember Mage",
          status: "active",
          email_verified: true,
          pending_invite: false,
          invite_email: null,
          last_login_at: "2026-07-04T11:00:00Z",
          created_at: "2026-06-01T12:00:00Z",
          roles: ["member"],
          effective_permissions: [
            "matches.read",
            "profile_decks.read",
            "profile_decks.write",
            "profile_vault.read",
            "profile_vault.write",
            "season_vault.read",
            "season_vault.write",
            "standings.read",
            "user_dashboard.read"
          ]
        }
      : {
          id: `user-${index + 2}`,
          username: `member${index + 1}`,
          display_name: `Member ${index + 1}`,
          status: "active",
          email_verified: true,
          pending_invite: false,
          invite_email: null,
          last_login_at: "2026-07-04T11:00:00Z",
          created_at: "2026-06-01T12:00:00Z",
          roles: ["member"],
          effective_permissions: ["season_vault.read"]
        }
  );
  return jsonResponse({
    items,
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
    <MemoryDataRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
}

// A member's role chips, and the access chips beside them (#712).
function roleChips(row: HTMLElement): string[] {
  return Array.from(
    row.querySelectorAll(".psl-admin-chips:not(.psl-admin-access-chips) > *"),
    (chip) => chip.textContent ?? ""
  );
}

function accessChips(row: HTMLElement): string[] {
  return Array.from(row.querySelectorAll(".psl-admin-access-chips > *"), (chip) => chip.textContent ?? "");
}

// The access tree under a member's row, open from its Access toggle: each tile's title with what it lists.
function accessTiles(row: HTMLElement): Map<string, string> {
  const tiles = row.nextElementSibling?.querySelectorAll(".psl-admin-tree > div") ?? [];
  return new Map(
    Array.from(tiles, (tile) => {
      const title = tile.querySelector("b")?.textContent ?? "";
      return [title, (tile.textContent ?? "").slice(title.length)];
    })
  );
}

// Edit roles: sets each named role's box and saves; each change then confirms on its own (#696).
function editRoles(name: string, roles: Record<string, boolean>) {
  fireEvent.click(screen.getByRole("button", { name: `Edit roles for ${name}` }));
  const popover = within(screen.getByRole("dialog", { name: `Roles for ${name}` }));
  for (const [role, checked] of Object.entries(roles)) {
    const box = popover.getByRole<HTMLInputElement>("checkbox", { name: new RegExp(`^${role}\\b`) });
    if (box.checked !== checked) {
      fireEvent.click(box);
    }
  }
  fireEvent.click(popover.getByRole("button", { name: "Save" }));
}

// The roles Edit roles shows a member holding, each by its name; closes it again.
function heldRoles(name: string): Record<string, boolean> {
  fireEvent.click(screen.getByRole("button", { name: `Edit roles for ${name}` }));
  const popover = within(screen.getByRole("dialog", { name: `Roles for ${name}` }));
  const boxes = popover
    .getAllByRole<HTMLInputElement>("checkbox")
    .map((box) => [box.closest("label")?.querySelector("span")?.firstChild?.textContent ?? "", box.checked]);
  fireEvent.click(popover.getByRole("button", { name: "Cancel" }));
  return Object.fromEntries(boxes);
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("Admin portal routes", () => {
  it("blocks users without Admin permissions before loading Admin data", async () => {
    const fetchMock = vi.fn(async () => verifiedUserResponse(["season_overview.read"], ["member"]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin");

    expect(await screen.findByText("You do not have permission to view this page.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("no longer offers midseason import and falls back to Members for its old path", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse([], ["admin"]));
      }
      if (url.includes("/admin/members")) {
        return Promise.resolve(membersResponse());
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/midseason-import");

    expect(await screen.findByRole("heading", { name: "Members" })).toBeTruthy();
    const sectionNav = screen.getByRole("navigation", { name: "Admin portal sections" });
    expect(within(sectionNav).queryByText("Midseason import")).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("midseason-import"))).toBe(false);
  });

  it("allows Admin users to load Admin data without effective permissions", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse([], ["admin"]));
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

    expect(await screen.findByRole("heading", { name: "Members" })).toBeTruthy();
    // One member, not "1 members" (#686).
    expect(await screen.findByText("Page 1 of 1 · 1 member")).toBeTruthy();
    // The session, the members and their roles, then the rail's sync and health hints (#712).
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });
  });

  it("announces Admin member loading without showing a false empty state", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["user_management.read"]));
      }
      return new Promise<Response>(() => undefined);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin");

    expect(await screen.findByRole("status", { name: "Loading Admin members" })).toBeTruthy();
    expect(screen.queryByText(/^No members/)).toBeNull();
  });

  it("sends beta signup invites from the Admin member workbench", async () => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["user_management.read"]));
      }
      if (url.includes("/admin/rbac/roles")) {
        return Promise.resolve(rolesResponse());
      }
      if (url.includes("/admin/account-invites") && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              email: "new-player@example.test",
              expires_at: "2026-05-30T13:00:00Z",
              message: "Signup invite sent."
            },
            { status: 202 }
          )
        );
      }
      if (url.includes("/admin/members")) {
        return Promise.resolve(membersResponse());
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin");

    expect(await screen.findByRole("heading", { name: "Invite a beta member" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Invite email"), {
      target: { value: "new-player@example.test" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send signup invite" }));
    // Sending the invite confirms first (#361).
    const inviteDialog = await findStepDialog("Send invite");
    expect(within(inviteDialog).getByText("Send a signup invite to new-player@example.test?")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/admin/account-invites", expect.anything());
    await fireConfirmStep("Send invite");

    expect(await screen.findByText("Signup invite sent to new-player@example.test.")).toBeTruthy();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/account-invites",
        expect.objectContaining({
          body: JSON.stringify({ email: "new-player@example.test" }),
          method: "POST"
        })
      );
    });
  });

  it("deletes the pending signup invite of the chosen recipient after confirmation", async () => {
    function invitee(id: string, username: string, inviteEmail: string) {
      return {
        id,
        username,
        display_name: null,
        status: "pending_verification",
        email_verified: false,
        pending_invite: true,
        invite_email: inviteEmail,
        last_login_at: null,
        created_at: "2026-06-01T12:00:00Z",
        roles: [],
        effective_permissions: []
      };
    }
    const firstInvitee = invitee("user-9", "invite_0123456789abcdef", "first@example.test");
    const secondInvitee = invitee("user-10", "invite_fedcba9876543210", "second@example.test");
    let secondInviteDeleted = false;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["user_management.read"]));
      }
      if (url.includes("/admin/rbac/roles")) {
        return Promise.resolve(rolesResponse());
      }
      if (url.includes("/admin/account-invites/user-10") && init?.method === "DELETE") {
        secondInviteDeleted = true;
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url.includes("/admin/members")) {
        return Promise.resolve(
          jsonResponse({
            items: secondInviteDeleted ? [firstInvitee] : [firstInvitee, secondInvitee],
            pagination: { limit: 100, offset: 0, has_more: false }
          })
        );
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin");

    expect(await screen.findByText("first@example.test")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Delete signup invite for second@example.test" })
    );
    const dialog = screen.getByRole("dialog", { name: "Delete signup invite" });
    expect(within(dialog).getByText(/second@example\.test/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("/admin/account-invites/"),
      expect.objectContaining({ method: "DELETE" })
    );
    expect(within(dialog).getByRole("button", { name: "Delete invite" }).className).toContain("is-danger");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete invite" }));

    expect(await screen.findByText("Signup invite deleted.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/account-invites/user-10",
      expect.objectContaining({ method: "DELETE" })
    );
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/v1/admin/account-invites/user-9",
      expect.objectContaining({ method: "DELETE" })
    );
    expect(screen.queryByText("second@example.test")).toBeNull();
    expect(screen.getByText("first@example.test")).toBeTruthy();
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
        return Promise.resolve(membersResponse(11));
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin");

    const mainNavigation = await screen.findByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("heading", { name: "Admin portal" })).toBeTruthy();
    const sectionNav = screen.getByRole("navigation", { name: "Admin portal sections" });
    // The navbar names the portal and the heading names the section, so the sidebar repeats neither (#699).
    expect(within(sectionNav).queryByText("Admin")).toBeNull();
    expect(within(sectionNav).getAllByText("Members")).toHaveLength(1);
    expect(within(sectionNav).queryByRole("link", { name: "Commissioner portal" })).toBeNull();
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
    expect(await screen.findByText("Page 1 of 2 · 11 members")).toBeTruthy();
    expect(screen.queryByText("member11")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("member11")).toBeTruthy();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/members?limit=100&offset=0",
        expect.objectContaining({ credentials: "include" })
      );
    });
    // With the rail's sync and health hints (#712).
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("loads members and assigns roles through the Admin member workbench", async () => {
    let memberRoles = ["member"];
    let effectivePermissions = [
      "matches.read",
      "profile_decks.read",
      "profile_decks.write",
      "profile_vault.read",
      "profile_vault.write",
      "season_invites.read",
      "season_vault.read",
      "season_vault.write",
      "standings.read",
      "user_dashboard.read"
    ];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["user_management.read", "role_management.read"]));
      }
      if (url.includes("/admin/rbac/roles")) {
        return Promise.resolve(rolesResponse());
      }
      if (url.includes("/admin/members/user-2/roles/commissioner") && init?.method === "DELETE") {
        memberRoles = ["member"];
        effectivePermissions = effectivePermissions.filter(
          (permission) => permission !== "season_settings.write"
        );
        return Promise.resolve(memberRolesResponse(memberRoles));
      }
      if (url.includes("/admin/members/user-2/roles") && init?.method === "POST") {
        memberRoles = ["member", "commissioner"];
        effectivePermissions = [...effectivePermissions, "season_settings.write"];
        return Promise.resolve(memberRolesResponse(memberRoles));
      }
      if (url.includes("/admin/members")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: "user-2",
                username: "embermage",
                display_name: "Ember Mage",
                status: "active",
                email_verified: true,
                pending_invite: false,
                invite_email: null,
                last_login_at: "2026-07-04T11:00:00Z",
                created_at: "2026-06-01T12:00:00Z",
                roles: memberRoles,
                effective_permissions: effectivePermissions
              }
            ],
            pagination: { limit: 25, offset: 0, has_more: false }
          })
        );
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin");

    expect(await screen.findByRole("heading", { name: "Members" })).toBeTruthy();
    expect(await screen.findByText("embermage")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search members"), { target: { value: "ember" } });
    fireEvent.click(screen.getByRole("button", { name: "Search members" }));
    const memberRow = screen.getByText("embermage").closest("tr");
    if (!(memberRow instanceof HTMLElement)) {
      throw new Error("Member row was not rendered.");
    }
    // Role names, and the access they add up to (#712).
    expect(roleChips(memberRow)).toEqual(["Member"]);
    expect(accessChips(memberRow)).toEqual(["Player"]);
    fireEvent.click(within(memberRow).getByRole("button", { name: "Show access for embermage" }));
    const tiles = accessTiles(memberRow);
    expect(tiles.get("Player · Profile")).toContain("Profile Decks: Read, Write");
    // Reading season invites is a player's; sending them is the Commissioner's.
    expect(tiles.get("Player · Season")).toContain("Invites: Read");
    expect(tiles.has("Commissioner")).toBe(false);
    fireEvent.click(within(memberRow).getByRole("button", { name: "Hide access for embermage" }));
    editRoles("embermage", { Commissioner: true });
    expect(screen.getByRole("dialog", { name: "Assign member role" })).toBeTruthy();
    await fireConfirmStep("Assign role");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/members?limit=100&offset=0&query=ember",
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
    const assignedMemberRow = screen.getByText("embermage").closest("tr");
    if (!(assignedMemberRow instanceof HTMLElement)) {
      throw new Error("Assigned member row was not rendered.");
    }
    expect(roleChips(assignedMemberRow)).toEqual(["Member", "Commissioner"]);
    expect(accessChips(assignedMemberRow)).toEqual(["Commissioner", "Player"]);

    const removeRoleButton = within(assignedMemberRow).getByRole("button", {
      name: "Remove Commissioner from embermage"
    });
    removeRoleButton.focus();
    fireEvent.click(removeRoleButton);
    expect(screen.getByRole("dialog", { name: "Remove member role" })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/v1/admin/members/user-2/roles/commissioner",
      expect.objectContaining({ method: "DELETE" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(removeRoleButton);

    fireEvent.click(removeRoleButton);
    fireEvent.click(screen.getByRole("button", { name: "Remove role" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/members/user-2/roles/commissioner",
        expect.objectContaining({ method: "DELETE" })
      );
    });
    const removedMemberRow = screen.getByText("embermage").closest("tr");
    if (!(removedMemberRow instanceof HTMLElement)) {
      throw new Error("Removed member row was not rendered.");
    }
    await waitFor(() => expect(roleChips(removedMemberRow)).toEqual(["Member"]));
    expect(accessChips(removedMemberRow)).toEqual(["Player"]);
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Member directory" }));
    });
  });

  it("refreshes member effective permissions from the backend after role removal", async () => {
    const memberWithCommissioner = {
      id: "user-2",
      username: "embermage",
      display_name: "Ember Mage",
      status: "active",
      email_verified: true,
      pending_invite: false,
      invite_email: null,
      last_login_at: "2026-07-04T11:00:00Z",
      created_at: "2026-06-01T12:00:00Z",
      roles: ["member", "commissioner"],
      effective_permissions: ["season_settings.write", "season_vault.read"]
    };
    const memberAfterRemoval = {
      ...memberWithCommissioner,
      roles: ["member"],
      effective_permissions: ["season_settings.write", "season_vault.read"]
    };
    let memberListCount = 0;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["user_management.read", "role_management.read"]));
      }
      if (url.includes("/admin/rbac/roles")) {
        return Promise.resolve(rolesResponse());
      }
      if (url.includes("/admin/members/user-2/roles/commissioner") && init?.method === "DELETE") {
        return Promise.resolve(memberRolesResponse(["member"]));
      }
      if (url.includes("/admin/members")) {
        memberListCount += 1;
        return Promise.resolve(
          jsonResponse({
            items: [memberListCount === 1 ? memberWithCommissioner : memberAfterRemoval],
            pagination: { limit: 25, offset: 0, has_more: false }
          })
        );
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin");

    expect(await screen.findByRole("heading", { name: "Members" })).toBeTruthy();
    const memberRow = (await screen.findByText("embermage")).closest("tr");
    if (!(memberRow instanceof HTMLElement)) {
      throw new Error("Member row was not rendered.");
    }
    expect(roleChips(memberRow)).toEqual(["Member", "Commissioner"]);
    expect(accessChips(memberRow)).toContain("Commissioner");

    fireEvent.click(within(memberRow).getByRole("button", { name: "Remove Commissioner from embermage" }));
    expect(screen.getByRole("dialog", { name: "Remove member role" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove role" }));

    await waitFor(() => {
      expect(memberListCount).toBe(2);
    });
    const updatedMemberRow = (await screen.findByText("embermage")).closest("tr");
    if (!(updatedMemberRow instanceof HTMLElement)) {
      throw new Error("Updated member row was not rendered.");
    }
    expect(roleChips(updatedMemberRow)).toEqual(["Member"]);
    // The access is the server's, which still grants season_settings.write.
    expect(accessChips(updatedMemberRow)).toContain("Commissioner");
  });

  it("shows only the invite action each split Invites node covers, checked when held", async () => {
    const member = (id: string, username: string, displayName: string, effectivePermissions: string[]) => ({
      id,
      username,
      display_name: displayName,
      status: "active",
      email_verified: true,
      pending_invite: false,
      invite_email: null,
      last_login_at: "2026-07-04T11:00:00Z",
      created_at: "2026-06-01T12:00:00Z",
      roles: ["member"],
      effective_permissions: effectivePermissions
    });
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["user_management.read", "role_management.read"]));
      }
      if (url.includes("/admin/rbac/roles")) {
        return Promise.resolve(rolesResponse());
      }
      if (url.includes("/admin/members")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              member("user-2", "inviter", "Explicit invites", ["season_invites.read", "season_invites.write"]),
              member("user-3", "wildcard", "Wildcard invites", ["season_invites.*"])
            ],
            pagination: { limit: 25, offset: 0, has_more: false }
          })
        );
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin");

    for (const username of ["inviter", "wildcard"]) {
      const memberRow = (await screen.findByText(username)).closest("tr");
      if (!(memberRow instanceof HTMLElement)) {
        throw new Error(`Member row ${username} was not rendered.`);
      }
      fireEvent.click(within(memberRow).getByRole("button", { name: `Show access for ${username}` }));
      // Each Invites node lists only the action it covers: reading under Season, sending under Commissioner.
      const tiles = accessTiles(memberRow);
      expect(tiles.get("Player · Season")).toBe("Invites: Read");
      expect(tiles.get("Commissioner")).toBe("Invites: Write");
    }
  });

  it("announces RBAC loading without showing a false empty role state", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["role_management.read"]));
      }
      return new Promise<Response>(() => undefined);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/roles-permissions");

    expect(await screen.findByRole("status", { name: "Loading roles and permissions" })).toBeTruthy();
    expect(screen.queryByText("No roles returned.")).toBeNull();
  });

  it("confirms Create role, Grant, Remove permission and Delete role, and says what changed", async () => {
    const scorekeeper = {
      id: "role-9",
      slug: "scorekeeper",
      display_name: "Scorekeeper",
      description: "Records results.",
      is_protected: false,
      is_system: false,
      is_default: false,
      is_admin_role: false,
      deleted_at: null,
      permissions: [] as string[]
    };
    let failCreate = true;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["role_management.read", "role_management.write"]));
      }
      if (url.endsWith("/admin/rbac/roles") && method === "POST") {
        if (failCreate) {
          failCreate = false;
          return Promise.resolve(
            jsonResponse({ error: { code: "role_exists", message: "That role already exists." } }, { status: 409 })
          );
        }
        return Promise.resolve(jsonResponse({ role: scorekeeper }));
      }
      if (url.endsWith("/admin/rbac/roles/scorekeeper/permissions") && method === "POST") {
        return Promise.resolve(jsonResponse({ role: { ...scorekeeper, permissions: ["standings.read"] } }));
      }
      if (url.endsWith("/admin/rbac/roles/scorekeeper/permissions/standings.read") && method === "DELETE") {
        return Promise.resolve(jsonResponse({ role: scorekeeper }));
      }
      if (method === "DELETE") {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url.includes("/admin/rbac/roles")) {
        return Promise.resolve(rolesResponse());
      }
      if (url.includes("/admin/rbac/permissions")) {
        return Promise.resolve(permissionsResponse(false, [STANDINGS_READ]));
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const writes = () => fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== "GET").length;

    renderAt("/admin/roles-permissions");

    fireEvent.click(await screen.findByRole("button", { name: "+ New role" }));
    fireEvent.change(screen.getByPlaceholderText("e.g. scorekeeper"), { target: { value: "scorekeeper" } });
    fireEvent.change(screen.getByPlaceholderText("e.g. Scorekeeper"), { target: { value: "Scorekeeper" } });
    fireEvent.click(screen.getByRole("button", { name: "Create role" }));
    const createDialog = await findStepDialog(/^Create role$/);
    expect(within(createDialog).getByText("Create the role Scorekeeper (scorekeeper)?")).toBeTruthy();
    fireEvent.click(within(createDialog).getByRole("button", { name: "Cancel" }));
    expect(writes()).toBe(0);
    expect((screen.getByPlaceholderText("e.g. scorekeeper") as HTMLInputElement).value).toBe("scorekeeper");

    fireEvent.click(screen.getByRole("button", { name: "Create role" }));
    await fireConfirmStep(/^Create role$/);
    expect(await within(await findStepDialog(/^Create role$/)).findByText("That role already exists.")).toBeTruthy();
    expect(screen.queryByText("Role Scorekeeper created.")).toBeNull();
    await fireConfirmStep(/^Create role$/);
    expect(await screen.findByText("Role Scorekeeper created.")).toBeTruthy();

    // The grid's empty box grants, and the granted one removes (#695).
    fireEvent.click(await screen.findByRole("button", { name: "Standings Read", pressed: false }));
    const grantDialog = await findStepDialog("Grant permission");
    expect(
      within(grantDialog).getByText(
        "Grant standings.read to Scorekeeper? Members with this role may immediately gain access tied to that permission."
      )
    ).toBeTruthy();
    expect(writes()).toBe(2);
    await fireConfirmStep("Grant permission");
    expect(await screen.findByText("standings.read granted to Scorekeeper.")).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: "Standings Read", pressed: true }));
    const removeDialog = await findStepDialog("Remove permission");
    expect(within(removeDialog).getByRole("button", { name: "Remove permission" }).className).toContain("is-danger");
    await fireConfirmStep("Remove permission");
    expect(await screen.findByText("standings.read removed from Scorekeeper.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Delete Scorekeeper" }));
    const deleteDialog = await findStepDialog("Delete role");
    expect(
      within(deleteDialog).getByText(
        "Delete the custom role Scorekeeper? This removes the role from future assignment and is recorded in the website logs. This can't be undone in the app."
      )
    ).toBeTruthy();
    expect(within(deleteDialog).getByRole("button", { name: "Delete role" }).className).toContain("is-danger");
    await fireConfirmStep("Delete role");
    expect(await screen.findByText("Role Scorekeeper deleted.")).toBeTruthy();
    expect(writes()).toBe(5);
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
        return Promise.resolve(permissionsResponse(true));
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/roles-permissions");

    expect(await screen.findByRole("heading", { name: "Roles & Permissions" })).toBeTruthy();
    // The first role opens: the Admin role, with the modules it holds as rows (#695).
    const grid = await screen.findByRole("table");
    expect(screen.getByRole("heading", { name: "Admin" })).toBeTruthy();
    expect(within(grid).getByRole("button", { name: "Role Management Read", pressed: true })).toBeTruthy();
    expect(within(grid).getByRole("button", { name: "Scryfall Sync Write", pressed: true })).toBeTruthy();
    // The audit module is "Website logs" (#686), on the line of modules only the Admin role holds.
    expect(within(grid).getByText(/Website logs\. Only the Admin role holds these; they can't be granted\./)).toBeTruthy();
    expect(screen.getByRole("option", { name: "Website logs" })).toBeTruthy();
    expect(screen.queryByText("Audit")).toBeNull();
    // Each role's count agrees in number (#686).
    expect(screen.getByText("commissioner · 1 permission")).toBeTruthy();
    expect(screen.getByText("admin · 2 permissions")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Roles" })).toBeTruthy();
    expect(screen.getAllByText("Role Management").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("button", { name: "+ New role" })).toBeTruthy();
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

  it.each([
    ["manual", "Manual: runs only from this button"],
    ["worker", "Automatic: syncs at startup and every 6 hours"]
  ])("reuses the Scryfall sync surface inside the Admin portal shell in %s mode", async (syncMode, modeText) => {
    switchLocale("en-US");
    const fetchMock = vi.fn((url: string) => {
      if (url.includes("/auth/me")) {
        return Promise.resolve(verifiedUserResponse(["scryfall_sync.write"]));
      }
      if (url.includes("/admin/scryfall-sync")) {
        return Promise.resolve(syncStatusResponse(syncMode));
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/admin/scryfall-sync");

    expect(await screen.findByRole("heading", { name: "Scryfall sync" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Admin portal sections" })).toBeTruthy();
    expect(await screen.findAllByText("Succeeded")).toHaveLength(1);
    // The mode in its own label, never "Worker" (#712).
    expect(document.querySelector(".psl-admin-sync-mode")?.textContent).toBe(modeText);
    expect(screen.getByRole("button", { name: "Run sync" })).toBeTruthy();
    // Counts group thousands; "updated", not "upserted" (#686).
    const tiles = Array.from(document.querySelectorAll(".psl-admin-sync .psl-admin-tile"));
    expect(tiles.map((tile) => tile.querySelector("small")?.textContent)).toEqual([
      "Sets seen · updated · failed",
      "Cards seen · updated · failed",
      "Took"
    ]);
    expect(tiles.map((tile) => tile.querySelector("b")?.textContent)).toEqual([
      "1,070 · 1 · 0",
      "120,278 · 80,781 · 0",
      "2 minutes"
    ]);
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
    // The day and time, with the year and zone on hover (#712).
    expect(screen.getByTitle("Jul 4, 2026, 8:00 AM EDT").textContent).toBe("Jul 4, 8:00 AM");
    expect(screen.queryByText(/T\d{2}:\d{2}:\d{2}Z/)).toBeNull();
    expect(screen.queryByText("succeeded")).toBeNull();
    expect(screen.getByText("Succeeded", { selector: ".psl-season-status" })).toBeTruthy();
    expect(screen.getByText("Search website log entries.")).toBeTruthy();
    expect(screen.queryByText(/audit|debugging/i)).toBeNull();
    // Three details open under the row, the safe metadata in words (#712).
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(document.querySelector(".psl-admin-tree")?.textContent).toContain("role scorekeeper");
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

  describe("Members after a change (#716)", () => {
    interface ServedMember {
      roles: string[];
      username: string;
    }

    // 21 members on 3 pages. The last one, member21, is a scorekeeper with a pending invite, listed by its email
    // (#712); every change is theirs.
    // `searches` lists the query of each member list request, null for none; `nextAnswer` replaces one answer.
    async function serveMembers() {
      const { items } = (await membersResponse(21).json()) as { items: ServedMember[] };
      const target = Object.assign(items[20], {
        invite_email: "last@example.test",
        pending_invite: true,
        roles: ["member", "scorekeeper"]
      });
      const rolesBody = await rolesResponse().json();
      rolesBody.roles.push({
        ...rolesBody.roles[2],
        id: "role-3",
        slug: "scorekeeper",
        display_name: "Scorekeeper"
      });
      const server = {
        members: items,
        nextAnswer: null as Response | Promise<Response> | null,
        searches: [] as Array<string | null>
      };
      globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("/auth/me")) return verifiedUserResponse();
        if (url.includes("/admin/rbac/roles")) return jsonResponse(rolesBody);
        if (url.includes("/admin/account-invites/")) {
          server.members = server.members.filter((member) => member !== target);
          return new Response(null, { status: 204 });
        }
        if (url.includes("/roles") && init?.method === "POST") {
          target.roles = [...target.roles, JSON.parse(String(init.body)).role_slug];
          return memberRolesResponse(target.roles);
        }
        if (url.includes("/roles/") && init?.method === "DELETE") {
          target.roles = target.roles.filter((role) => !url.endsWith(`/${role}`));
          return memberRolesResponse(target.roles);
        }
        if (url.includes("/admin/members")) {
          const query = new URLSearchParams(url.split("?")[1]).get("query");
          server.searches.push(query);
          const answer = server.nextAnswer;
          server.nextAnswer = null;
          return answer ?? listed(server.members, query);
        }
        return jsonResponse({});
      }) as unknown as typeof fetch;
      renderAt("/admin");
      await screen.findByText("Page 1 of 3 · 21 members");
      return server;
    }

    function listed(members: ServedMember[], query: string | null): Response {
      return jsonResponse({
        items: members.filter((member) => member.username.includes(query ?? "")),
        pagination: { limit: 100, offset: 0, has_more: false }
      });
    }

    const last = "last@example.test";
    const searchBox = () => screen.getByLabelText<HTMLInputElement>("Search members");
    const row = (name: string) => within(screen.getByText(name).closest("tr") as HTMLElement);

    function type(text: string) {
      fireEvent.change(searchBox(), { target: { value: text } });
    }

    function search(text: string) {
      type(text);
      fireEvent.click(screen.getByRole("button", { name: "Search members" }));
    }

    function openLastPage() {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
    }

    function askToAssign() {
      editRoles(last, { Commissioner: true });
    }

    async function assign() {
      askToAssign();
      await fireConfirmStep("Assign role");
      await screen.findByText("Role assigned to member21.");
    }

    async function remove() {
      fireEvent.click(row(last).getByRole("button", { name: `Remove Scorekeeper from ${last}` }));
      await fireConfirmStep("Remove role");
      await screen.findByText("Role removed from member21.");
    }

    async function deleteInvite() {
      fireEvent.click(row(last).getByRole("button", { name: `Delete signup invite for ${last}` }));
      await fireConfirmStep("Delete invite");
      await screen.findByText("Signup invite deleted.");
    }

    it.each([
      ["assigning a role", assign, "Page 1 of 1 · 3 members"],
      ["removing a role", remove, "Page 1 of 1 · 3 members"],
      ["deleting an invite", deleteInvite, "Page 1 of 1 · 2 members"]
    ])("repeats the last search, not the unsent text, after %s", async (_name, change, page) => {
      const { searches } = await serveMembers();
      search("member2");
      await screen.findByText("Page 1 of 1 · 3 members");
      type("unsent");

      await change();

      expect(searches).toEqual([null, "member2", "member2"]);
      expect(screen.getByText(page)).toBeTruthy();
      expect(searchBox().value).toBe("unsent");
    });

    it.each([
      ["assigning a role", assign, "Page 3 of 3 · 21 members"],
      ["removing a role", remove, "Page 3 of 3 · 21 members"],
      ["deleting the page's only member", deleteInvite, "Page 2 of 2 · 20 members"]
    ])("reloads everyone before any search and keeps the page after %s", async (_name, change, page) => {
      const { searches } = await serveMembers();
      openLastPage();
      type("unsent");

      await change();

      expect(searches).toEqual([null, null]);
      expect(await screen.findByText(page)).toBeTruthy();
    });

    it("moves to the last page when the reload after a role change has fewer pages", async () => {
      const server = await serveMembers();
      openLastPage();
      server.members = server.members.slice(5);

      await remove();

      expect(await screen.findByText("Page 2 of 2 · 16 members")).toBeTruthy();
      expect(row(last).queryByText("Scorekeeper")).toBeNull();
    });

    it("repeats the search on screen when a later one failed", async () => {
      const server = await serveMembers();
      search("member2");
      await screen.findByText("Page 1 of 1 · 3 members");
      server.nextAnswer = jsonResponse({ detail: "nope" }, { status: 500 });
      search("member3");
      await waitFor(() => expect(document.querySelector(".notification.is-warning")).toBeTruthy());

      await assign();

      expect(server.searches).toEqual([null, "member2", "member3", "member2"]);
      expect(screen.getByText("Page 1 of 1 · 3 members")).toBeTruthy();
    });

    it("repeats a search that finished while the confirm step was open", async () => {
      const server = await serveMembers();
      openLastPage();
      const answer = deferredResponse();
      server.nextAnswer = answer.promise;
      search("member2");
      askToAssign();
      answer.resolve(listed(server.members, "member2"));
      await screen.findByText("Page 1 of 1 · 3 members");

      await fireConfirmStep("Assign role");
      await screen.findByText("Role assigned to member21.");

      expect(server.searches).toEqual([null, "member2", "member2"]);
    });

    // Runs `text` as a search that answers `searchAnswer` only after a role is assigned to member21, then the reload.
    async function assignWhileSearching(
      server: Awaited<ReturnType<typeof serveMembers>>,
      text: string,
      searchAnswer: Response
    ) {
      const running = deferredResponse();
      const reload = deferredResponse();
      const asked = server.searches.length;
      server.nextAnswer = running.promise;
      search(text);
      await waitFor(() => expect(server.searches).toHaveLength(asked + 1));
      server.nextAnswer = reload.promise;
      askToAssign();
      await fireConfirmStep("Assign role");
      await waitFor(() => expect(server.members.at(-1)?.roles).toContain("commissioner"));
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      // The reload waits for the search.
      expect(server.searches).toHaveLength(asked + 1);

      running.resolve(searchAnswer);
      await waitFor(() => expect(screen.queryByText("Loading Admin members…")).toBeNull());
      await waitFor(() => expect(server.searches).toHaveLength(asked + 2));
      reload.resolve(listed(server.members, server.searches[asked + 1]));
      await screen.findByText("Role assigned to member21.");
    }

    it("keeps the results of a search that was still running when a role was assigned", async () => {
      const server = await serveMembers();
      openLastPage();

      // The search's own answer is from before the change, so the new role can only come from the reload.
      await assignWhileSearching(server, "member2", listed(server.members, "member2"));

      expect(screen.getByText("Page 1 of 1 · 3 members")).toBeTruthy();
      expect(row(last).getByText("Commissioner")).toBeTruthy();
      expect(server.searches).toEqual([null, "member2", "member2"]);

      await remove();
      expect(server.searches).toEqual([null, "member2", "member2", "member2"]);
    });

    it("repeats the search on screen when the one still running as a role was assigned fails", async () => {
      const server = await serveMembers();
      search("member2");
      await screen.findByText("Page 1 of 1 · 3 members");

      await assignWhileSearching(server, "member3", jsonResponse({ detail: "nope" }, { status: 500 }));

      expect(server.searches).toEqual([null, "member2", "member3", "member2"]);
      expect(screen.getByText("Page 1 of 1 · 3 members")).toBeTruthy();
      expect(row(last).getByText("Commissioner")).toBeTruthy();
      expect(document.querySelector(".notification.is-warning")).toBeTruthy();
    });

    it("says no member matches when a change empties the list on screen, also after a later search failed (#718)", async () => {
      const server = await serveMembers();
      search("member21");
      await screen.findByText("Page 1 of 1 · 1 member");
      server.nextAnswer = jsonResponse({ detail: "nope" }, { status: 500 });
      search("");
      await screen.findByText("We could not load Admin portal data.");

      await deleteInvite();

      expect(server.searches).toEqual([null, "member21", null, "member21"]);
      expect(await screen.findByText("No members match this search.")).toBeTruthy();
    });

    it("keeps the empty text away while a failed search's error shows over the list a change emptied (#718)", async () => {
      const loadError = "We could not load Admin portal data.";
      const server = await serveMembers();
      search("member21");
      await screen.findByText("Page 1 of 1 · 1 member");
      const running = deferredResponse();
      server.nextAnswer = running.promise;
      search("member3");
      await waitFor(() => expect(server.searches).toHaveLength(3));
      fireEvent.click(row(last).getByRole("button", { name: `Delete signup invite for ${last}` }));
      await fireConfirmStep("Delete invite");
      await waitFor(() => expect(server.members).toHaveLength(20));

      running.resolve(jsonResponse({ detail: "nope" }, { status: 500 }));
      await screen.findByText("Signup invite deleted.");

      expect(server.searches).toEqual([null, "member21", "member3", "member21"]);
      expect(screen.queryByText(last)).toBeNull();
      expect(screen.getByText(loadError)).toBeTruthy();
      expect(screen.queryByText(/^No members/)).toBeNull();

      // A line about the form takes the error's place, and the reloaded list is empty.
      fireEvent.click(screen.getByRole("button", { name: "Send signup invite" }));
      expect(screen.queryByText(loadError)).toBeNull();
      expect(screen.getByText("No members match this search.")).toBeTruthy();
    });

    it("goes to page 1 on a new search", async () => {
      await serveMembers();
      openLastPage();

      search("member");

      expect(await screen.findByText("Page 1 of 2 · 20 members")).toBeTruthy();
    });

    it("checks the roles the member has in Edit roles, after each change too (#696)", async () => {
      await serveMembers();
      expect(heldRoles("embermage")).toEqual({ Commissioner: false, Scorekeeper: false });
      openLastPage();
      expect(heldRoles(last)).toEqual({ Commissioner: false, Scorekeeper: true });

      await assign();
      expect(heldRoles(last)).toEqual({ Commissioner: true, Scorekeeper: true });

      await remove();
      expect(heldRoles(last)).toEqual({ Commissioner: true, Scorekeeper: false });
    });
  });

  describe("website logs Load more (#714)", () => {
    // One page of the server's list. Entry n is n minutes old, so 0 and below are newer than entry 1.
    function logEntries(numbers: number[], hasMore: boolean): Response {
      return jsonResponse({
        items: numbers.map((number) => ({
          id: `audit-${number}`,
          action: `action.${number}`,
          outcome: "succeeded",
          actor_user_id: "user-1",
          resource_type: "user",
          resource_id: "user-2",
          season_id: null,
          request_id: `request-${number}`,
          metadata: {},
          created_at: new Date(Date.UTC(2026, 6, 4, 12, -number)).toISOString()
        })),
        pagination: { limit: 25, offset: 0, has_more: hasMore }
      });
    }

    // Entries `first` to `last`, newest first.
    function logPage(first: number, last: number, hasMore: boolean): Response {
      return logEntries(Array.from({ length: last - first + 1 }, (_, index) => first + index), hasMore);
    }

    // Answers each website logs request in turn; returns the requested query strings.
    function serveLogs(...answers: Array<Response | Promise<Response>>): string[] {
      const requests: string[] = [];
      globalThis.fetch = vi.fn((url: string) => {
        if (url.includes("/auth/me")) {
          return Promise.resolve(verifiedUserResponse(["audit.read"]));
        }
        if (url.includes("/admin/audit-logs")) {
          requests.push(url.split("?")[1]);
          return Promise.resolve(answers.shift() ?? logPage(1, 0, false));
        }
        return Promise.resolve(jsonResponse({}));
      }) as unknown as typeof fetch;
      return requests;
    }

    const loadMoreButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Load more" });
    const filterButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Filter logs" });
    const requestedOffsets = (requests: string[]) =>
      requests.map((request) => new URLSearchParams(request).get("offset"));
    const listedActions = () => screen.queryAllByText(/^action\.-?\d+$/).map((action) => action.textContent);
    const actions = (first: number, last: number) =>
      Array.from({ length: last - first + 1 }, (_, index) => `action.${first + index}`);

    it("appends the next page with the listed filters, not the unsubmitted ones", async () => {
      const nextPage = deferredResponse();
      const requests = serveLogs(logPage(1, 25, true), logPage(1, 25, true), nextPage.promise);
      renderAt("/admin/audit");
      await screen.findByText("Showing 25 entries, newest first");

      fireEvent.change(screen.getByLabelText("Log search"), { target: { value: "role" } });
      fireEvent.change(screen.getByLabelText("Outcome"), { target: { value: "succeeded" } });
      fireEvent.click(filterButton());
      await waitFor(() => expect(requests).toHaveLength(2));
      await waitFor(() => expect(loadMoreButton().disabled).toBe(false));
      fireEvent.change(screen.getByLabelText("Log search"), { target: { value: "not submitted" } });
      fireEvent.change(screen.getByLabelText("Outcome"), { target: { value: "failed" } });
      fireEvent.click(loadMoreButton());

      expect(requests[2]).toBe("limit=25&offset=25&outcome=succeeded&query=role");
      expect(loadMoreButton().disabled).toBe(true);
      expect(filterButton().disabled).toBe(true);
      expect(listedActions()).toEqual(actions(1, 25));
      // A line above the list would push it down.
      expect(screen.queryByText("Loading website logs…")).toBeNull();

      nextPage.resolve(logPage(26, 40, false));
      const countLine = await screen.findByText("Showing 40 entries, newest first");
      expect(listedActions()).toEqual(actions(1, 40));
      expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
      expect(document.activeElement).toBe(countLine);
    });

    it("continues after the rows the server sent and lists a repeated entry once", async () => {
      const requests = serveLogs(logPage(1, 25, true), logPage(24, 48, true), logPage(49, 50, false));
      renderAt("/admin/audit");
      await screen.findByText("Showing 25 entries, newest first");

      loadMoreButton().focus();
      fireEvent.click(loadMoreButton());
      await screen.findByText("Showing 48 entries, newest first");
      expect(document.activeElement).toBe(loadMoreButton());
      fireEvent.click(loadMoreButton());
      await screen.findByText("Showing 50 entries, newest first");

      expect(requestedOffsets(requests)).toEqual(["0", "25", "50"]);
      expect(listedActions()).toEqual(actions(1, 50));
    });

    it("lists no newer entry under older ones and goes on to the first page with older ones", async () => {
      // 26 new entries (-25 to 0) push the list down: offset 25 starts at the oldest new one.
      const requests = serveLogs(logPage(1, 25, true), logPage(0, 24, true), logPage(25, 49, true));
      renderAt("/admin/audit");
      await screen.findByText("Showing 25 entries, newest first");

      fireEvent.click(loadMoreButton());
      await screen.findByText("Showing 49 entries, newest first");

      expect(requestedOffsets(requests)).toEqual(["0", "25", "50"]);
      expect(listedActions()).toEqual(actions(1, 49));
    });

    it("retries from the offset it reached when a later page of one click fails", async () => {
      const requests = serveLogs(
        logPage(1, 25, true),
        logPage(0, 24, true),
        jsonResponse({ detail: "nope" }, { status: 500 }),
        logPage(25, 30, false)
      );
      renderAt("/admin/audit");
      await screen.findByText("Showing 25 entries, newest first");

      fireEvent.click(loadMoreButton());
      await screen.findByRole("alert");
      expect(listedActions()).toEqual(actions(1, 25));
      fireEvent.click(loadMoreButton());
      await screen.findByText("Showing 30 entries, newest first");

      expect(requestedOffsets(requests)).toEqual(["0", "25", "50", "50"]);
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("stops at the server's offset limit and says how to reach older entries", async () => {
      const limitText = "Older entries can't be shown here. Search or pick an outcome to narrow the list.";
      // One page of 9,999 repeats of the listed entry moves the offset to 10,000 without drawing a row.
      const repeats = Array.from({ length: 9_999 }, () => 1);
      const requests = serveLogs(logPage(1, 1, true), logEntries(repeats, true), logPage(2, 26, true));
      renderAt("/admin/audit");
      await screen.findByText("Showing 1 entry, newest first");
      expect(screen.queryByText(limitText)).toBeNull();

      fireEvent.click(loadMoreButton());
      const countLine = await screen.findByText("Showing 26 entries, newest first");

      expect(requestedOffsets(requests)).toEqual(["0", "1", "10000"]);
      expect(screen.getByText(limitText)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
      expect(document.activeElement).toBe(countLine);
    });

    it("starts again from the newest entries when the filters change", async () => {
      const requests = serveLogs(logPage(1, 25, true), logPage(26, 50, true), logPage(3, 3, false));
      renderAt("/admin/audit");
      await screen.findByText("Showing 25 entries, newest first");
      fireEvent.click(loadMoreButton());
      await screen.findByText("Showing 50 entries, newest first");

      fireEvent.change(screen.getByLabelText("Outcome"), { target: { value: "failed" } });
      fireEvent.click(filterButton());

      expect(await screen.findByText("Showing 1 entry, newest first")).toBeTruthy();
      expect(requests[2]).toBe("limit=25&offset=0&outcome=failed");
      expect(listedActions()).toEqual(["action.3"]);
      expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    });

    it("shows no count line for an empty list", async () => {
      serveLogs(logPage(1, 0, false));
      renderAt("/admin/audit");

      expect(await screen.findByText("No log entries yet.")).toBeTruthy();
      expect(screen.queryByText(/^Showing/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    });

    it("keeps the rows and the button when a page fails, until a load succeeds", async () => {
      const failure = () => jsonResponse({ detail: "nope" }, { status: 500 });
      const retry = deferredResponse();
      const requests = serveLogs(logPage(1, 25, true), failure(), retry.promise);
      renderAt("/admin/audit");
      await screen.findByText("Showing 25 entries, newest first");

      fireEvent.click(loadMoreButton());
      const error = await screen.findByRole("alert");
      expect(listedActions()).toEqual(actions(1, 25));
      // Where the admin just clicked (AID-814): after the rows, before the count and the button.
      const follows = Node.DOCUMENT_POSITION_FOLLOWING;
      expect(screen.getByText("action.25").compareDocumentPosition(error) & follows).toBeTruthy();
      expect(error.compareDocumentPosition(screen.getByText(/^Showing 25/)) & follows).toBeTruthy();
      expect(error.compareDocumentPosition(loadMoreButton()) & follows).toBeTruthy();
      await waitFor(() => expect(loadMoreButton().disabled).toBe(false));

      fireEvent.click(loadMoreButton());
      expect(requests[2]).toBe("limit=25&offset=25");
      expect(error.isConnected).toBe(true);
      retry.resolve(logPage(26, 30, false));
      await screen.findByText("Showing 30 entries, newest first");
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("shows a failed filter's error at the top, in place of a failed page's", async () => {
      const failure = () => jsonResponse({ detail: "nope" }, { status: 500 });
      serveLogs(logPage(1, 25, true), failure(), failure(), failure());
      renderAt("/admin/audit");
      await screen.findByText("Showing 25 entries, newest first");
      const isAboveRows = () =>
        Boolean(
          screen.getByRole("alert").compareDocumentPosition(screen.getByText("action.1")) &
            Node.DOCUMENT_POSITION_FOLLOWING
        );

      fireEvent.click(loadMoreButton());
      await screen.findByRole("alert");
      expect(isAboveRows()).toBe(false);

      fireEvent.click(filterButton());
      expect(screen.queryByRole("alert")).toBeNull();
      await screen.findByRole("alert");
      expect(isAboveRows()).toBe(true);

      fireEvent.click(loadMoreButton());
      await waitFor(() => expect(isAboveRows()).toBe(false));
    });

    it.each([
      ["rows", () => logPage(26, 50, true)],
      ["error", () => jsonResponse({ detail: "nope" }, { status: 500 })]
    ])("drops a late answer's %s once newer filters were asked for", async (_kind, lateAnswer) => {
      const late = deferredResponse();
      serveLogs(logPage(1, 25, true), late.promise, logPage(60, 61, false));
      renderAt("/admin/audit");
      await screen.findByText("Showing 25 entries, newest first");
      fireEvent.click(loadMoreButton());

      fireEvent.submit(filterButton().closest("form")!);
      await screen.findByText("Showing 2 entries, newest first");
      await act(async () => {
        late.resolve(lateAnswer());
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(listedActions()).toEqual(actions(60, 61));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    });
  });

  describe("labels and messages (#718)", () => {
    type Answer = () => Response;

    const loadError = "We could not load Admin portal data.";
    const refusal = "The server refused this.";
    const failed: Answer = () => jsonResponse({ detail: "nope" }, { status: 500 });
    const offline: Answer = () => {
      throw new TypeError("Failed to fetch");
    };
    const refused: Answer = () => jsonResponse({ error: { code: "refused", message: refusal } }, { status: 409 });
    const done: Answer = () => new Response(null, { status: 204 });
    const noMembers: Answer = () => membersResponse(0);
    const noLogs: Answer = () =>
      jsonResponse({ items: [], pagination: { limit: 25, offset: 0, has_more: false } });

    const scorekeeper = {
      id: "role-9",
      slug: "scorekeeper",
      display_name: "Scorekeeper",
      description: "Records results.",
      is_protected: false,
      is_system: false,
      is_default: false,
      is_admin_role: false,
      deleted_at: null as string | null,
      permissions: ["scryfall_sync.write"]
    };
    const scorekeeperRole: Answer = () => jsonResponse({ role: scorekeeper });
    const oneRole: Answer = () => jsonResponse({ roles: [scorekeeper] });

    // A member with a role to remove, a role to assign and an invite to delete.
    const oneMember: Answer = () =>
      jsonResponse({
        items: [
          {
            id: "user-2",
            username: "embermage",
            display_name: "Ember Mage",
            status: "active",
            email_verified: true,
            pending_invite: true,
            invite_email: "ember@example.test",
            last_login_at: null,
            created_at: "2026-06-01T12:00:00Z",
            roles: ["member", "scorekeeper"],
            effective_permissions: ["season_vault.read"]
          }
        ],
        pagination: { limit: 100, offset: 0, has_more: false }
      });

    // Opens an Admin page. Each request, "GET /members", gets its answers in turn and then the last one again.
    // Returns the requests, in order.
    function open(path: string, answers: Record<string, Answer[]>): string[] {
      const requests: string[] = [];
      const served: Record<string, Answer[]> = {
        "GET /members": [oneMember],
        "GET /rbac/permissions": [() => permissionsResponse(false, [STANDINGS_READ])],
        "GET /rbac/roles": [() => rolesResponse()],
        "GET /scryfall-sync": [() => syncStatusResponse()],
        ...answers
      };
      globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("/auth/me")) return verifiedUserResponse();
        const request = `${init?.method ?? "GET"} ${url.split("/admin")[1].split("?")[0]}`;
        requests.push(request);
        const [answer, ...later] = served[request];
        if (later.length > 0) {
          served[request] = later;
        }
        return answer();
      }) as unknown as typeof fetch;
      renderAt(path);
      return requests;
    }

    const type = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

    it.each<[string, object, string, string]>([
      ["deleted", { deleted_at: "2026-07-01T12:00:00Z" }, "Custom · Deleted", "Custom"],
      ["deleted and protected", { deleted_at: "2026-07-01T12:00:00Z", is_protected: true }, "Custom · Deleted", "Custom"],
      ["protected", { is_protected: true }, "Custom · Protected", "Custom"],
      ["admin", { is_admin_role: true, is_system: true }, "System · Protected", "Admin"],
      ["system", { is_system: true }, "System · Editable", "System"],
      ["default", { is_default: true, is_system: true }, "System · Editable", "Default"],
      ["custom", {}, "Custom · Editable", "Custom"]
    ])("labels a role by its state and kind: %s", async (_kind, flags, label, accessLevel) => {
      open("/admin/roles-permissions", {
        "GET /rbac/roles": [() => jsonResponse({ roles: [{ ...scorekeeper, ...flags }] })]
      });

      const detail = within((await screen.findByText("Access level")).closest("article") as HTMLElement);
      // One chip in the role's head: its kind and state (#712).
      expect(detail.getByText(label).className).toBe("psl-season-status is-flat");
      expect(detail.getByText("Access level").nextElementSibling?.textContent).toBe(accessLevel);
      expect(screen.getByText("1 role")).toBeTruthy();
    });

    it.each([
      [1, 1, "1 error", "1 warning"],
      [2, 0, "2 errors", "0 warnings"]
    ])("counts %i recent errors and %i warnings in agreement", async (errors, warnings, errorText, warningText) => {
      const health = await healthResponse().json();
      open("/admin/health", {
        "GET /health": [
          () => jsonResponse({ ...health, recent_error_count: errors, recent_warning_count: warnings })
        ]
      });

      expect(await screen.findByText(errorText)).toBeTruthy();
      expect(screen.getByText(warningText)).toBeTruthy();
    });

    it.each([
      ["the server fails", failed, "We could not load database health."],
      ["the network fails", offline, "We could not load database health."],
      ["the server refuses", refused, refusal]
    ])("shows the health error inside its panel when %s", async (_name, answer, message) => {
      open("/admin/health", { "GET /health": [answer] });

      const error = await screen.findByRole("alert");
      expect(error.textContent).toBe(message);
      expect(
        within(error.closest("article") as HTMLElement).getByRole("heading", { name: "Operational summary" })
      ).toBeTruthy();
      expect(screen.queryByText("Overall status")).toBeNull();
    });

    it("says why no member is listed, by the search on screen and not the unsent one", async () => {
      open("/admin", { "GET /members": [noMembers] });
      expect(await screen.findByText("No members yet.")).toBeTruthy();

      type("Search members", "zzz");
      expect(screen.getByText("No members yet.")).toBeTruthy();
      click("Search members");
      expect(await screen.findByText("No members match this search.")).toBeTruthy();

      // The API client trims a search, so a blank one asks for everyone.
      type("Search members", "  ");
      expect(screen.getByText("No members match this search.")).toBeTruthy();
      click("Search members");
      expect(await screen.findByText("No members yet.")).toBeTruthy();

      // Not a failed load.
      click("Send signup invite");
      expect(screen.getByText("Enter an email address before sending an invite.")).toBeTruthy();
      expect(screen.getByText("No members yet.")).toBeTruthy();
    });

    it.each<[string, Answer[]]>([
      ["the first load", [failed, noMembers]],
      ["a search over an empty list", [noMembers, offline, noMembers]]
    ])("doesn't say no member is listed when %s fails, until a load succeeds", async (_name, answers) => {
      open("/admin", { "GET /members": answers });
      if (answers.length > 2) {
        await screen.findByText("No members yet.");
        type("Search members", "zzz");
        click("Search members");
      }
      expect(await screen.findByText(loadError)).toBeTruthy();
      expect(screen.queryByText(/^No members/)).toBeNull();

      // The next action clears the error, not the failure.
      type("Invite email", "new-player@example.test");
      click("Send signup invite");
      fireEvent.click(within(await findStepDialog("Send invite")).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByText(loadError)).toBeNull();
      expect(screen.queryByText(/^No members/)).toBeNull();

      type("Search members", "zzz");
      click("Search members");
      expect(await screen.findByText("No members match this search.")).toBeTruthy();
    });

    it("says why no log entry is listed, by the filters on screen and not the unsent ones", async () => {
      open("/admin/audit", { "GET /audit-logs": [noLogs] });
      expect(await screen.findByText("No log entries yet.")).toBeTruthy();

      type("Log search", "zzz");
      type("Outcome", "failed");
      expect(screen.getByText("No log entries yet.")).toBeTruthy();
      type("Outcome", "");
      click("Filter logs");
      expect(await screen.findByText("No log entries match these filters.")).toBeTruthy();

      type("Log search", "  ");
      click("Filter logs");
      expect(await screen.findByText("No log entries yet.")).toBeTruthy();

      type("Outcome", "denied");
      click("Filter logs");
      expect(await screen.findByText("No log entries match these filters.")).toBeTruthy();
    });

    it.each<[string, Answer[]]>([
      ["the first load", [offline, noLogs]],
      ["a filter over an empty list", [noLogs, failed, noLogs]]
    ])("doesn't say no log entry is listed when %s fails, until a load succeeds", async (_name, answers) => {
      open("/admin/audit", { "GET /audit-logs": answers });
      if (answers.length > 2) {
        await screen.findByText("No log entries yet.");
        type("Log search", "zzz");
        click("Filter logs");
      }
      expect((await screen.findByRole("alert")).textContent).toBe(loadError);
      expect(screen.queryByText(/^No log entries/)).toBeNull();

      type("Log search", "zzz");
      click("Filter logs");
      expect(await screen.findByText("No log entries match these filters.")).toBeTruthy();
    });

    it("says nothing about roles that failed to load, but shows one created after that", async () => {
      open("/admin/roles-permissions", {
        "DELETE /rbac/roles/scorekeeper": [done],
        "GET /rbac/roles": [failed],
        "POST /rbac/roles": [scorekeeperRole]
      });
      const expectNoRolesText = () => {
        expect(screen.queryByText(/^\d+ roles?$/)).toBeNull();
        expect(screen.queryByText("No roles returned.")).toBeNull();
        expect(screen.queryByText("Select or create a role to manage permissions.")).toBeNull();
      };
      expect(await screen.findByText(loadError)).toBeTruthy();
      expectNoRolesText();

      click("+ New role");
      click("Create role");
      expect(screen.getByText("Role slug and display name are required.")).toBeTruthy();
      expect(screen.queryByText(loadError)).toBeNull();
      expectNoRolesText();

      type("Role slug", "scorekeeper");
      type("Display name", "Scorekeeper");
      click("Create role");
      await fireConfirmStep(/^Create role$/);
      expect(await screen.findByRole("heading", { name: "Scorekeeper" })).toBeTruthy();
      expect(screen.getByRole("button", { current: true, name: /^Scorekeeper/ })).toBeTruthy();
      // The server has more roles than the created one.
      expect(screen.queryByText(/^\d+ roles?$/)).toBeNull();
      // The permissions failed to load too, so no filter hides them.
      expect(screen.queryByText("No permissions match the current filters.")).toBeNull();

      click("Delete Scorekeeper");
      await fireConfirmStep("Delete role");
      expect(await screen.findByText("Role Scorekeeper deleted.")).toBeTruthy();
      expectNoRolesText();
    });

    it("still says when no permission matches the filters", async () => {
      open("/admin/roles-permissions", { "GET /rbac/roles": [oneRole] });
      await screen.findByText("Access level");

      type("Search permissions", "zzz");

      expect(screen.getByText("No permissions match the current filters.")).toBeTruthy();
    });

    interface Change {
      ask: () => void;
      button: string | RegExp;
      failure: string;
      path: string;
      ready: string;
      request: string;
    }

    // The member is a pending invite, listed by its email (#712).
    const assignRole: Change = {
      ask: () => editRoles("ember@example.test", { Commissioner: true }),
      button: "Assign role",
      failure: "We could not save this role change. Try again.",
      path: "/admin",
      ready: "ember@example.test",
      request: "POST /members/user-2/roles"
    };
    const removeRole: Change = {
      ...assignRole,
      ask: () => click("Remove scorekeeper from ember@example.test"),
      button: "Remove role",
      request: "DELETE /members/user-2/roles/scorekeeper"
    };
    const deleteInvite: Change = {
      ...assignRole,
      ask: () => click("Delete signup invite for ember@example.test"),
      button: "Delete invite",
      failure: "We could not delete this signup invite. Try again.",
      request: "DELETE /account-invites/user-2"
    };
    const sendInvite: Change = {
      ...assignRole,
      ask: () => {
        type("Invite email", "new-player@example.test");
        click("Send signup invite");
      },
      button: "Send invite",
      failure: "We could not send this signup invite. Try again.",
      request: "POST /account-invites"
    };
    const grantPermission: Change = {
      ask: () => click("Standings Read"),
      button: "Grant permission",
      failure: "We could not save this permission change. Try again.",
      path: "/admin/roles-permissions",
      ready: "Access level",
      request: "POST /rbac/roles/scorekeeper/permissions"
    };
    const removePermission: Change = {
      ...grantPermission,
      ask: () => click("Scryfall Sync Write"),
      button: "Remove permission",
      request: "DELETE /rbac/roles/scorekeeper/permissions/scryfall_sync.write"
    };
    const createRole: Change = {
      ...grantPermission,
      ask: () => {
        click("+ New role");
        type("Role slug", "judge");
        type("Display name", "Judge");
        click("Create role");
      },
      button: /^Create role$/,
      failure: "We could not save this role. Try again.",
      request: "POST /rbac/roles"
    };
    const deleteRole: Change = {
      ...grantPermission,
      ask: () => click("Delete Scorekeeper"),
      button: "Delete role",
      failure: "We could not delete this role. Try again.",
      request: "DELETE /rbac/roles/scorekeeper"
    };
    const runSync: Change = {
      ask: () => click("Run sync"),
      button: "Run sync",
      failure: "We could not start the card sync. Try again.",
      path: "/admin/scryfall-sync",
      ready: "Ready",
      request: "POST /scryfall-sync"
    };

    it.each<[string, Change]>([
      ["assigning a role", assignRole],
      ["removing a role", removeRole],
      ["sending an invite", sendInvite],
      ["deleting an invite", deleteInvite],
      ["creating a role", createRole],
      ["granting a permission", grantPermission],
      ["removing a permission", removePermission],
      ["deleting a role", deleteRole],
      ["running a sync", runSync]
    ])("says in the confirm step that %s failed, or why the server refused", async (_name, change) => {
      open(change.path, {
        ...(change.path === "/admin/roles-permissions" ? { "GET /rbac/roles": [oneRole] } : {}),
        [change.request]: [failed, offline, refused]
      });
      await screen.findByText(change.ready);
      change.ask();
      const message = async () => (await within(await findStepDialog(change.button)).findByRole("alert")).textContent;

      await fireConfirmStep(change.button);
      expect(await message()).toBe(change.failure);
      await fireConfirmStep(change.button);
      expect(await message()).toBe(change.failure);
      await fireConfirmStep(change.button);
      expect(await message()).toBe(refusal);
    });

    describe.each<[string, Change, Answer]>([
      ["assigning a role", assignRole, () => memberRolesResponse()],
      ["removing a role", removeRole, () => memberRolesResponse(["member"])],
      ["deleting an invite", deleteInvite, done]
    ])("the reload after %s", (_name, change, saved) => {
      it.each<[string, Answer, string]>([
        ["fails", failed, loadError],
        ["is refused", refused, refusal]
      ])("isn't taken for a failed change when it %s", async (_outcome, reload, message) => {
        const requests = open("/admin", { "GET /members": [oneMember, reload], [change.request]: [saved] });
        await screen.findByText("ember@example.test");
        change.ask();

        await fireConfirmStep(change.button);

        const step = within(await findStepDialog(change.button));
        expect((await step.findByRole("alert")).textContent).toBe(message);
        expect(requests.filter((request) => !request.startsWith("GET "))).toEqual([change.request]);
      });
    });

    it("gives each log outcome its own text and tone", async () => {
      const { items, pagination } = await auditLogsResponse().json();
      const outcomes = ["succeeded", "failed", "denied"].map((outcome) => ({ ...items[0], id: outcome, outcome }));
      open("/admin/audit", { "GET /audit-logs": [() => jsonResponse({ items: outcomes, pagination })] });
      await screen.findByText("Showing 3 entries, newest first");

      expect(
        Array.from(document.querySelectorAll(".psl-admin-log-row .psl-season-status"), (badge) => [
          badge.textContent,
          badge.className
        ])
      ).toEqual([
        ["Succeeded", "psl-season-status is-flat is-done"],
        ["Failed", "psl-season-status is-flat is-bad"],
        ["Denied", "psl-season-status is-flat is-wait"]
      ]);
    });
  });

  describe("section access (#720)", () => {
    const sectionTitles = ["Members", "Roles & Permissions", "Scryfall sync", "Database health", "Website logs"];
    const membersReason = "You can view members but not change them.";
    const rolesReason = "You can view roles but not change them.";

    // A custom role that can be deleted, and a member with a removable role and a pending invite, listed by its email
    // (#712). The grid offers a box to grant beside the role's held one (#695).
    async function mockPortal(roles: string[], permissions: string[], customRole: object = {}) {
      const rolesBody = await rolesResponse().json();
      rolesBody.roles.push({
        ...rolesBody.roles[2],
        id: "role-3",
        slug: "scorekeeper",
        display_name: "Scorekeeper",
        is_system: false,
        permissions: ["scryfall_sync.write"],
        ...customRole
      });
      const membersBody = await membersResponse(11).json();
      Object.assign(membersBody.items[0], {
        invite_email: "ember@example.test",
        pending_invite: true,
        roles: ["member", "scorekeeper"]
      });
      const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) => {
        if (url.includes("/auth/me")) return verifiedUserResponse(permissions, roles);
        if (url.includes("/admin/rbac/roles")) return jsonResponse(rolesBody);
        if (url.includes("/admin/rbac/permissions")) return permissionsResponse(false, [STANDINGS_READ]);
        if (url.includes("/admin/members")) return jsonResponse(membersBody);
        if (url.includes("/admin/scryfall-sync")) return syncStatusResponse();
        if (url.includes("/admin/health")) return healthResponse();
        if (url.includes("/admin/audit")) return auditLogsResponse();
        return jsonResponse({});
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      return fetchMock;
    }

    function writes(fetchMock: Awaited<ReturnType<typeof mockPortal>>) {
      return fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== "GET");
    }

    function isDisabled(element: HTMLElement) {
      return (element as HTMLButtonElement).disabled;
    }

    it.each<[string, string[], string[], string[]]>([
      ["the admin role alone", ["admin"], [], sectionTitles],
      ["the admin wildcard alone", ["member"], ["admin.*"], sectionTitles],
      ["one section's read permission", ["member"], ["site_health.read"], ["Database health"]],
      ["one section's write permission", ["member"], ["scryfall_sync.write"], ["Scryfall sync"]],
      ["no Admin role or permission", ["member"], ["season_overview.read"], []]
    ])("offers the same Admin access on Home, the route and the rail for %s", async (_who, roles, permissions, open) => {
      await mockPortal(roles, permissions);

      const home = renderAt("/home");
      const tiles = await screen.findByRole("navigation", { name: "League destinations" });
      expect(within(tiles).queryByRole("link", { name: /^Admin\b/ }) !== null).toBe(open.length > 0);
      home.unmount();

      renderAt("/admin");
      if (open.length === 0) {
        expect(await screen.findByText("You do not have permission to view this page.")).toBeTruthy();
        return;
      }
      const rail = await screen.findByRole("navigation", { name: "Admin portal sections" });
      // The links, in order, by their names: a phone's short names and the hints are hidden from them (#712).
      expect(open.map((title) => within(rail).getByRole("link", { name: title }))).toEqual(
        within(rail).getAllByRole("link")
      );
      expect(screen.getByRole("heading", { level: 2, name: open[0] })).toBeTruthy();
    });

    it("opens Scryfall sync and lets the admin role run it without a permission", async () => {
      await mockPortal(["admin"], []);

      renderAt("/admin/scryfall-sync");

      expect(await screen.findByText("Ready")).toBeTruthy();
      expect(isDisabled(screen.getByRole("button", { name: "Run sync" }))).toBe(false);
      expect(screen.queryByText("You can view sync status but not start a sync.")).toBeNull();
    });

    it("disables every Members change with the reason for a read-only user, and keeps reading", async () => {
      const fetchMock = await mockPortal(["member"], ["user_management.read"]);

      renderAt("/admin");

      expect(await screen.findByText("ember@example.test")).toBeTruthy();
      expect(screen.getAllByText(membersReason)).toHaveLength(1);
      const inviteEmail = screen.getByRole("textbox", { description: membersReason, name: "Invite email" });
      const row = within(screen.getByText("ember@example.test").closest("tr") as HTMLElement);
      for (const control of [
        inviteEmail,
        screen.getByRole("button", { description: membersReason, name: "Send signup invite" }),
        row.getByRole("button", { description: membersReason, name: "Delete signup invite for ember@example.test" }),
        row.getByRole("button", { description: membersReason, name: "Remove Scorekeeper from ember@example.test" }),
        row.getByRole("button", { description: membersReason, name: "Edit roles for ember@example.test" })
      ]) {
        expect(isDisabled(control)).toBe(true);
      }

      fireEvent.change(inviteEmail, { target: { value: "new-player@example.test" } });
      fireEvent.submit(inviteEmail.closest("form") as HTMLFormElement);
      expect(screen.queryByRole("dialog")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(screen.getByText("Page 2 of 2 · 11 members")).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Search members"), { target: { value: "ember" } });
      fireEvent.click(screen.getByRole("button", { name: "Search members" }));
      await waitFor(() => {
        expect(fetchMock.mock.calls.some(([url]) => url.includes("/admin/members") && url.includes("ember"))).toBe(true);
      });
      expect(writes(fetchMock)).toEqual([]);
    });

    it("disables every Roles change with the reason for a read-only user, and keeps reading", async () => {
      const fetchMock = await mockPortal(["member"], ["role_management.read"]);

      renderAt("/admin/roles-permissions");

      const deleteRole = await screen.findByRole("button", { description: rolesReason, name: "Delete Scorekeeper" });
      fireEvent.click(screen.getByRole("button", { name: /^Scorekeeper/ }));
      expect(screen.getByText("Custom · Editable")).toBeTruthy();
      expect(screen.getAllByText(rolesReason)).toHaveLength(1);
      // New role doesn't open its form, and neither grid box changes anything (#695).
      for (const control of [
        deleteRole,
        screen.getByRole("button", { description: rolesReason, name: "+ New role" }),
        screen.getByRole("button", { description: rolesReason, name: "Standings Read" }),
        screen.getByRole("button", { description: rolesReason, name: "Scryfall Sync Write" })
      ]) {
        expect(isDisabled(control)).toBe(true);
      }
      expect(screen.queryByRole("textbox", { name: "Role slug" })).toBeNull();

      fireEvent.change(screen.getByLabelText("Search permissions"), { target: { value: "scryfall" } });
      expect(screen.queryByRole("button", { name: "Standings Read" })).toBeNull();
      expect(isDisabled(screen.getByLabelText("Module"))).toBe(false);
      expect(writes(fetchMock)).toEqual([]);
    });

    it.each<[string, string[], string[]]>([
      ["the admin role alone", ["admin"], []],
      ["the write permissions", ["member"], ["user_management.write", "role_management.write"]]
    ])("enables the Members and Roles changes with no reason for %s", async (_who, roles, permissions) => {
      await mockPortal(roles, permissions);

      const members = renderAt("/admin");
      const remove = await screen.findByRole("button", { name: "Remove Scorekeeper from ember@example.test" });
      const send = screen.getByRole("button", { name: "Send signup invite" });
      for (const control of [remove, send, screen.getByLabelText("Invite email")]) {
        expect(isDisabled(control)).toBe(false);
        expect(control.hasAttribute("aria-describedby")).toBe(false);
      }
      expect(screen.queryByText(membersReason)).toBeNull();
      members.unmount();

      renderAt("/admin/roles-permissions");
      const deleteRole = await screen.findByRole("button", { name: "Delete Scorekeeper" });
      fireEvent.click(screen.getByRole("button", { name: /^Scorekeeper/ }));
      for (const name of ["+ New role", "Standings Read", "Scryfall Sync Write"]) {
        expect(isDisabled(screen.getByRole("button", { name }))).toBe(false);
      }
      expect(isDisabled(deleteRole)).toBe(false);
      expect(screen.queryByText(rolesReason)).toBeNull();
    });

    it("keeps each section to its own permission for a member with write on one and read on another (#719)", async () => {
      const fetchMock = await mockPortal(["member"], ["user_management.write", "role_management.read"]);

      const members = renderAt("/admin");
      const remove = await screen.findByRole("button", { name: "Remove Scorekeeper from ember@example.test" });
      for (const control of [remove, screen.getByRole("button", { name: "Send signup invite" })]) {
        expect(isDisabled(control)).toBe(false);
        expect(control.hasAttribute("aria-describedby")).toBe(false);
      }
      expect(screen.queryByText(membersReason)).toBeNull();
      members.unmount();

      const rolesPage = renderAt("/admin/roles-permissions");
      expect(
        isDisabled(await screen.findByRole("button", { description: rolesReason, name: "Delete Scorekeeper" }))
      ).toBe(true);
      const newRole = screen.getByRole("button", { description: rolesReason, name: "+ New role" });
      expect(isDisabled(newRole)).toBe(true);
      fireEvent.click(newRole);
      expect(screen.queryByRole("textbox", { name: "Role slug" })).toBeNull();
      expect(writes(fetchMock)).toEqual([]);
      rolesPage.unmount();

      renderAt("/admin/scryfall-sync");
      expect(await screen.findByText("You do not have permission to view Scryfall sync.")).toBeTruthy();
      expect(fetchMock.mock.calls.some(([url]) => url.includes("/admin/scryfall-sync"))).toBe(false);
    });

    it("says which permission opens each rail section that is off (#719)", async () => {
      await mockPortal(["member"], ["site_health.read"]);

      renderAt("/admin");

      const rail = within(await screen.findByRole("navigation", { name: "Admin portal sections" }));
      const closed = sectionTitles.filter((title) => title !== "Database health");
      for (const title of closed) {
        const reason = `You need the ${title} permission.`;
        expect(isDisabled(rail.getByRole("button", { description: reason, name: title }))).toBe(true);
        // In sight under its chip on a phone, where the rail is one row (#713).
        const item = rail.getByText(reason).parentElement as HTMLElement;
        expect(browserCascadedValue(item, "flex-direction", [], PHONE_VIEWPORT)).toBe("column");
      }
      expect(rail.getAllByText(/^You need the/)).toHaveLength(closed.length);
      expect(rail.getByRole("link", { name: "Database health" }).hasAttribute("aria-describedby")).toBe(false);
    });

    it("gives no rail reason to an admin, who can open every section (#719)", async () => {
      await mockPortal(["admin"], []);

      renderAt("/admin");

      const rail = within(await screen.findByRole("navigation", { name: "Admin portal sections" }));
      expect(rail.getAllByRole("link")).toHaveLength(sectionTitles.length);
      expect(rail.queryByText(/^You need the/)).toBeNull();
    });

    it.each<[string, object, string]>([
      ["protected", { is_protected: true }, "This role is protected and can't be changed."],
      [
        "deleted",
        { deleted_at: "2026-07-01T12:00:00Z", is_protected: true },
        "This role is deleted and can't be changed."
      ]
    ])("says once why a %s role's permissions can't be changed (#719)", async (_state, customRole, reason) => {
      await mockPortal(["admin"], [], customRole);

      renderAt("/admin/roles-permissions");

      fireEvent.click(await screen.findByRole("button", { name: /^Scorekeeper/ }));
      for (const name of ["Standings Read", "Scryfall Sync Write"]) {
        expect(isDisabled(screen.getByRole("button", { description: reason, name }))).toBe(true);
      }
      expect(screen.getAllByText(reason)).toHaveLength(1);

      fireEvent.click(screen.getByRole("button", { name: /^Commissioner/ }));
      expect(screen.queryByText(reason)).toBeNull();
      const grants = within(screen.getByRole("table")).getAllByRole("button", { pressed: false });
      expect(grants.length).toBeGreaterThan(0);
      for (const grant of grants) {
        expect(isDisabled(grant)).toBe(false);
        expect(grant.hasAttribute("aria-describedby")).toBe(false);
      }
    });

    it("keeps the read-only reason on a protected role for a user who can't change any role (#719)", async () => {
      await mockPortal(["member"], ["role_management.read"], { is_protected: true });

      renderAt("/admin/roles-permissions");

      fireEvent.click(await screen.findByRole("button", { name: /^Scorekeeper/ }));
      for (const name of ["Standings Read", "Scryfall Sync Write"]) {
        expect(isDisabled(screen.getByRole("button", { description: rolesReason, name }))).toBe(true);
      }
      expect(screen.queryByText("This role is protected and can't be changed.")).toBeNull();
    });

    it("names the access toggle after its state and its member (#719)", async () => {
      await mockPortal(["admin"], []);

      renderAt("/admin");

      // The second member; the first is a pending invite, named by its email (#712).
      const toggle = await screen.findByRole("button", { expanded: false, name: "Show access for member2" });
      expect(toggle.textContent).toBe("Access ▸");

      fireEvent.click(toggle);
      expect(screen.getByRole("button", { expanded: true, name: "Hide access for member2" })).toBe(toggle);
      expect(toggle.textContent).toBe("Access ▾");

      fireEvent.click(toggle);
      expect(screen.getByRole("button", { expanded: false, name: "Show access for member2" })).toBe(toggle);
    });
  });
});
