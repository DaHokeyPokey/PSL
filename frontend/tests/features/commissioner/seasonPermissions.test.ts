import { describe, expect, it } from "vitest";

import type { SeasonDetail, SeasonRole } from "../../../src/api/seasons";
import { canManageSeason, canWriteSeasonSchedule } from "../../../src/features/commissioner/seasonPermissions";
import type { AuthSessionState } from "../../../src/types/auth";

function season(currentUserRole: SeasonRole | null): SeasonDetail {
  return { currentUserRole } as SeasonDetail;
}

function signedIn(roles: string[], permissions: string[]): AuthSessionState {
  return {
    status: "authenticated",
    user: {
      disabled: false,
      displayName: "Commissioner",
      email: "commissioner@example.test",
      emailVerified: true,
      id: "user-1",
      permissions,
      roles,
      timezone: null,
      titles: [],
      username: "commish"
    }
  };
}

describe("the commissioner portal's season checks (#728)", () => {
  it("lets that season's commissioners and admins manage it", () => {
    expect(canManageSeason(season("commissioner"), false)).toBe(true);
    expect(canManageSeason(season(null), true)).toBe(true);
    expect(canManageSeason(season("member"), false)).toBe(false);
    expect(canManageSeason(season(null), false)).toBe(false);
  });

  // The routes need Schedule write, which the Admin role passes; the services need that season's commissioner or an admin.
  it.each<[string, AuthSessionState, SeasonRole | null, boolean]>([
    ["an admin with no permission or season role", signedIn(["admin"], []), null, true],
    ["that season's commissioner with Schedule write", signedIn(["member"], ["schedule.write"]), "commissioner", true],
    ["that season's commissioner without Schedule write", signedIn(["member"], ["schedule.read"]), "commissioner", false],
    ["a Schedule write user who doesn't run the season", signedIn(["member"], ["schedule.write"]), "member", false],
    ["a signed-out visitor", { status: "unauthenticated" }, "commissioner", false]
  ])("offers Generate, Publish, Regenerate and Shuffle as the server allows them to %s", (_, session, role, expected) => {
    expect(canWriteSeasonSchedule(season(role), session)).toBe(expected);
  });
});
