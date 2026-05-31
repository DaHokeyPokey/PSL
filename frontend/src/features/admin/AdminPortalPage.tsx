import {
  Activity,
  ClipboardList,
  Database,
  ShieldCheck,
  Trophy,
  UserCog,
  Users
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";

import {
  AdminPermission,
  AdminRole,
  loadAdminRbacPermissions,
  loadAdminRbacRoles
} from "../../api/admin";
import { ApiClientError } from "../../api/client";
import { useAuthSession } from "../../app/AuthSessionContext";
import {
  COMMISSIONER_PORTAL_PERMISSIONS,
  hasAnyPermission,
  hasPermission
} from "../../auth/permissions";
import { AdminSyncPanel } from "./AdminSyncPage";

type AdminSectionId = "users" | "roles-permissions" | "scryfall-sync" | "health" | "audit";

interface AdminSectionConfig {
  id: AdminSectionId;
  title: string;
  permission: string;
  path: string;
  icon: typeof Users;
}

const ADMIN_SECTIONS: AdminSectionConfig[] = [
  {
    id: "users",
    title: "Users",
    permission: "user_management.read",
    path: "/admin",
    icon: Users
  },
  {
    id: "roles-permissions",
    title: "Roles & Permissions",
    permission: "role_management.read",
    path: "/admin/roles-permissions",
    icon: ShieldCheck
  },
  {
    id: "scryfall-sync",
    title: "Scryfall sync",
    permission: "scryfall_sync.read",
    path: "/admin/scryfall-sync",
    icon: Database
  },
  {
    id: "health",
    title: "Health",
    permission: "site_health.read",
    path: "/admin/health",
    icon: Activity
  },
  {
    id: "audit",
    title: "Audit",
    permission: "audit.read",
    path: "/admin/audit",
    icon: ClipboardList
  }
];

const LAST_COMMISSIONER_PORTAL_PATH_STORAGE_KEY = "psl-last-commissioner-portal-path";
const COMMISSIONER_PORTAL_PATH_PATTERN =
  /^\/commissioner\/seasons\/[^/]+(?:\/(?:archives|disputes|participants|schedule|settings))?$/;

export function AdminPortalPage() {
  const { section } = useParams();
  const session = useAuthSession();
  const permissions = session.status === "authenticated" ? session.user.permissions : [];
  const activeSection = resolveActiveSection(section, permissions);
  const canViewActiveSection =
    session.status === "authenticated" && hasPermission(permissions, activeSection.permission);
  const canViewCommissionerPortal =
    session.status === "authenticated" &&
    hasAnyPermission(permissions, COMMISSIONER_PORTAL_PERMISSIONS);
  const commissionerPortalPath = readStoredCommissionerPortalPath() ?? "/commissioner";
  const ActiveSectionIcon = activeSection.icon;

  return (
    <section className="section psl-page-section psl-admin-page">
      <div className="psl-admin-header">
        <div>
          <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Admin</p>
          <h1>Admin portal</h1>
        </div>
        {canViewCommissionerPortal ? (
          <Link className="button is-light" to={commissionerPortalPath}>
            <Trophy aria-hidden="true" size={18} />
            <span>Commissioner portal</span>
          </Link>
        ) : (
          <button className="button is-light" disabled type="button">
            <Trophy aria-hidden="true" size={18} />
            <span>Commissioner portal</span>
          </button>
        )}
      </div>

      <div className="psl-admin-workspace">
        <nav className="psl-admin-sidebar" aria-label="Admin portal sections">
          {ADMIN_SECTIONS.map((item) => (
            <AdminSectionNavItem
              active={item.id === activeSection.id}
              canView={hasPermission(permissions, item.permission)}
              item={item}
              key={item.id}
            />
          ))}
        </nav>

        <div className="psl-admin-content">
          <div className="psl-admin-focus">
            <div>
              <p className="heading">Section</p>
              <h2 className="title is-4">{activeSection.title}</h2>
            </div>
            <ActiveSectionIcon aria-hidden="true" size={24} />
          </div>

          {canViewActiveSection ? (
            <AdminSectionContent sectionId={activeSection.id} />
          ) : (
            <div className="notification is-warning is-light">
              You do not have permission to view this Admin section.
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function AdminSectionNavItem({
  active,
  canView,
  item
}: {
  active: boolean;
  canView: boolean;
  item: AdminSectionConfig;
}) {
  const Icon = item.icon;

  if (!canView) {
    return (
      <button className="psl-admin-sidebar-item" disabled type="button">
        <Icon aria-hidden="true" size={18} />
        <span>{item.title}</span>
      </button>
    );
  }

  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={`psl-admin-sidebar-item ${active ? "is-active" : ""}`}
      to={item.path}
    >
      <Icon aria-hidden="true" size={18} />
      <span>{item.title}</span>
    </Link>
  );
}

function AdminSectionContent({ sectionId }: { sectionId: AdminSectionId }) {
  switch (sectionId) {
    case "users":
      return <UsersSection />;
    case "roles-permissions":
      return <RolesPermissionsSection />;
    case "scryfall-sync":
      return <AdminSyncPanel showHeader={false} />;
    case "health":
      return <HealthSection />;
    case "audit":
      return <AuditSection />;
  }
}

function UsersSection() {
  return (
    <div className="psl-admin-section-stack">
      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">User list unavailable</h3>
            <p className="subtitle is-6">No safe Admin user-list endpoint exists yet.</p>
          </div>
          <UserCog aria-hidden="true" size={22} />
        </div>
        <p>
          Role assignment APIs are available for selected users, but this shell does not add user
          search, status changes, password resets, impersonation, deletion, or bulk actions.
        </p>
      </article>
    </div>
  );
}

function RolesPermissionsSection() {
  const [roles, setRoles] = useState<AdminRole[]>([]);
  const [permissions, setPermissions] = useState<AdminPermission[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    setError(null);

    void Promise.all([loadAdminRbacRoles(), loadAdminRbacPermissions()])
      .then(([rolesResponse, permissionsResponse]) => {
        if (isMounted) {
          setRoles(rolesResponse.roles);
          setPermissions(permissionsResponse.permissions);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeAdminPortalError(caught));
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, []);

  const permissionsByModule = groupPermissionsByModule(permissions);

  return (
    <div className="psl-admin-section-stack">
      {isLoading ? (
        <div className="psl-admin-status" role="status">
          Loading RBAC catalog...
        </div>
      ) : null}
      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">Roles</h3>
            <p className="subtitle is-6">{roles.length} roles</p>
          </div>
        </div>
        {roles.length > 0 ? (
          <div className="psl-admin-role-list">
            {roles.map((role) => (
              <RoleItem key={role.id} role={role} />
            ))}
          </div>
        ) : (
          <p className="psl-admin-empty">No roles returned.</p>
        )}
      </article>

      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">Permissions</h3>
            <p className="subtitle is-6">{permissions.length} permissions</p>
          </div>
        </div>
        {permissionsByModule.length > 0 ? (
          <div className="psl-admin-permission-modules">
            {permissionsByModule.map(([moduleName, modulePermissions]) => (
              <section className="psl-admin-permission-module" key={moduleName}>
                <h4>{formatModuleName(moduleName)}</h4>
                <div className="tags">
                  {modulePermissions.map((permission) => (
                    <span className="tag" key={permission.id}>
                      {permission.permissionKey}
                    </span>
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <p className="psl-admin-empty">No permissions returned.</p>
        )}
      </article>
    </div>
  );
}

function RoleItem({ role }: { role: AdminRole }) {
  return (
    <article className="psl-admin-role-item">
      <div>
        <h4>{role.displayName}</h4>
        <p>{role.slug}</p>
      </div>
      <div className="psl-admin-role-tags">
        {role.isAdminRole ? <span className="tag is-info is-light">Admin</span> : null}
        {role.isProtected ? <span className="tag is-warning is-light">Protected</span> : null}
        {role.isDefault ? <span className="tag is-success is-light">Default</span> : null}
      </div>
      {role.permissions.length > 0 ? (
        <div className="tags psl-admin-role-permissions">
          {role.permissions.map((permission) => (
            <span className="tag" key={permission}>
              {permission}
            </span>
          ))}
        </div>
      ) : (
        <p className="psl-admin-empty">No permissions assigned.</p>
      )}
    </article>
  );
}

function HealthSection() {
  return (
    <div className="psl-admin-section-stack">
      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">Status endpoint unavailable</h3>
            <p className="subtitle is-6">No backend health summary is exposed in this slice.</p>
          </div>
          <Activity aria-hidden="true" size={22} />
        </div>
        <p>No secrets, database details, hostnames, stack traces, or internal probes are shown.</p>
      </article>
    </div>
  );
}

function AuditSection() {
  return (
    <div className="psl-admin-section-stack">
      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">Recent audit unavailable</h3>
            <p className="subtitle is-6">No safe read-only audit feed exists yet.</p>
          </div>
          <ClipboardList aria-hidden="true" size={22} />
        </div>
        <p>Audit exports, retention controls, and investigation workflows are outside this task.</p>
      </article>
    </div>
  );
}

function resolveActiveSection(
  section: string | undefined,
  permissions: readonly string[]
): AdminSectionConfig {
  const explicitSection = ADMIN_SECTIONS.find((item) => item.id === section);
  if (explicitSection) {
    return explicitSection;
  }

  return (
    ADMIN_SECTIONS.find((item) => hasPermission(permissions, item.permission)) ??
    ADMIN_SECTIONS[0]
  );
}

function groupPermissionsByModule(
  permissions: AdminPermission[]
): [string, AdminPermission[]][] {
  const grouped = new Map<string, AdminPermission[]>();

  for (const permission of permissions) {
    const modulePermissions = grouped.get(permission.moduleName) ?? [];
    modulePermissions.push(permission);
    grouped.set(permission.moduleName, modulePermissions);
  }

  return Array.from(grouped.entries());
}

function formatModuleName(moduleName: string): string {
  return moduleName
    .split("_")
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function safeAdminPortalError(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return "We could not load Admin portal data.";
}

function readStoredCommissionerPortalPath(): string | null {
  try {
    const storedPath = window.localStorage.getItem(LAST_COMMISSIONER_PORTAL_PATH_STORAGE_KEY);
    return storedPath && COMMISSIONER_PORTAL_PATH_PATTERN.test(storedPath) ? storedPath : null;
  } catch {
    return null;
  }
}
