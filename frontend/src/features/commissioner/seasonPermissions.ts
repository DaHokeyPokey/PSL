import type { SeasonDetail } from "../../api/seasons";
import { hasPermission } from "../../auth/permissions";
import type { AuthSessionState } from "../../types/auth";

// The commissioner portal's per-season checks (#728), as the server makes them; the server still checks every change.

// The Admin role passes every permission check.
export function isAdminSession(session: AuthSessionState): boolean {
  return session.status === "authenticated" && session.user.roles.includes("admin");
}

// A season's own commissioners and Admins: its settings, participants, card pools and rules history.
export function canManageSeason(season: SeasonDetail, isAdmin: boolean): boolean {
  return isAdmin || season.currentUserRole === "commissioner";
}

// Generate, Publish, Regenerate and Shuffle: the routes need Schedule write, which the Admin role passes, and the
// services that season's commissioner or an Admin.
export function canWriteSeasonSchedule(season: SeasonDetail, session: AuthSessionState): boolean {
  return canWriteSeason(season, session, "schedule.write");
}

// Creating a season needs Season settings write; the portal itself also admits other Commissioner grants.
export function canCreateSeason(session: AuthSessionState): boolean {
  return (
    isAdminSession(session) ||
    (session.status === "authenticated" && hasPermission(session.user.permissions, "season_settings.write"))
  );
}

// Saving the rules, and so editing or restoring them: the same check with Season settings write.
export function canEditSeasonRules(season: SeasonDetail, session: AuthSessionState): boolean {
  return canWriteSeason(season, session, "season_settings.write");
}

// Cancel season: the route needs Season lifecycle write, and the service that season's commissioner or an Admin.
export function canCancelSeason(season: SeasonDetail, session: AuthSessionState): boolean {
  return canWriteSeason(season, session, "season_lifecycle.write");
}

// Resolve, Forfeit, Reset and Cancel match: the routes need Matches write, as every member has results.write (#545,
// #902), and the services that season's commissioner or an Admin.
export function canDecideSeasonResults(season: SeasonDetail, session: AuthSessionState): boolean {
  return canWriteSeason(season, session, "matches.write");
}

function canWriteSeason(season: SeasonDetail, session: AuthSessionState, permission: string): boolean {
  if (isAdminSession(session)) {
    return true;
  }
  return (
    session.status === "authenticated" &&
    hasPermission(session.user.permissions, permission) &&
    canManageSeason(season, false)
  );
}
