export const COMMISSIONER_PORTAL_PERMISSIONS = [
  "playoffs.write",
  "season_lifecycle.write",
  "season_overview.write",
  "season_settings.write",
  "season_invites.write"
];

export const ADMIN_PORTAL_PERMISSIONS = [
  "audit.read",
  "role_management.read",
  "scryfall_sync.read",
  "site_health.read",
  "user_management.read"
];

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
