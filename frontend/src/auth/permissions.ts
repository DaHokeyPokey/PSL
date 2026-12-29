export const COMMISSIONER_PORTAL_PERMISSIONS = [
  "playoffs.write",
  "season_lifecycle.write",
  "season_overview.write",
  "season_settings.write",
  "season_invites.write"
];

// Each Admin portal section and the permission module that opens it.
const ADMIN_SECTION_MODULES = {
  users: "user_management",
  "roles-permissions": "role_management",
  "scryfall-sync": "scryfall_sync",
  health: "site_health",
  audit: "audit"
};

export type AdminSectionId = keyof typeof ADMIN_SECTION_MODULES;

export const ADMIN_PORTAL_PERMISSIONS = Object.values(ADMIN_SECTION_MODULES).map((moduleName) => `${moduleName}.read`);

interface AccessUser {
  permissions: readonly string[];
  roles: readonly string[];
}

// The admin role opens and changes every section, as the server allows; anyone else needs the section's permission.
export function canAccessAdminSection(
  user: AccessUser | null,
  section: AdminSectionId,
  action: "read" | "write" = "read"
): boolean {
  return (
    user !== null &&
    (user.roles.includes("admin") || hasPermission(user.permissions, `${ADMIN_SECTION_MODULES[section]}.${action}`))
  );
}

export function canAccessAdminPortal(user: AccessUser): boolean {
  return user.roles.includes("admin") || hasAnyPermission(user.permissions, ADMIN_PORTAL_PERMISSIONS);
}

// Who sees the Commissioner portal's Home tile and user menu entry (#690): Home's rule, moved here unchanged.
export function canSeeCommissionerPortal(user: AccessUser): boolean {
  return (
    hasAnyPermission(user.permissions, COMMISSIONER_PORTAL_PERMISSIONS) ||
    hasAnyPermission(user.permissions, ADMIN_PORTAL_PERMISSIONS)
  );
}

export function hasPermission(permissions: readonly string[], requiredPermission: string): boolean {
  const normalizedRequired = normalizePermission(requiredPermission);
  const requiredParts = splitPermission(normalizedRequired);

  if (requiredParts === null) {
    return false;
  }

  return permissions.some((permission) => {
    const normalizedPermission = normalizePermission(permission);

    if (normalizedPermission === normalizedRequired) {
      return true;
    }

    if (normalizedPermission === "admin.*") {
      return true;
    }

    const permissionParts = splitPermission(normalizedPermission);

    if (permissionParts === null || permissionParts.moduleName !== requiredParts.moduleName) {
      return false;
    }

    if (permissionParts.action === "*") {
      return true;
    }

    return requiredParts.action === "read" && permissionParts.action === "write";
  });
}

export function hasAnyPermission(
  permissions: readonly string[],
  requiredPermissions: readonly string[]
): boolean {
  return requiredPermissions.some((permission) => hasPermission(permissions, permission));
}

function normalizePermission(permission: string): string {
  return permission.trim().toLowerCase();
}

function splitPermission(permission: string): { action: string; moduleName: string } | null {
  const separatorIndex = permission.lastIndexOf(".");

  if (separatorIndex <= 0 || separatorIndex === permission.length - 1) {
    return null;
  }

  return {
    action: permission.slice(separatorIndex + 1),
    moduleName: permission.slice(0, separatorIndex)
  };
}
