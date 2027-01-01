import { MemoryDataRouter } from "../dataRouter";
import { findLeaveDialog, findStepDialog, fireConfirmStep } from "../confirmStep";
import { browserCascadedValue, cascadedValue, DESKTOP_VIEWPORT, PHONE_VIEWPORT, shownText } from "../cssCascade";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLocation } from "react-router-dom";

import { AppRoutes } from "../../src/routes/AppRoutes";

// The Admin portal as the mockup draws it (#712, #711), with #695's grid, #696's Edit roles and #713's phones.

const originalFetch = globalThis.fetch;
const originalMatchMedia = window.matchMedia;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" }, ...init });
}

const ADMIN_USER = {
  user: {
    id: "user-1",
    email: "admin@example.test",
    username: "picard",
    display_name: "Jean-Luc",
    email_verified: true,
    disabled: false,
    roles: ["admin"],
    permissions: []
  }
};

function role(slug: string, displayName: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `role-${slug}`,
    slug,
    display_name: displayName,
    description: null,
    is_protected: false,
    is_system: false,
    is_default: false,
    is_admin_role: false,
    deleted_at: null,
    permissions: [] as string[],
    ...overrides
  };
}

const ROLES = [
  role("admin", "Admin", {
    description: "Protected recovery role.",
    is_admin_role: true,
    is_protected: true,
    is_system: true,
    permissions: ["audit.read", "role_management.read"]
  }),
  role("commissioner", "Commissioner", {
    description: "Runs seasons: settings, schedule, results, playoffs",
    is_system: true,
    permissions: ["season_overview.write", "standings.read"]
  }),
  role("member", "Member", {
    description: "Default player access.",
    is_default: true,
    is_protected: true,
    is_system: true,
    permissions: ["standings.read"]
  }),
  role("scorekeeper", "Scorekeeper")
];

function permission(moduleName: string, action: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `permission-${moduleName}-${action}`,
    module_name: moduleName,
    action,
    permission_key: `${moduleName}.${action}`,
    display_name: `${moduleName} ${action}`,
    description: null,
    is_wildcard: action === "*",
    is_admin_only: false,
    is_assignable: action !== "*",
    ...overrides
  };
}

const PERMISSIONS = [
  permission("season_overview", "read"),
  permission("season_overview", "write"),
  permission("standings", "read"),
  permission("standings", "write"),
  permission("audit", "read", { is_admin_only: true }),
  permission("role_management", "read", { is_admin_only: true })
];

function member(username: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `user-${username}`,
    username,
    display_name: null,
    status: "active",
    email_verified: true,
    pending_invite: false,
    invite_email: null,
    last_login_at: "2026-12-11T15:00:00Z",
    created_at: "2026-06-01T12:00:00Z",
    roles: ["member"],
    effective_permissions: ["standings.read", "season_overview.read", "profile_vault.write"],
    ...overrides
  };
}

const MEMBERS = [
  member("picard", {
    display_name: "Jean-Luc",
    last_login_at: "2026-12-28T18:28:00Z",
    roles: ["admin", "member"],
    effective_permissions: ["audit.read", "season_settings.write", "standings.read"]
  }),
  member("riker", {
    roles: ["commissioner", "member"],
    effective_permissions: ["season_overview.write", "season_settings.write", "standings.read"]
  }),
  member("data", { last_login_at: null }),
  member("invite_0123456789abcdef", {
    display_name: null,
    email_verified: false,
    invite_email: "yar@example.com",
    last_login_at: null,
    pending_invite: true,
    roles: ["member"],
    status: "pending_verification",
    created_at: "2026-12-09T15:00:00Z"
  })
];

const SYNC_RUN = {
  id: "run-1",
  status: "succeeded",
  started_at: "2026-12-02T17:13:00Z",
  finished_at: "2026-12-02T17:13:40Z",
  sets_seen_count: 1070,
  sets_upserted_count: 304,
  sets_failed_count: 0,
  cards_seen_count: 120278,
  cards_upserted_count: 80781,
  cards_failed_count: 0,
  safe_error_summary: null
};

const HEALTH = {
  overall_status: "healthy",
  database_status: "healthy",
  connection_status: "connected",
  recent_error_count: 0,
  recent_warning_count: 1,
  last_checked_at: "2026-12-28T18:31:00Z",
  latest_sync_status: "succeeded",
  latest_sync_finished_at: "2026-12-02T17:13:40Z"
};

function logEntry(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    action: "auth.login",
    outcome: "succeeded",
    actor_user_id: "user-1",
    actor_username: "picard",
    resource_type: null,
    resource_id: null,
    season_id: null,
    request_id: null,
    metadata: {},
    created_at: "2026-12-12T23:28:00Z",
    ...overrides
  };
}

type Route = (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;

// Serves the Admin API by URL; `route` answers first, for a test's own writes or replies.
function serveAdmin(route: Route = () => undefined, sync: Record<string, unknown> = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const own = await route(url, init);
    if (own) {
      return own;
    }
    if (url.includes("/auth/me")) {
      return jsonResponse(ADMIN_USER);
    }
    if (url.includes("/admin/rbac/roles")) {
      return jsonResponse({ roles: ROLES });
    }
    if (url.includes("/admin/rbac/permissions")) {
      return jsonResponse({ permissions: PERMISSIONS });
    }
    if (url.includes("/admin/members")) {
      return jsonResponse({ items: MEMBERS, pagination: { has_more: false, limit: 100, offset: 0 } });
    }
    if (url.includes("/admin/scryfall-sync")) {
      return jsonResponse({ is_running: false, latest_run: SYNC_RUN, sync_mode: "manual", ...sync });
    }
    if (url.includes("/admin/health")) {
      return jsonResponse(HEALTH);
    }
    if (url.includes("/admin/audit-logs")) {
      return jsonResponse({ items: [logEntry("log-1")], pagination: { has_more: false, limit: 25, offset: 0 } });
    }
    return jsonResponse({});
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function ShownPath() {
  return <output data-testid="path">{useLocation().pathname}</output>;
}

function renderAt(path: string) {
  return render(
    <MemoryDataRouter initialEntries={[path]}>
      <AppRoutes />
      <ShownPath />
    </MemoryDataRouter>
  );
}

function rowOf(text: string): HTMLElement {
  const row = screen.getByText(text).closest("tr");
  if (!(row instanceof HTMLElement)) {
    throw new Error(`No row has ${text}.`);
  }
  return row;
}

// Every element the page adds that `matches`, even one a later render removes before anything could look at it.
// Call the returned function to stop and get what was added (the class names of the added nodes that held one).
function watchAdded(matches: (element: HTMLElement) => boolean): () => string[] {
  const found: string[] = [];
  const record = (records: MutationRecord[]) => {
    for (const node of records.flatMap((item) => Array.from(item.addedNodes))) {
      if (
        node instanceof HTMLElement &&
        [node, ...Array.from(node.querySelectorAll<HTMLElement>("*"))].some((element) => matches(element))
      ) {
        found.push(node.className);
      }
    }
  };
  const observer = new MutationObserver(record);
  observer.observe(document.body, { childList: true, subtree: true });
  return () => {
    record(observer.takeRecords());
    observer.disconnect();
    return found;
  };
}

function onPhone() {
  window.matchMedia = vi.fn((query: string) => ({
    addEventListener: () => undefined,
    matches: query === "(max-width: 768px)",
    media: query,
    removeEventListener: () => undefined
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.matchMedia = originalMatchMedia;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Admin portal redesign (#712)", () => {
  it("sends an unknown section to Members and fixes the URL, and keeps /admin/users on Members", async () => {
    serveAdmin();
    const { unmount } = renderAt("/admin/foo");

    expect(await screen.findByRole("heading", { name: "Members" })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/admin"));
    unmount();

    renderAt("/admin/users");
    expect(await screen.findByRole("heading", { name: "Members" })).toBeTruthy();
    expect(screen.getByTestId("path").textContent).toBe("/admin/users");
    const rail = screen.getByRole("navigation", { name: "Admin portal sections" });
    expect(within(rail).getByRole("link", { name: "Members" }).getAttribute("aria-current")).toBe("page");
  });

  it("gives the rail its hints and drops the Section card", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-28T19:00:00Z"));
    serveAdmin();
    renderAt("/admin");

    const rail = await screen.findByRole("navigation", { name: "Admin portal sections" });
    const hint = (name: string) =>
      within(rail).getByRole("link", { name }).querySelector("small")?.textContent ?? null;
    await waitFor(() => expect(hint("Members")).toBe("4"));
    await waitFor(() => expect(hint("Roles & Permissions")).toBe("4"));
    await waitFor(() => expect(hint("Scryfall sync")).toBe("Dec 2"));
    await waitFor(() =>
      expect(within(rail).getByRole("link", { name: "Database health" }).querySelector(".psl-admin-dot.is-ok")).toBeTruthy()
    );
    // The section's name is for screen readers; the rail shows it (#696).
    expect(screen.getByRole("heading", { name: "Members" }).className).toContain("is-sr-only");
    expect(screen.queryByText("Section")).toBeNull();
  });

  it("draws each member's picture as the shared PlayerPicture, hidden beside the name screen readers read (AID-898)", async () => {
    serveAdmin((url) =>
      url.includes("/admin/members")
        ? jsonResponse({
            items: [...MEMBERS, member("wesley", { display_name: "" })],
            pagination: { has_more: false, limit: 100, offset: 0 }
          })
        : undefined
    );
    renderAt("/admin");

    await screen.findByText("wesley");
    for (const name of ["picard", "wesley", "yar@example.com"]) {
      const row = rowOf(name);
      expect(row.querySelector(".psl-season-player-avatar")?.getAttribute("aria-hidden")).toBe("true");
      expect(within(row).queryByRole("img")).toBeNull();
    }
    expect(rowOf("yar@example.com").querySelector(".psl-season-player-avatar")?.textContent).toBe("?");
    // An empty display name gives the username's initials, as before.
    const initials = (name: string) =>
      decodeURIComponent(rowOf(name).querySelector(".psl-season-player-avatar img")?.getAttribute("src") ?? "");
    expect(initials("wesley")).toMatch(/>\s*WE\s*<\/text>/);
    expect(initials("picard")).toMatch(/>\s*JE\s*<\/text>/);
  });

  it("wraps a long role name inside its chip, which keeps its remove X (M3)", async () => {
    const long = "Regional championship scorekeepers and league operations assistants for the 2027 season";
    serveAdmin((url) =>
      url.endsWith("/admin/rbac/roles")
        ? jsonResponse({ roles: [...ROLES, role("regional", long)] })
        : url.includes("/admin/members")
          ? jsonResponse({
              items: [member("riker", { roles: ["regional", "member"] })],
              pagination: { has_more: false, limit: 100, offset: 0 }
            })
          : undefined
    );
    renderAt("/admin");

    const chip = await screen.findByRole("button", { name: `Remove ${long} from riker` });
    expect(cascadedValue(chip, "max-width")).toBe("12rem");
    const name = chip.querySelector(".psl-admin-chip-name") as HTMLElement;
    expect(name.textContent).toBe(long);
    expect(cascadedValue(name, "white-space")).toBe("normal");
    expect(cascadedValue(name, "overflow-wrap")).toBe("break-word");
    expect(cascadedValue(name, "min-width")).toBe("0");
    expect(cascadedValue(chip.querySelector("svg") as Element, "flex")).toBe("none");
  });

  it("lists members in fixed columns: names, status, role names, access and last sign-in", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-28T19:00:00Z"));
    serveAdmin();
    renderAt("/admin");

    expect(await screen.findByText("picard")).toBeTruthy();
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Member",
      "Status",
      "Roles",
      "Access",
      "Last sign-in",
      "Actions"
    ]);
    expect(screen.getByText("4 members · 1 pending invite")).toBeTruthy();
    expect(screen.queryByText("No display name")).toBeNull();

    const picard = rowOf("picard");
    expect(within(picard).getByText("Jean-Luc")).toBeTruthy();
    expect(within(picard).getByText("Active").className).toContain("is-done");
    // Roles show their names; Admin and Member can't be removed here.
    expect(within(picard).getAllByText("Admin")).toHaveLength(2);
    expect(within(picard).queryByRole("button", { name: /^Remove/ })).toBeNull();
    expect(
      Array.from(picard.querySelectorAll(".psl-admin-access-chips > *"), (chip) => chip.textContent)
    ).toEqual(["Admin", "Commissioner", "Player"]);
    expect(within(picard).getByText(/^Today, /)).toBeTruthy();

    const riker = rowOf("riker");
    expect(within(riker).getByRole("button", { name: "Remove Commissioner from riker" })).toBeTruthy();
    expect(within(riker).getByText("Dec 11")).toBeTruthy();
    expect(within(rowOf("data")).getByText("Never")).toBeTruthy();

    const invite = rowOf("yar@example.com");
    expect(within(invite).getByText("Invite sent Dec 9")).toBeTruthy();
    expect(within(invite).getByText("Invite pending").closest(".psl-season-status")?.className).toContain("is-wait");
    expect(within(invite).getByRole("button", { name: "Delete signup invite for yar@example.com" })).toBeTruthy();
    // An invite keeps today's role changes (#712's limits), named by its email.
    expect(within(invite).getByRole("button", { name: "Edit roles for yar@example.com" })).toBeTruthy();
    expect(within(invite).queryByText("invite_0123456789abcdef")).toBeNull();

    // Access opens the tree under the row: group, module and Read / Write.
    fireEvent.click(within(riker).getByRole("button", { name: "Show access for riker" }));
    const tree = riker.nextElementSibling;
    if (!(tree instanceof HTMLElement)) {
      throw new Error("The access tree did not open.");
    }
    expect(within(tree).getByText("Player · Season")).toBeTruthy();
    expect(within(tree).getByText(/Overview: Write · Standings: Read/)).toBeTruthy();
    expect(within(tree).getByText("Commissioner")).toBeTruthy();
    expect(within(tree).getByText(/Settings: Write/)).toBeTruthy();
    expect(within(tree).getByText("Admin")).toBeTruthy();
    expect(within(tree).getByText("None")).toBeTruthy();
    expect(within(riker).getByRole("button", { name: "Hide access for riker" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("edits a member's roles in one popover and confirms each change as Assign and Remove do", async () => {
    const writes: string[] = [];
    serveAdmin((url, init) => {
      if (init?.method === "POST" && url.endsWith("/admin/members/user-riker/roles")) {
        writes.push(`assign ${String(init.body)}`);
        return jsonResponse({ user_id: "user-riker", roles: ["commissioner", "member", "scorekeeper"] });
      }
      if (init?.method === "DELETE" && url.endsWith("/admin/members/user-riker/roles/commissioner")) {
        writes.push("remove commissioner");
        return jsonResponse({ user_id: "user-riker", roles: ["member", "scorekeeper"] });
      }
      return undefined;
    });
    renderAt("/admin");

    fireEvent.click(await within(await waitFor(() => rowOf("riker"))).findByRole("button", { name: "Edit roles for riker" }));
    const popover = screen.getByRole("dialog", { name: "Roles for riker" });
    expect(within(popover).getByText("Protected. Assigned outside this page.")).toBeTruthy();
    expect(within(popover).getByText("Default for every verified account. Can't be removed.")).toBeTruthy();
    expect(within(popover).getByText("Runs seasons: settings, schedule, results, playoffs")).toBeTruthy();
    expect(within(popover).getByText("Custom role")).toBeTruthy();
    // Admin and Member are locked; held roles are ticked.
    expect(within(popover).queryByRole("checkbox", { name: /Admin/ })).toBeNull();
    expect(within(popover).queryByRole("checkbox", { name: /Member/ })).toBeNull();
    const commissioner = within(popover).getByRole("checkbox", { name: /Commissioner/ }) as HTMLInputElement;
    const scorekeeper = within(popover).getByRole("checkbox", { name: /Scorekeeper/ }) as HTMLInputElement;
    expect(commissioner.checked).toBe(true);
    expect(scorekeeper.checked).toBe(false);

    fireEvent.click(scorekeeper);
    fireEvent.click(commissioner);
    fireEvent.click(within(popover).getByRole("button", { name: "Save" }));
    expect(screen.queryByRole("dialog", { name: "Roles for riker" })).toBeNull();

    const assign = await findStepDialog("Assign role");
    expect(within(assign).getByText(/^Assign Scorekeeper to riker\?/)).toBeTruthy();
    await fireConfirmStep("Assign role");
    expect(await screen.findByText("Role assigned to riker.")).toBeTruthy();
    const remove = await findStepDialog("Remove role");
    expect(within(remove).getByText("Remove commissioner from riker? Their access may change immediately.")).toBeTruthy();
    await fireConfirmStep("Remove role");
    expect(await screen.findByText("Role removed from riker.")).toBeTruthy();
    expect(writes).toEqual([`assign ${JSON.stringify({ role_slug: "scorekeeper" })}`, "remove commissioner"]);
  });

  it("names a pending invite by its email in the role confirms and toasts, and changes it by its ID (M1)", async () => {
    const writes: string[] = [];
    const invite = { ...MEMBERS[3], roles: ["commissioner", "member"] };
    serveAdmin((url, init) => {
      if (init?.method === "POST" && url.endsWith(`/admin/members/${invite.id}/roles`)) {
        writes.push(`assign ${String(init.body)}`);
        return jsonResponse({ user_id: invite.id, roles: ["commissioner", "member", "scorekeeper"] });
      }
      if (init?.method === "DELETE" && url.endsWith(`/admin/members/${invite.id}/roles/commissioner`)) {
        writes.push("remove commissioner");
        return jsonResponse({ user_id: invite.id, roles: ["member"] });
      }
      if (url.includes("/admin/members")) {
        return jsonResponse({ items: [...MEMBERS.slice(0, 3), invite], pagination: { has_more: false, limit: 100, offset: 0 } });
      }
      return undefined;
    });
    renderAt("/admin");

    fireEvent.click(
      await within(await waitFor(() => rowOf("yar@example.com"))).findByRole("button", {
        name: "Edit roles for yar@example.com"
      })
    );
    const popover = screen.getByRole("dialog", { name: "Roles for yar@example.com" });
    fireEvent.click(within(popover).getByRole("checkbox", { name: /Scorekeeper/ }));
    fireEvent.click(within(popover).getByRole("button", { name: "Save" }));
    expect(within(await findStepDialog("Assign role")).getByText(/^Assign Scorekeeper to yar@example\.com\?/)).toBeTruthy();
    await fireConfirmStep("Assign role");
    expect(await screen.findByText("Role assigned to yar@example.com.")).toBeTruthy();

    fireEvent.click(within(rowOf("yar@example.com")).getByRole("button", { name: "Remove Commissioner from yar@example.com" }));
    expect(
      within(await findStepDialog("Remove role")).getByText(
        "Remove commissioner from yar@example.com? Their access may change immediately."
      )
    ).toBeTruthy();
    await fireConfirmStep("Remove role");
    expect(await screen.findByText("Role removed from yar@example.com.")).toBeTruthy();
    expect(writes).toEqual([`assign ${JSON.stringify({ role_slug: "scorekeeper" })}`, "remove commissioner"]);
    expect(screen.queryByText(/invite_0123456789abcdef/)).toBeNull();
  });

  it("asks before leaving Members with a typed invite email", async () => {
    serveAdmin();
    renderAt("/admin");

    fireEvent.change(await screen.findByLabelText("Invite email"), { target: { value: "new@example.test" } });
    expect(screen.getByLabelText("Invite email").getAttribute("placeholder")).toBe("name@example.com");
    fireEvent.click(screen.getByRole("link", { name: "Website logs" }));

    const leave = await findLeaveDialog();
    fireEvent.click(within(leave).getByRole("button", { name: "Stay" }));
    expect(screen.getByTestId("path").textContent).toBe("/admin");
    expect((screen.getByLabelText("Invite email") as HTMLInputElement).value).toBe("new@example.test");
  });

  it("draws a role as a Read / Write / All grid and grants and removes from its boxes", async () => {
    const writes: string[] = [];
    serveAdmin((url, init) => {
      if (init?.method === "POST" && url.endsWith("/admin/rbac/roles/commissioner/permissions")) {
        writes.push(`grant ${String(init.body)}`);
        return jsonResponse({ role: { ...ROLES[1], permissions: [...ROLES[1].permissions, "standings.write"] } });
      }
      if (init?.method === "DELETE" && url.endsWith("/admin/rbac/roles/commissioner/permissions/season_overview.write")) {
        writes.push("remove season_overview.write");
        return jsonResponse({ role: ROLES[1] });
      }
      return undefined;
    });
    renderAt("/admin/roles-permissions");

    fireEvent.click(await screen.findByRole("button", { name: /^Commissioner/ }));
    const grid = await screen.findByRole("table");
    expect(within(grid).getAllByRole("columnheader").map((header) => shownText(header, DESKTOP_VIEWPORT))).toEqual([
      "Module",
      "Read",
      "Write",
      "All"
    ]);
    // Write includes Read; a box nothing can grant is drawn, but not as a button.
    expect(within(grid).getByRole("img", { name: "Season Overview Read: included by Write" })).toBeTruthy();
    expect(within(grid).getByRole("img", { name: "Season Overview All: can't be granted" })).toBeTruthy();
    expect(within(grid).getByRole("button", { name: "Season Overview Write" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(grid).getByRole("button", { name: "Standings Write" }).getAttribute("aria-pressed")).toBe("false");
    // Admin-only modules share one line, and nothing there can be granted.
    expect(screen.getByText(/Website logs, Role Management\. Only the Admin role holds these; they can't be granted\./)).toBeTruthy();
    expect(within(grid).queryByRole("button", { name: /Role Management/ })).toBeNull();

    fireEvent.click(within(grid).getByRole("button", { name: "Standings Write" }));
    const grant = await findStepDialog("Grant permission");
    expect(within(grant).getByText(/^Grant standings\.write to Commissioner\?/)).toBeTruthy();
    await fireConfirmStep("Grant permission");
    expect(await screen.findByText("standings.write granted to Commissioner.")).toBeTruthy();
    expect(within(grid).getByRole("button", { name: "Standings Write" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(grid).getByRole("button", { name: "Season Overview Write" }));
    await fireConfirmStep("Remove permission");
    expect(await screen.findByText("season_overview.write removed from Commissioner.")).toBeTruthy();
    expect(writes).toEqual([`grant ${JSON.stringify({ permission_key: "standings.write" })}`, "remove season_overview.write"]);

    // The Granted toggle keeps the rows the role holds something in.
    fireEvent.click(screen.getByRole("button", { name: "Granted" }));
    expect(within(grid).queryByText("Season Overview")).toBeNull();
    expect(within(grid).getByText("Standings")).toBeTruthy();
  });

  it("finds an admin-only module from the Module filter and the search, and says it can't be granted (L1)", async () => {
    serveAdmin();
    renderAt("/admin/roles-permissions");
    fireEvent.click(await screen.findByRole("button", { name: /^Commissioner/ }));
    await screen.findByRole("table");
    const note = () => screen.queryByText(/Only the Admin role holds these; they can't be granted\./)?.textContent ?? null;
    const noMatch = () => screen.queryByText("No permissions match the current filters.");
    const granted = (isOn: boolean) => fireEvent.click(screen.getByRole("button", { name: isOn ? "Granted" : "All" }));

    fireEvent.change(screen.getByLabelText("Module"), { target: { value: "audit" } });
    expect(note()).toBe("Admin only: Website logs. Only the Admin role holds these; they can't be granted.");
    expect(noMatch()).toBeNull();
    granted(true);
    expect(note()).toBeNull();
    expect(noMatch()).toBeTruthy();
    granted(false);
    fireEvent.change(screen.getByLabelText("Module"), { target: { value: "" } });

    fireEvent.change(screen.getByLabelText("Search permissions"), { target: { value: "role_management" } });
    expect(note()).toBe("Admin only: Role Management. Only the Admin role holds these; they can't be granted.");
    expect(within(screen.getByRole("table")).queryByText("Season Overview")).toBeNull();
    expect(noMatch()).toBeNull();
    granted(true);
    expect(note()).toBeNull();
    expect(noMatch()).toBeTruthy();

    granted(false);
    fireEvent.change(screen.getByLabelText("Search permissions"), { target: { value: "" } });
    expect(note()).toBe("Admin only: Website logs, Role Management. Only the Admin role holds these; they can't be granted.");
    expect(within(screen.getByRole("table")).getByText("Season Overview")).toBeTruthy();
    expect(noMatch()).toBeNull();
  });

  it("finds a module by the name the grid shows as well as by its key (AID-904)", async () => {
    serveAdmin();
    renderAt("/admin/roles-permissions");
    fireEvent.click(await screen.findByRole("button", { name: /^Commissioner/ }));
    await screen.findByRole("table");
    const note = () => screen.queryByText(/Only the Admin role holds these; they can't be granted\./)?.textContent ?? null;
    const noMatch = () => screen.queryByText("No permissions match the current filters.");
    const search = (text: string) => fireEvent.change(screen.getByLabelText("Search permissions"), { target: { value: text } });
    const websiteLogs = "Admin only: Website logs. Only the Admin role holds these; they can't be granted.";

    search("Website LOGS");
    expect(note()).toBe(websiteLogs);
    expect(noMatch()).toBeNull();
    search("audit");
    expect(note()).toBe(websiteLogs);
    search("Season overview");
    const grid = screen.getByRole("table");
    expect(within(grid).getByText("Season Overview")).toBeTruthy();
    expect(within(grid).queryByText("Standings")).toBeNull();
    expect(note()).toBeNull();

    search("Website logz");
    expect(noMatch()).toBeTruthy();
    expect(note()).toBeNull();
  });

  it("names what includes a box: All for a module's wildcard, Write for Read (L2)", async () => {
    serveAdmin((url) =>
      url.endsWith("/admin/rbac/roles")
        ? jsonResponse({
            roles: [...ROLES, role("wildcard", "Wildcard", { permissions: ["season_overview.*", "standings.write"] })]
          })
        : undefined
    );
    renderAt("/admin/roles-permissions");
    fireEvent.click(await screen.findByRole("button", { name: /^Wildcard/ }));
    const grid = await screen.findByRole("table");

    expect(within(grid).getByRole("img", { name: "Season Overview Read: included by All" })).toBeTruthy();
    expect(within(grid).getByRole("img", { name: "Season Overview Write: included by All" })).toBeTruthy();
    expect(within(grid).getByRole("img", { name: "Standings Read: included by Write" })).toBeTruthy();
    expect(within(grid).getByRole("button", { name: "Standings Write" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("included by Write or All")).toBeTruthy();
  });

  it("shows a protected role's grid read-only under one note", async () => {
    serveAdmin();
    renderAt("/admin/roles-permissions");

    fireEvent.click(await screen.findByRole("button", { name: /^Member/ }));
    expect(await screen.findByText("This role is protected and can't be changed.")).toBeTruthy();
    expect(screen.getByText("System · Protected")).toBeTruthy();
    const grid = screen.getByRole("table");
    for (const box of within(grid).getAllByRole("button")) {
      expect((box as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("opens New role from its button, with e.g. placeholders, and asks before a typed form is lost", async () => {
    serveAdmin();
    renderAt("/admin/roles-permissions");

    expect(screen.queryByLabelText("Role slug")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "+ New role" }));
    expect(screen.getByLabelText("Role slug").getAttribute("placeholder")).toBe("e.g. scorekeeper");
    expect(screen.getByLabelText("Display name").getAttribute("placeholder")).toBe("e.g. Scorekeeper");
    expect(screen.getByLabelText("Description").getAttribute("placeholder")).toBe(
      "e.g. Can help record league operations"
    );
    fireEvent.change(screen.getByLabelText("Role slug"), { target: { value: "scorekeeper" } });
    fireEvent.click(screen.getByRole("link", { name: "Members" }));
    fireEvent.click(within(await findLeaveDialog()).getByRole("button", { name: "Stay" }));

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Role slug")).toBeNull();
  });

  it.each([
    ["manual", "Manual", "runs only from this button"],
    ["worker", "Automatic", "at startup and every 6 hours"],
    ["nightly_batch", "Nightly Batch", null]
  ])("says the sync's state once and its %s mode in its own label", async (mode, label, detail) => {
    serveAdmin(undefined, { sync_mode: mode });
    renderAt("/admin/scryfall-sync");

    const status = await screen.findByRole("heading", { name: "Ready" });
    const head = status.closest(".psl-season-panel-head");
    if (!(head instanceof HTMLElement)) {
      throw new Error("The sync head was not drawn.");
    }
    expect(head.querySelector(".psl-admin-dot.is-ok")).toBeTruthy();
    const modeLine = head.querySelector(".psl-admin-sync-mode");
    expect(modeLine?.querySelector("strong")?.textContent).toBe(label);
    expect(modeLine?.textContent).toContain(detail ?? label);
    expect(screen.queryByText(/Worker/)).toBeNull();
    expect(screen.getAllByText("Succeeded")).toHaveLength(1);
    expect(screen.getByText("1,070 · 304 · 0")).toBeTruthy();
    expect(screen.getByText("120,278 · 80,781 · 0")).toBeTruthy();
    expect(screen.getByText("Under 1 minute")).toBeTruthy();
    expect(screen.queryByText(/disabled while a sync/)).toBeNull();
  });

  it("shows when database health was checked, refreshes it, and links the latest sync", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-28T19:00:00Z"));
    const fetchMock = serveAdmin();
    renderAt("/admin/health");

    expect(await screen.findByText(/^Checked /)).toBeTruthy();
    expect(screen.getByText("Succeeded · Dec 2")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Scryfall sync ›" }).getAttribute("href")).toBe("/admin/scryfall-sync");
    const healthLoads = () => fetchMock.mock.calls.filter(([url]) => url.includes("/admin/health")).length;
    const before = healthLoads();
    fireEvent.click(screen.getByRole("button", { name: "Refresh database health" }));
    await waitFor(() => expect(healthLoads()).toBe(before + 1));
  });

  it("gives the latest sync's day its year when it isn't this year's (#985)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-05T19:00:00Z"));
    serveAdmin();
    renderAt("/admin/health");

    expect(await screen.findByText("Succeeded · Dec 2, 2026")).toBeTruthy();
  });

  it("puts an unhealthy tile first, with its dot", async () => {
    serveAdmin((url) =>
      url.includes("/admin/health") ? jsonResponse({ ...HEALTH, connection_status: "disconnected" }) : undefined
    );
    renderAt("/admin/health");

    await screen.findByText("Disconnected");
    const tiles = Array.from(document.querySelectorAll(".psl-admin-tile"));
    expect(tiles[0].textContent).toContain("Connection");
    expect(tiles[0].querySelector(".psl-admin-dot.is-bad")).toBeTruthy();
  });

  it("keeps Health's own report on the rail when the older background check answers after it (L3)", async () => {
    let answerBackground: (response: Response) => void = () => undefined;
    let healthCalls = 0;
    serveAdmin((url) => {
      if (!url.includes("/admin/health")) {
        return undefined;
      }
      healthCalls += 1;
      return healthCalls === 1
        ? new Promise<Response>((resolve) => {
            answerBackground = resolve;
          })
        : jsonResponse({ ...HEALTH, overall_status: "degraded" });
    });
    renderAt("/admin");

    const rail = await screen.findByRole("navigation", { name: "Admin portal sections" });
    await waitFor(() => expect(healthCalls).toBe(1));
    fireEvent.click(within(rail).getByRole("link", { name: /Database health/ }));
    const dot = () => within(rail).getByRole("link", { name: /Database health/ }).querySelector(".psl-admin-dot");
    await waitFor(() => expect(dot()?.className).toBe("psl-admin-dot is-warn"));
    expect(healthCalls).toBe(2);

    await act(async () => {
      answerBackground(jsonResponse(HEALTH));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(dot()?.className).toBe("psl-admin-dot is-warn");
  });

  it("shows each log entry's plain action and code, who did it, and its details inline or on demand", async () => {
    serveAdmin((url) =>
      url.includes("/admin/audit-logs")
        ? jsonResponse({
            items: [
              logEntry("log-1", { action: "auth.sandbox_switch_user" }),
              logEntry("log-2", {
                actor_user_id: null,
                actor_username: null,
                metadata: { reason: "invalid_credentials" },
                outcome: "failed"
              }),
              logEntry("log-3", {
                action: "card_pool.weekly_intake",
                actor_username: "data",
                metadata: { entry_type: "player_add", finish: "foil", week: 3 },
                request_id: "7f3c9a00-0000-0000-0000-000000000000",
                resource_id: "c41d7e88-0000-0000-0000-000000000000",
                resource_type: "card_pool_entry"
              }),
              logEntry("log-4", { action: "auth.register", actor_user_id: null, actor_username: null, outcome: "denied" }),
              logEntry("log-5", { action: "made.up_action" })
            ],
            pagination: { has_more: false, limit: 25, offset: 0 }
          })
        : undefined
    );
    renderAt("/admin/audit");

    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Time",
      "Action",
      "Who",
      "Outcome",
      "Details"
    ]);
    const switchRow = rowOf("Sandbox: switch user");
    expect(within(switchRow).getByText("auth.sandbox_switch_user")).toBeTruthy();
    expect(within(switchRow).getByText("picard")).toBeTruthy();
    expect(within(switchRow).getByText("Dec 12, 6:28 PM")).toBeTruthy();
    expect(within(switchRow).getByText("—")).toBeTruthy();

    const failed = rowOf("invalid_credentials");
    expect(within(failed).getByText("Unknown account")).toBeTruthy();
    expect(within(failed).getByText("Failed").className).toContain("is-bad");
    expect(failed.querySelector(".psl-admin-kvline")?.textContent).toBe("reason invalid_credentials");
    expect(within(rowOf("Sign up")).getByText("Denied").className).toContain("is-wait");
    expect(within(rowOf("made.up_action")).queryByText(/Made/)).toBeNull();

    const intake = rowOf("Weekly Add pick");
    fireEvent.click(within(intake).getByRole("button", { name: "Show details" }));
    const details = intake.nextElementSibling;
    if (!(details instanceof HTMLElement)) {
      throw new Error("The details did not open.");
    }
    expect(within(details).getByText(/entry type player_add/)).toBeTruthy();
    // The opened IDs are monospace too, as the mockup draws them.
    const ids = within(details).getByText(/card_pool_entry c41d7e88…/);
    expect(ids.tagName).toBe("CODE");
    expect(cascadedValue(ids, "font-family")).toBe("var(--psl-font-mono)");
    expect(within(details).getByText(/request 7f3c9a00…/)).toBeTruthy();
    expect(within(intake).getByRole("button", { name: "Hide details" })).toBeTruthy();
    expect(screen.getByText("Showing 5 entries, newest first")).toBeTruthy();
  });

  it.each([
    ["a phone", true],
    ["a desktop", false]
  ])("never offers New role on %s while the roles and permissions are still loading", async (_name, isPhone) => {
    if (isPhone) {
      onPhone();
    }
    const stopWatching = watchAdded(
      (element) =>
        element.tagName === "BUTTON" &&
        (element.getAttribute("aria-label") === "New role" || element.textContent === "+ New role")
    );
    serveAdmin((url) => (url.includes("/admin/rbac/") ? new Promise<Response>(() => undefined) : undefined));
    renderAt("/admin/roles-permissions");

    await screen.findByText("Loading roles and permissions…");
    // A click there would open the form under the loading text, and it would pop open once the load ends.
    expect(stopWatching()).toEqual([]);
  });

  it("never says there are no log entries while the first load is still running", async () => {
    const stopWatching = watchAdded((element) => element.tagName === "P" && element.textContent === "No log entries yet.");
    serveAdmin((url) => (url.includes("/admin/audit-logs") ? new Promise<Response>(() => undefined) : undefined));
    renderAt("/admin/audit");

    await screen.findByText("Loading website logs…");
    expect(stopWatching()).toEqual([]);
  });

  describe("on a phone (#713)", () => {
    it("lays members out as cards with Access and Edit roles", async () => {
      onPhone();
      serveAdmin();
      renderAt("/admin");

      const card = (await screen.findByText("riker")).closest(".psl-admin-member-card");
      if (!(card instanceof HTMLElement)) {
        throw new Error("Members are not cards on a phone.");
      }
      expect(screen.queryByRole("table")).toBeNull();
      expect(within(card).getByText("Active")).toBeTruthy();
      expect(within(card).getByRole("button", { name: "Show access for riker" })).toBeTruthy();
      expect(within(card).getByRole("button", { name: "Edit roles for riker" })).toBeTruthy();
      const invite = screen.getByText("yar@example.com").closest(".psl-admin-member-card");
      expect(invite?.textContent).toContain("Pending");
      expect(within(invite as HTMLElement).getByRole("button", { name: "Delete signup invite for yar@example.com" })).toBeTruthy();
    });

    it("picks a role from a select and keeps the grid", async () => {
      onPhone();
      serveAdmin();
      renderAt("/admin/roles-permissions");

      const picker = await screen.findByLabelText("Role");
      expect(within(picker).getByRole("option", { name: "Commissioner · 2" })).toBeTruthy();
      fireEvent.change(picker, { target: { value: "commissioner" } });
      expect(shownText(screen.getByRole("columnheader", { name: "Read" }), PHONE_VIEWPORT)).toBe("R");
      expect(screen.getByRole("button", { name: "New role" })).toBeTruthy();
    });

    const noRoleShown = [
      [
        "the permissions fail to load",
        (url: string) =>
          url.includes("/admin/rbac/permissions")
            ? jsonResponse({ error: { code: "internal_error", message: "Internal error." } }, { status: 500 })
            : undefined
      ],
      ["no role exists", (url: string) => (url.endsWith("/admin/rbac/roles") ? jsonResponse({ roles: [] }) : undefined)]
    ] as const;

    it.each(noRoleShown)("still creates a role when %s (M2)", async (_name, route) => {
      onPhone();
      serveAdmin((url, init) =>
        init?.method === "POST" && url.endsWith("/admin/rbac/roles")
          ? jsonResponse({ role: role("umpire", "Umpire") })
          : route(url)
      );
      renderAt("/admin/roles-permissions");

      fireEvent.click(await screen.findByRole("button", { name: "New role" }));
      fireEvent.change(screen.getByLabelText("Role slug"), { target: { value: "umpire" } });
      fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Umpire" } });
      fireEvent.click(screen.getByRole("button", { name: "Create role" }));
      await fireConfirmStep(/^Create role$/);
      expect(await screen.findByText("Role Umpire created.")).toBeTruthy();
      expect(screen.getByLabelText<HTMLSelectElement>("Role").value).toBe("umpire");
    });

    it.each(noRoleShown)("shows a reader New role, off with its reason, when %s (M2)", async (_name, route) => {
      onPhone();
      serveAdmin((url) =>
        url.includes("/auth/me")
          ? jsonResponse({ user: { ...ADMIN_USER.user, roles: ["member"], permissions: ["role_management.read"] } })
          : route(url)
      );
      renderAt("/admin/roles-permissions");

      const button = await screen.findByRole<HTMLButtonElement>("button", { name: "New role" });
      expect(button.disabled).toBe(true);
      expect(document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent).toContain(
        "You can view roles but not change them."
      );
    });

    it("turns the rail into a row of short chips that never pushes the page sideways", async () => {
      serveAdmin();
      renderAt("/admin");

      const rail = await screen.findByRole("navigation", { name: "Admin portal sections" });
      expect(cascadedValue(rail, "display", [], PHONE_VIEWPORT)).toBe("flex");
      expect(cascadedValue(rail, "overflow-x", [], PHONE_VIEWPORT)).toBe("auto");
      const roles = within(rail).getByRole("link", { name: "Roles & Permissions" });
      expect(shownText(roles, PHONE_VIEWPORT)).toBe("Roles");
      const workspace = rail.parentElement as HTMLElement;
      expect(cascadedValue(workspace, "grid-template-columns", [], PHONE_VIEWPORT)).toBe("minmax(0, 1fr)");
    });

    // The phone rail's hidden long names are absolutely placed: the rail holds them, so they scroll with it, and a
    // locked section's long name no longer pushes the page 807px wide (the mockup check, round 1).
    it("draws the rail as a full-width strip under the header that holds its hidden long names", async () => {
      serveAdmin();
      renderAt("/admin");

      const rail = await screen.findByRole("navigation", { name: "Admin portal sections" });
      expect(cascadedValue(rail, "position", [], PHONE_VIEWPORT)).toBe("relative");
      // Not the desktop sticky rail's 1rem, which a relative rail would move down by.
      expect(cascadedValue(rail, "top", [], PHONE_VIEWPORT)).toBe("auto");
      expect(cascadedValue(rail, "padding", [], PHONE_VIEWPORT)).toBe("0.5rem 0.625rem");
      // Out over the phone page's 12px sides and top (.psl-main and .psl-page-section), as the mockup's .railphone, and
      // without Bulma's .box:not(:last-child) 24px under it: the section follows 12px below, as the phone .page does.
      expect(browserCascadedValue(rail, ["margin", "margin-bottom"], [], PHONE_VIEWPORT)).toBe("-0.75rem -0.75rem 0");
    });

    it("searches members from a square icon button, under the phone's shorter placeholder, with names at 16px bold", async () => {
      onPhone();
      serveAdmin();
      renderAt("/admin");

      const name = await screen.findByText("riker");
      const search = screen.getByRole("button", { name: "Search members" });
      expect(search.className).toContain("psl-button-icon");
      expect(screen.getByRole("searchbox", { name: "Search members" }).getAttribute("placeholder")).toBe("Search members");
      expect(cascadedValue(name, "font-size", [], PHONE_VIEWPORT)).toBe("1rem");
      expect(cascadedValue(name, "font-weight", [], PHONE_VIEWPORT)).toBe("700");
    });
  });

  // The mockup check before the PR (round 1): what the frozen build drew differently from the mockup.
  describe("as the mockup draws it", () => {
    it("marks the row being edited, mutes the sign-in column and draws the search field and the popover", async () => {
      serveAdmin();
      renderAt("/admin");

      await screen.findByText("riker");
      // .psl-admin-muted beats the shared .table td text color.
      expect(cascadedValue(within(rowOf("data")).getByText("Never"), "color")).toBe("var(--psl-text-muted)");
      const search = screen.getByRole("searchbox", { name: "Search members" });
      expect(search.getAttribute("placeholder")).toBe("Search members by name or email");
      // The mockup's .field: a 16px icon in the text color 10px in, and the text 8px after it.
      const icon = document.querySelector(".psl-admin-members .icon.is-left") as HTMLElement;
      expect(browserCascadedValue(icon, "color")).toBe("var(--psl-text)");
      expect(browserCascadedValue(icon, "width")).toBe("2.375rem");
      expect(browserCascadedValue(icon, "height")).toBe("var(--control-size)");
      expect(icon.querySelector("svg")?.getAttribute("width")).toBe("16");
      expect(browserCascadedValue(search, "padding-left")).toBe("2.125rem");
      expect(screen.getByRole("button", { name: "Search members" }).className).toBe("button");

      fireEvent.click(screen.getByRole("button", { name: "Edit roles for riker" }));
      const row = rowOf("riker");
      expect(row.className).toBe("is-viewer");
      expect(rowOf("data").className).toBe("");
      const firstCell = row.querySelector("td") as HTMLElement;
      expect(cascadedValue(firstCell, ["background", "background-color"])).toBe("var(--psl-row-own-bg)");
      expect(cascadedValue(firstCell, "box-shadow")).toContain("inset 3px 0 0");
      const popover = screen.getByRole("dialog", { name: "Roles for riker" });
      expect(cascadedValue(popover, ["background", "background-color"])).toBe("var(--psl-popover-bg)");
      expect(cascadedValue(within(popover).getByRole("heading"), "font-weight")).toBe("700");
    });

    it("centers the grid's columns, keeps its boxes square and spaces its legend", async () => {
      serveAdmin();
      renderAt("/admin/roles-permissions");

      fireEvent.click(await screen.findByRole("button", { name: /^Commissioner/ }));
      // Bulma's table th:not([align]) and td:not([align]) left the columns, and so the boxes, at the start.
      const read = screen.getByRole("columnheader", { name: "Read" });
      expect(browserCascadedValue(read, "text-align")).toBe("center");
      const granted = screen.getByRole("button", { name: "Standings Read" });
      expect(browserCascadedValue(granted.closest("td") as HTMLElement, "text-align")).toBe("center");
      // A box is drawn 22px square inside its button, a 24px target (WCAG 2.2 AA) instead of the 36px control minimum.
      for (const button of [granted, screen.getByRole("button", { name: "Standings Write" })]) {
        expect(browserCascadedValue(button, "min-block-size")).toBe("1.5rem");
        expect(browserCascadedValue(button, "min-inline-size")).toBe("1.5rem");
        // It lays out as the 22px box, so the columns keep the drawn widths.
        expect(browserCascadedValue(button, "margin")).toBe("-1px");
        const box = button.querySelector(".psl-admin-grid-box") as HTMLElement;
        expect(browserCascadedValue(box, "width")).toBe("22px");
        expect(browserCascadedValue(box, "height")).toBe("22px");
        expect(browserCascadedValue(box, "min-block-size")).toBeUndefined();
      }
      // The tick's ink is the mockup's #1a120b on the gold, in the grid and its legend.
      expect(cascadedValue(granted.querySelector(".psl-admin-grid-box") as HTMLElement, "color")).toBe(
        "var(--psl-on-gold-text)"
      );
      const legend = document.querySelector(".psl-admin-grid-legend") as HTMLElement;
      expect(cascadedValue(legend.querySelector(".is-on") as HTMLElement, "color")).toBe("var(--psl-on-gold-text)");
      expect(cascadedValue(legend, "gap")).toBe("14px");
    });

    it("mutes the sync mode line and draws a warning dot from the theme", async () => {
      serveAdmin((url) =>
        url.includes("/admin/health") ? jsonResponse({ ...HEALTH, overall_status: "degraded" }) : undefined
      );
      renderAt("/admin/scryfall-sync");

      // The line is the mockup's muted .phead small; its mode keeps its own label in the text color (owner, #712).
      const mode = await screen.findByText(/runs only from this button/);
      expect(cascadedValue(mode, "color")).toBe("var(--psl-text-muted)");
      expect(cascadedValue(within(mode).getByText("Manual"), "color")).toBe("var(--psl-text)");
      const dot = await waitFor(() => {
        const found = document.querySelector(".psl-admin-dot.is-warn");
        if (!(found instanceof HTMLElement)) {
          throw new Error("No warning dot yet.");
        }
        return found;
      });
      expect(cascadedValue(dot, ["background", "background-color"])).toBe("var(--psl-dot-warn)");
    });

    it("draws the page, its workspace, rail items and role figures from the portals' shared pieces (AID-899)", async () => {
      serveAdmin();
      renderAt("/admin/roles-permissions");

      const strip = (await screen.findByText("Slug")).closest("dl") as HTMLElement;
      expect(strip.className).toBe("psl-stat-strip");
      expect(cascadedValue(strip, "grid-template-columns")).toBe("repeat(3, minmax(0, 1fr))");
      // A long slug wraps inside its cell, as the strip's other values do (M3).
      const slug = strip.querySelector("dd") as HTMLElement;
      expect(cascadedValue(slug, "white-space")).toBeUndefined();
      expect(cascadedValue(slug, "overflow-wrap")).toBe("anywhere");
      // On phones the cells give up half their right padding, so "commissioner" still fits on one line at 390px.
      const cell = slug.parentElement as HTMLElement;
      expect(cascadedValue(cell, ["padding", "padding-right"])).toBe("0.75rem 1rem");
      expect(cascadedValue(cell, ["padding", "padding-right"], [], PHONE_VIEWPORT)).toBe("0.5rem");
      const page = strip.closest(".psl-admin-page") as HTMLElement;
      expect(page.classList.contains("psl-portal-page")).toBe(true);
      expect(cascadedValue(page, "line-height")).toBe("normal");
      const workspace = page.querySelector(".psl-admin-workspace") as HTMLElement;
      expect(workspace.classList.contains("psl-portal-workspace")).toBe(true);
      expect(cascadedValue(workspace, "grid-template-columns")).toBe("220px minmax(0, 1fr)");
      expect(cascadedValue(workspace, "grid-template-columns", [], PHONE_VIEWPORT)).toBe("minmax(0, 1fr)");
      const rail = screen.getByRole("navigation", { name: "Admin portal sections" });
      const item = within(rail).getByRole("link", { name: "Members" });
      expect(item.classList.contains("psl-rail-item")).toBe(true);
      expect(cascadedValue(item, "padding")).toBe("0.5625rem 0.625rem");
      expect(cascadedValue(item, "padding", [], PHONE_VIEWPORT)).toBe("0.375rem 0.625rem");
      const hint = await waitFor(() => {
        const small = item.querySelector("small");
        if (!small) {
          throw new Error("The Members hint has not loaded.");
        }
        return small;
      });
      expect(cascadedValue(hint, "font-size")).toBe("0.71875rem");
      expect(cascadedValue(hint, "display", [], PHONE_VIEWPORT)).toBe("none");
    });

    it("mutes the log times and unknown accounts, and draws names bold and inline IDs on one line", async () => {
      serveAdmin((url) =>
        url.includes("/admin/audit-logs")
          ? jsonResponse({
              items: [
                logEntry("log-1", {
                  actor_user_id: null,
                  actor_username: null,
                  request_id: "7f3c9a00-0000-0000-0000-000000000000"
                })
              ],
              pagination: { has_more: false, limit: 25, offset: 0 }
            })
          : undefined
      );
      renderAt("/admin/audit");

      const unknown = await screen.findByText("Unknown account");
      const row = rowOf("Unknown account");
      expect(cascadedValue(unknown, "color")).toBe("var(--psl-text-muted)");
      expect(cascadedValue(within(row).getByText("Dec 12, 6:28 PM"), "color")).toBe("var(--psl-text-muted)");
      expect(cascadedValue(within(row).getByText("Sign in"), "font-weight")).toBe("700");
      const line = row.querySelector(".psl-admin-kvline") as HTMLElement;
      expect(cascadedValue(line, "white-space")).toBe("nowrap");
      expect(cascadedValue(line.querySelector("code") as HTMLElement, "font-weight")).toBe("500");
      // The mockup's .mono: the action's code and the inline IDs in #722's monospace stack.
      expect(cascadedValue(within(row).getByText("auth.login"), "font-family")).toBe("var(--psl-font-mono)");
      expect(cascadedValue(line.querySelector("code") as HTMLElement, "font-family")).toBe("var(--psl-font-mono)");
      const icon = document.querySelector(".psl-admin-logs .icon.is-left") as HTMLElement;
      expect(browserCascadedValue(icon, "color")).toBe("var(--psl-text)");
      expect(browserCascadedValue(icon, "height")).toBe("var(--control-size)");
      expect(icon.querySelector("svg")?.getAttribute("width")).toBe("16");
    });
  });
});
