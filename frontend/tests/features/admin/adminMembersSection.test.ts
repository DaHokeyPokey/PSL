import { describe, expect, it } from "vitest";

import {
  buildMemberPermissionTree,
  formatStatusLabel
} from "../../../src/features/admin/AdminMembersSection";

describe("Admin member section helpers", () => {
  it("groups member permissions by displayed domain and action", () => {
    const groups = buildMemberPermissionTree({
      effectivePermissions: ["profile_decks.read", "season_overview.*"]
    });
    const profile = groups.find((group) => group.label === "Profile");
    const season = groups.find((group) => group.label === "Season");

    expect(profile?.nodes).toEqual([
      { actions: { read: "profile_decks.read" }, label: "Decks" }
    ]);
    expect(season?.nodes).toEqual([
      {
        actions: { read: "season_overview.*", write: "season_overview.*" },
        label: "Overview"
      }
    ]);
  });

  it("formats backend status values for accessible labels", () => {
    expect(formatStatusLabel("pending_review")).toBe("Pending Review");
  });
});
