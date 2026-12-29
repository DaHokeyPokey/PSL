import { describe, expect, it } from "vitest";

import {
  buildMemberPermissionTree,
  formatStatusLabel
} from "../../../src/features/admin/AdminMembersSection";

// MEMBER_BASELINE_PERMISSIONS and COMMISSIONER_BASELINE_PERMISSIONS in backend/app/modules/auth/rbac.py.
const DEFAULT_MEMBER_PERMISSIONS = [
  "matches.read",
  "playoffs.read",
  "profile_decks.read",
  "profile_decks.write",
  "profile_vault.read",
  "profile_vault.write",
  "results.read",
  "results.write",
  "schedule.read",
  "season_decks.read",
  "season_decks.write",
  "season_invites.read",
  "season_overview.read",
  "season_vault.read",
  "season_vault.write",
  "standings.read",
  "user_dashboard.read"
];
const COMMISSIONER_PERMISSIONS = [
  "matches.write",
  "playoffs.write",
  "results.write",
  "schedule.write",
  "season_decks.read",
  "season_invites.write",
  "season_lifecycle.write",
  "season_overview.write",
  "season_settings.write",
  "season_vault.read",
  "season_vault.write",
  "standings.read"
];

function groupNodes(effectivePermissions: string[], groupLabel: string) {
  return buildMemberPermissionTree({ effectivePermissions }).find((group) => group.label === groupLabel)
    ?.nodes;
}

describe("Admin member section helpers", () => {
  it("groups member permissions by displayed domain and action", () => {
    const groups = buildMemberPermissionTree({
      effectivePermissions: ["profile_decks.read", "season_overview.*"]
    });
    const profile = groups.find((group) => group.label === "Profile");
    const season = groups.find((group) => group.label === "Season");

    expect(profile?.nodes).toEqual([
      { actions: { read: "profile_decks.read" }, label: "Profile Decks" }
    ]);
    expect(season?.nodes).toEqual([
      {
        actions: { read: "season_overview.*", write: "season_overview.*" },
        label: "Overview"
      }
    ]);
  });

  it("puts no member with only the default member permissions in the Commissioner group", () => {
    expect(groupNodes(DEFAULT_MEMBER_PERMISSIONS, "Commissioner")).toEqual([]);
    expect(groupNodes(DEFAULT_MEMBER_PERMISSIONS, "Season")).toContainEqual({
      actions: { read: "season_invites.read" },
      label: "Invites",
      onlyAction: "read"
    });
  });

  it("keeps a commissioner in the Commissioner group with invite write there", () => {
    const commissioner = groupNodes([...DEFAULT_MEMBER_PERMISSIONS, ...COMMISSIONER_PERMISSIONS], "Commissioner");

    expect(commissioner).toContainEqual({
      actions: { write: "season_invites.write" },
      label: "Invites",
      onlyAction: "write"
    });
    expect(commissioner?.map((node) => node.label)).toEqual(["Invites", "Lifecycle", "Settings"]);
    expect(groupNodes(["season_invites.write"], "Commissioner")).toEqual([
      { actions: { write: "season_invites.write" }, label: "Invites", onlyAction: "write" }
    ]);
  });

  it("splits season invites by action: read under Season, write under Commissioner", () => {
    expect(groupNodes(["season_invites.*"], "Season")).toEqual([
      { actions: { read: "season_invites.*" }, label: "Invites", onlyAction: "read" }
    ]);
    expect(groupNodes(["season_invites.*"], "Commissioner")).toEqual([
      { actions: { write: "season_invites.*" }, label: "Invites", onlyAction: "write" }
    ]);
  });

  it("formats backend status values for accessible labels", () => {
    expect(formatStatusLabel("pending_review")).toBe("Pending Review");
  });
});
