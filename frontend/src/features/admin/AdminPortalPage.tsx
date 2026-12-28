import {
  Activity,
  ClipboardList,
  Database,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Users
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";

import {
  AdminAuditLog,
  AdminAuditOutcome,
  AdminHealthSummary,
  AdminPermission,
  AdminRole,
  createAdminRbacRole,
  deleteAdminRbacRole,
  grantAdminRbacRolePermission,
  listAdminAuditLogs,
  loadAdminHealth,
  loadAdminRbacPermissions,
  loadAdminRbacRoles,
  revokeAdminRbacRolePermission
} from "../../api/admin";
import { useAuthSession } from "../../app/AuthSessionContext";
import { countLabel } from "../../app/formatCount";
import { formatLogTime } from "../../app/formatTime";
import { type AdminSectionId, canAccessAdminSection } from "../../auth/permissions";
import { DisabledReason } from "../../components/DisabledReason";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { safeSeasonError } from "../seasons/seasonErrors";
import { ADMIN_LOAD_ERROR, AdminMembersSection } from "./AdminMembersSection";
import { AdminSyncPanel } from "./AdminSyncPage";

interface AdminSectionConfig {
  id: AdminSectionId;
  title: string;
  path: string;
  icon: typeof Users;
}

interface ReadOnlyProps {
  "aria-describedby"?: string;
  disabled?: boolean;
}

interface CreateRoleFormState {
  description: string;
  displayName: string;
  slug: string;
}

const ADMIN_SECTIONS: AdminSectionConfig[] = [
  {
    id: "users",
    title: "Members",
    path: "/admin",
    icon: Users
  },
  {
    id: "roles-permissions",
    title: "Roles & Permissions",
    path: "/admin/roles-permissions",
    icon: ShieldCheck
  },
  {
    id: "scryfall-sync",
    title: "Scryfall sync",
    path: "/admin/scryfall-sync",
    icon: Database
  },
  {
    id: "health",
    title: "Database health",
    path: "/admin/health",
    icon: Activity
  },
  {
    id: "audit",
    title: "Website logs",
    path: "/admin/audit",
    icon: ClipboardList
  }
];

// The server refuses a larger offset.
const MAX_AUDIT_LOG_OFFSET = 10_000;

const PERMISSION_CHANGE_ERROR = "We could not save this permission change. Try again.";

const AUDIT_OUTCOME_TONES: Record<AdminAuditOutcome, string> = {
  denied: "is-warning",
  failed: "is-danger",
  succeeded: "is-success"
};

const EMPTY_CREATE_ROLE_FORM: CreateRoleFormState = {
  description: "",
  displayName: "",
  slug: ""
};


export function AdminPortalPage() {
  const { section } = useParams();
  const session = useAuthSession();
  const user = session.status === "authenticated" ? session.user : null;
  const activeSection =
    ADMIN_SECTIONS.find((item) => item.id === section) ??
    ADMIN_SECTIONS.find((item) => canAccessAdminSection(user, item.id)) ??
    ADMIN_SECTIONS[0];
  const ActiveSectionIcon = activeSection.icon;

  return (
    <section className="section psl-page-section psl-admin-page">
      <div className="psl-admin-workspace">
        <nav className="psl-admin-sidebar" aria-label="Admin portal sections">
          {ADMIN_SECTIONS.map((item) => (
            <AdminSectionNavItem
              active={item.id === activeSection.id}
              canView={canAccessAdminSection(user, item.id)}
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

          {canAccessAdminSection(user, activeSection.id) ? (
            <AdminSectionContent
              canWrite={canAccessAdminSection(user, activeSection.id, "write")}
              sectionId={activeSection.id}
            />
          ) : (
            <PermissionDeniedState sectionTitle={activeSection.title} />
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
  const lockedReasonId = useId();
  const Icon = item.icon;

  if (!canView) {
    return (
      <div className="psl-admin-sidebar-locked">
        <button aria-describedby={lockedReasonId} className="psl-admin-sidebar-item" disabled type="button">
          <Icon aria-hidden="true" size={18} />
          <span>{item.title}</span>
        </button>
        <DisabledReason id={lockedReasonId} reason={`You need the ${item.title} permission.`} />
      </div>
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

function AdminSectionContent({ canWrite, sectionId }: { canWrite: boolean; sectionId: AdminSectionId }) {
  switch (sectionId) {
    case "users":
      return <AdminMembersSection canWrite={canWrite} />;
    case "roles-permissions":
      return <RolesPermissionsSection canWrite={canWrite} />;
    case "scryfall-sync":
      return <AdminSyncPanel showHeader={false} />;
    case "health":
      return <HealthSection />;
    case "audit":
      return <AuditSection />;
  }
}

function RolesPermissionsSection({ canWrite }: { canWrite: boolean }) {
  const readOnlyReasonId = useId();
  // Spread after a control's own disabled.
  const readOnlyProps = canWrite ? {} : { "aria-describedby": readOnlyReasonId, disabled: true };
  const [roles, setRoles] = useState<AdminRole[]>([]);
  const [permissions, setPermissions] = useState<AdminPermission[]>([]);
  const [selectedRoleSlug, setSelectedRoleSlug] = useState("");
  const [permissionQuery, setPermissionQuery] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [createRoleForm, setCreateRoleForm] = useState<CreateRoleFormState>(
    EMPTY_CREATE_ROLE_FORM
  );
  const [isCreatingRole, setIsCreatingRole] = useState(false);
  // Roles that never loaded aren't "0 roles", even once the load error is gone.
  const [hasLoaded, setHasLoaded] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    setError(null);

    void Promise.all([loadAdminRbacRoles(), loadAdminRbacPermissions()])
      .then(([rolesResponse, permissionsResponse]) => {
        if (isMounted) {
          setRoles(rolesResponse.roles);
          setPermissions(permissionsResponse.permissions);
          setSelectedRoleSlug((current) => current || rolesResponse.roles[0]?.slug || "");
          setHasLoaded(true);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, ADMIN_LOAD_ERROR));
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

  const selectedRole = roles.find((role) => role.slug === selectedRoleSlug) ?? roles[0] ?? null;
  const modules = useMemo(() => uniquePermissionModules(permissions), [permissions]);
  const filteredPermissions = useMemo(
    () => filterPermissions(permissions, permissionQuery, moduleFilter),
    [moduleFilter, permissionQuery, permissions]
  );
  const groupedPermissions = useMemo(
    () => groupPermissionsByModule(filteredPermissions),
    [filteredPermissions]
  );

  function handleCreateRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite) {
      return;
    }
    if (!createRoleForm.slug.trim() || !createRoleForm.displayName.trim()) {
      setError("Role slug and display name are required.");
      return;
    }

    setError(null);
    const form = createRoleForm;
    confirmAction({
      confirmLabel: "Create role",
      message: `Create the role ${form.displayName.trim()} (${form.slug.trim()})?`,
      run: async () => {
        setIsCreatingRole(true);
        try {
          const role = await createAdminRbacRole({
            description: form.description,
            displayName: form.displayName,
            slug: form.slug
          });
          setRoles((current) => [role, ...current.filter((item) => item.slug !== role.slug)]);
          setSelectedRoleSlug(role.slug);
          setCreateRoleForm(EMPTY_CREATE_ROLE_FORM);
          return `Role ${role.displayName} created.`;
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "We could not save this role. Try again."));
        } finally {
          setIsCreatingRole(false);
        }
      },
      title: "Create role"
    });
  }

  // Runs a confirmed role change; a failure stays in the confirm step with the safe error.
  async function mutate(changeError: string, change: () => Promise<string>): Promise<string> {
    setIsMutating(true);
    setError(null);
    try {
      return await change();
    } catch (caught) {
      throw new Error(safeSeasonError(caught, changeError));
    } finally {
      setIsMutating(false);
    }
  }

  function grantPermission(role: AdminRole, permissionKey: string) {
    setError(null);
    confirmAction({
      confirmLabel: "Grant permission",
      message: `Grant ${permissionKey} to ${role.displayName}? Members with this role may immediately gain access tied to that permission.`,
      run: () =>
        mutate(PERMISSION_CHANGE_ERROR, async () => {
          await grantAdminRbacRolePermission(role.slug, permissionKey);
          setRoles((current) =>
            current.map((item) =>
              item.slug === role.slug
                ? { ...item, permissions: sortedUnique([...item.permissions, permissionKey]) }
                : item
            )
          );
          return `${permissionKey} granted to ${role.displayName}.`;
        }),
      title: "Grant permission"
    });
  }

  function revokePermission(role: AdminRole, permissionKey: string) {
    setError(null);
    confirmAction({
      confirmLabel: "Remove permission",
      danger: true,
      message: `Remove ${permissionKey} from ${role.displayName}? Members with this role may immediately lose access tied to that permission.`,
      run: () =>
        mutate(PERMISSION_CHANGE_ERROR, async () => {
          await revokeAdminRbacRolePermission(role.slug, permissionKey);
          setRoles((current) =>
            current.map((item) =>
              item.slug === role.slug
                ? { ...item, permissions: item.permissions.filter((key) => key !== permissionKey) }
                : item
            )
          );
          return `${permissionKey} removed from ${role.displayName}.`;
        }),
      title: "Remove role permission"
    });
  }

  function deleteRole(role: AdminRole) {
    setError(null);
    confirmAction({
      confirmLabel: "Delete role",
      danger: true,
      message: `Delete the custom role ${role.displayName}? This removes the role from future assignment and is recorded in the website logs. ${CANNOT_UNDO}`,
      run: () =>
        mutate("We could not delete this role. Try again.", async () => {
          await deleteAdminRbacRole(role.slug);
          setRoles((current) => current.filter((item) => item.slug !== role.slug));
          setSelectedRoleSlug((current) =>
            current === role.slug ? roles.find((item) => item.slug !== role.slug)?.slug ?? "" : current
          );
          return `Role ${role.displayName} deleted.`;
        }),
      title: `Delete ${role.displayName}`
    });
  }

  return (
    <div className="psl-admin-section-stack">
      {confirmElements}

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      {canWrite ? null : (
        <DisabledReason id={readOnlyReasonId} reason="You can view roles but not change them." />
      )}

      <article className="psl-admin-panel psl-admin-rbac-create-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">Create role</h3>
            <p className="subtitle is-6">Create a custom role before assigning permissions.</p>
          </div>
          <Plus aria-hidden="true" size={22} />
        </div>
        <form className="psl-admin-role-create-form" onSubmit={handleCreateRole}>
          <label className="field">
            <span className="label">Role slug</span>
            <span className="control">
              <input
                className="input"
                onChange={(event) =>
                  setCreateRoleForm((current) => ({ ...current, slug: event.target.value }))
                }
                placeholder="scorekeeper"
                value={createRoleForm.slug}
                {...readOnlyProps}
              />
            </span>
          </label>
          <label className="field">
            <span className="label">Display name</span>
            <span className="control">
              <input
                className="input"
                onChange={(event) =>
                  setCreateRoleForm((current) => ({
                    ...current,
                    displayName: event.target.value
                  }))
                }
                placeholder="Scorekeeper"
                value={createRoleForm.displayName}
                {...readOnlyProps}
              />
            </span>
          </label>
          <label className="field">
            <span className="label">Description</span>
            <span className="control">
              <input
                className="input"
                onChange={(event) =>
                  setCreateRoleForm((current) => ({
                    ...current,
                    description: event.target.value
                  }))
                }
                placeholder="Can help record league operations"
                value={createRoleForm.description}
                {...readOnlyProps}
              />
            </span>
          </label>
          <button className="button is-primary" disabled={isCreatingRole} type="submit" {...readOnlyProps}>
            <Plus aria-hidden="true" size={16} />
            <span>{isCreatingRole ? "Creating" : "Create role"}</span>
          </button>
        </form>
      </article>

      {isLoading ? (
        <p aria-label="Loading roles and permissions" aria-live="polite" className="psl-admin-status" role="status">
          Loading roles and permissions…
        </p>
      ) : hasLoaded || roles.length > 0 ? (
      <div className="psl-admin-rbac-workbench">
        <RoleList
          hasLoaded={hasLoaded}
          onDelete={deleteRole}
          onSelect={setSelectedRoleSlug}
          readOnlyProps={readOnlyProps}
          roles={roles}
          selectedRoleSlug={selectedRole?.slug ?? ""}
        />
        <RoleDetail
          groupedPermissions={groupedPermissions}
          isMutating={isMutating}
          moduleFilter={moduleFilter}
          modules={modules}
          onGrantPermission={grantPermission}
          onModuleFilterChange={setModuleFilter}
          onPermissionQueryChange={setPermissionQuery}
          onRevokePermission={revokePermission}
          permissionQuery={permissionQuery}
          readOnlyProps={readOnlyProps}
          role={selectedRole}
        />
      </div>
      ) : null}
    </div>
  );
}

function RoleList({
  hasLoaded,
  onDelete,
  onSelect,
  readOnlyProps,
  roles,
  selectedRoleSlug
}: {
  hasLoaded: boolean;
  onDelete: (role: AdminRole) => void;
  onSelect: (slug: string) => void;
  readOnlyProps: ReadOnlyProps;
  roles: AdminRole[];
  selectedRoleSlug: string;
}) {
  return (
    <article className="psl-admin-panel psl-admin-role-list-panel">
      <div className="psl-admin-panel-header">
        <div>
          <h3 className="title is-5">Roles</h3>
          {hasLoaded ? <p className="subtitle is-6">{countLabel(roles.length, "role")}</p> : null}
        </div>
      </div>
      {roles.length === 0 ? (
        <p className="psl-admin-empty">No roles returned.</p>
      ) : (
        <div className="psl-admin-role-list">
          {roles.map((role) => (
            <div className="psl-admin-role-row" key={role.id}>
              <button
                aria-current={role.slug === selectedRoleSlug ? "true" : undefined}
                className={`psl-admin-role-select${role.slug === selectedRoleSlug ? " is-active" : ""}`}
                onClick={() => onSelect(role.slug)}
                type="button"
              >
                <span>
                  <strong>{role.displayName}</strong>
                  <small>{role.slug}</small>
                </span>
                <RoleFlagList role={role} />
              </button>
              {canDeleteRole(role) ? (
                <button
                  aria-label={`Delete ${role.displayName}`}
                  className="psl-admin-role-delete-affordance"
                  onClick={() => onDelete(role)}
                  type="button"
                  {...readOnlyProps}
                >
                  <Trash2 aria-hidden="true" size={15} />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

function RoleDetail({
  groupedPermissions,
  isMutating,
  moduleFilter,
  modules,
  onGrantPermission,
  onModuleFilterChange,
  onPermissionQueryChange,
  onRevokePermission,
  permissionQuery,
  readOnlyProps,
  role
}: {
  groupedPermissions: Array<[string, AdminPermission[]]>;
  isMutating: boolean;
  moduleFilter: string;
  modules: string[];
  onGrantPermission: (role: AdminRole, permissionKey: string) => void;
  onModuleFilterChange: (moduleName: string) => void;
  onPermissionQueryChange: (query: string) => void;
  onRevokePermission: (role: AdminRole, permissionKey: string) => void;
  permissionQuery: string;
  readOnlyProps: ReadOnlyProps;
  role: AdminRole | null;
}) {
  const lockedReasonId = useId();

  if (role === null) {
    return (
      <article className="psl-admin-panel">
        <p className="psl-admin-empty">Select or create a role to manage permissions.</p>
      </article>
    );
  }

  const roleIsLocked = role.isProtected || role.isAdminRole || role.deletedAt !== null;
  // Without write access, the section's read-only reason is the one that counts.
  const lockedReason =
    roleIsLocked && !readOnlyProps.disabled
      ? `This role is ${role.deletedAt === null ? "protected" : "deleted"} and can't be changed.`
      : null;

  return (
    <article className="psl-admin-panel psl-admin-role-detail-panel">
      <div className="psl-admin-role-detail-header">
        <div>
          <p className="heading">Selected role</p>
          <h3 className="title is-5">{role.displayName}</h3>
          {role.description ? <p>{role.description}</p> : null}
        </div>
        {roleIsLocked ? (
          <span className="psl-admin-status-badge is-warning">
            <Lock aria-hidden="true" size={14} />
            {role.deletedAt === null ? "Protected" : "Deleted"}
          </span>
        ) : (
          <span className="psl-admin-status-badge is-success">Editable</span>
        )}
      </div>
      {lockedReason ? <DisabledReason id={lockedReasonId} reason={lockedReason} /> : null}

      <dl className="psl-admin-role-summary">
        <div>
          <dt>Slug</dt>
          <dd>{role.slug}</dd>
        </div>
        <div>
          <dt>Permissions</dt>
          <dd>{role.permissions.length}</dd>
        </div>
        <div>
          <dt>Access level</dt>
          <dd>{role.isAdminRole ? "Admin" : role.isDefault ? "Default" : role.isSystem ? "System" : "Custom"}</dd>
        </div>
      </dl>

      <div className="psl-admin-permission-toolbar">
        <label className="field">
          <span className="label">Search permissions</span>
          <span className="control has-icons-left">
            <input
              className="input"
              onChange={(event) => onPermissionQueryChange(event.target.value)}
              type="search"
              value={permissionQuery}
            />
            <span className="icon is-left">
              <Search aria-hidden="true" size={15} />
            </span>
          </span>
        </label>
        <label className="field">
          <span className="label">Module</span>
          <span className="control">
            <span className="select is-fullwidth">
              <select
                onChange={(event) => onModuleFilterChange(event.target.value)}
                value={moduleFilter}
              >
                <option value="">All modules</option>
                {modules.map((moduleName) => (
                  <option key={moduleName} value={moduleName}>
                    {formatModuleName(moduleName)}
                  </option>
                ))}
              </select>
            </span>
          </span>
        </label>
      </div>

      <div className="psl-admin-permission-modules">
        {/* No modules at all means the permissions never loaded, not that the filters hide them. */}
        {modules.length > 0 && groupedPermissions.length === 0 ? (
          <p className="psl-admin-empty">No permissions match the current filters.</p>
        ) : null}
        {groupedPermissions.map(([moduleName, modulePermissions]) => (
          <section className="psl-admin-permission-module" key={moduleName}>
            <div className="psl-admin-permission-module-heading">
              <h4>{formatModuleName(moduleName)}</h4>
              <span>{countLabel(modulePermissions.length, "permission")}</span>
            </div>
            <div className="psl-admin-permission-list">
              {modulePermissions.map((permission) => {
                const assigned = role.permissions.includes(permission.permissionKey);
                const canChange = !roleIsLocked && permission.isAssignable;
                return (
                  <div className="psl-admin-permission-row" key={permission.id}>
                    <div>
                      <strong>{permission.permissionKey}</strong>
                      <span>{permission.displayName}</span>
                    </div>
                    <div className="psl-admin-permission-row-actions">
                      {!permission.isAssignable ? (
                        <span className="psl-admin-status-badge is-warning">Not assignable</span>
                      ) : assigned ? (
                        <button
                          aria-describedby={lockedReason ? lockedReasonId : undefined}
                          className="button psl-vault-action-button"
                          disabled={!canChange || isMutating}
                          onClick={() => onRevokePermission(role, permission.permissionKey)}
                          type="button"
                          {...readOnlyProps}
                        >
                          Remove
                        </button>
                      ) : (
                        <button
                          aria-describedby={lockedReason ? lockedReasonId : undefined}
                          className="button psl-vault-action-button"
                          disabled={!canChange || isMutating}
                          onClick={() => onGrantPermission(role, permission.permissionKey)}
                          type="button"
                          {...readOnlyProps}
                        >
                          Grant
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </article>
  );
}

function HealthSection() {
  const [health, setHealth] = useState<AdminHealthSummary | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void loadAdminHealth()
      .then((response) => {
        if (isMounted) {
          setHealth(response);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load database health."));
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

  return (
    <div className="psl-admin-section-stack">
      {isLoading ? (
        <p aria-live="polite" className="psl-admin-status" role="status">Loading database health…</p>
      ) : null}
      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">Operational summary</h3>
            <p className="subtitle is-6">Safe operational status without connection details.</p>
          </div>
          <Activity aria-hidden="true" size={22} />
        </div>

        {error ? <div className="notification is-warning is-light" role="alert">{error}</div> : null}
        {health ? (
          <div className="psl-admin-health-grid">
            <HealthMetric label="Overall status" value={formatStatusLabel(health.overallStatus)} tone={health.overallStatus} />
            <HealthMetric label="Database" value={formatStatusLabel(health.databaseStatus)} tone={health.databaseStatus} />
            <HealthMetric label="Connection" value={formatStatusLabel(health.connectionStatus)} tone={health.connectionStatus} />
            <HealthMetric label="Recent errors" value={countLabel(health.recentErrorCount, "error")} tone={health.recentErrorCount > 0 ? "degraded" : "healthy"} />
            <HealthMetric label="Recent warnings" value={countLabel(health.recentWarningCount, "warning")} tone={health.recentWarningCount > 0 ? "degraded" : "healthy"} />
            <HealthMetric label="Latest sync" value={health.latestSyncStatus ? formatStatusLabel(health.latestSyncStatus) : "No sync run"} tone={health.latestSyncStatus || "unknown"} />
          </div>
        ) : null}
      </article>
    </div>
  );
}

function AuditSection() {
  const [auditLogs, setAuditLogs] = useState<AdminAuditLog[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [outcome, setOutcome] = useState<AdminAuditOutcome | "">("");
  const [loading, setLoading] = useState<"list" | "more" | null>(null);
  // Shown where the admin asked: a failed Load more at the list's foot, a failed list at the top.
  const [error, setError] = useState<{ from: "list" | "more"; message: string } | null>(null);
  // The filters of the list on screen, and where its next page starts: after every row the server sent, listed or not.
  const [listed, setListed] = useState<{
    hasMore: boolean;
    nextOffset: number;
    outcome: AdminAuditOutcome | "";
    query: string;
  }>({ hasMore: false, nextOffset: 0, outcome: "", query: "" });
  // Only the latest request's answer counts.
  const latestRequestRef = useRef(0);
  const countRef = useRef<HTMLParagraphElement>(null);
  const loadMoreRef = useRef<HTMLButtonElement>(null);
  const wasLoadingMoreRef = useRef(false);

  const loadAuditLogs = useCallback(
    async (
      query: string,
      requestedOutcome: AdminAuditOutcome | "",
      // For Load more: the entries on screen and where the next page starts.
      more?: { logs: AdminAuditLog[]; offset: number }
    ) => {
      const request = ++latestRequestRef.current;
      const isLatest = () => request === latestRequestRef.current;
      const from = more ? "more" : "list";
      setLoading(from);
      if (!more) {
        setError(null);
      }
      let offset = more?.offset ?? 0;
      let added: AdminAuditLog[];
      let hasMore: boolean;
      try {
        // Load more goes on past pages with nothing older to add, so a click never seems to do nothing.
        do {
          const response = await listAdminAuditLogs({ offset, outcome: requestedOutcome, query });
          if (!isLatest()) {
            return;
          }
          offset += response.items.length;
          hasMore = response.pagination.hasMore && response.items.length > 0;
          added = more ? olderAuditLogs(more.logs, response.items) : response.items;
          // Kept page by page, so a retry goes on from here when the next one fails.
          setListed({ hasMore, nextOffset: offset, outcome: requestedOutcome, query });
        } while (more && added.length === 0 && hasMore && offset <= MAX_AUDIT_LOG_OFFSET);
        setError(null);
        setAuditLogs(more ? [...more.logs, ...added] : added);
      } catch (caught) {
        if (isLatest()) {
          setError({ from, message: safeSeasonError(caught, ADMIN_LOAD_ERROR) });
        }
      } finally {
        if (isLatest()) {
          setLoading(null);
        }
      }
    },
    []
  );

  useEffect(() => {
    void loadAuditLogs("", "");
    return () => {
      // Leaving the page drops the answer and stops a Load more between pages.
      latestRequestRef.current += 1;
    };
  }, [loadAuditLogs]);

  // The button drops focus while it is disabled or once it goes away: give it back, or hand it to the count line.
  useLayoutEffect(() => {
    if (wasLoadingMoreRef.current && loading === null && document.activeElement === document.body) {
      (loadMoreRef.current ?? countRef.current)?.focus({ preventScroll: true });
    }
    wasLoadingMoreRef.current = loading === "more";
  }, [loading]);

  function filterLogs(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void loadAuditLogs(searchQuery, outcome);
  }

  const errorStrip = error ? (
    <div className="notification is-warning is-light" role="alert">{error.message}</div>
  ) : null;

  return (
    <div className="psl-admin-section-stack">
      {error?.from === "list" ? errorStrip : null}
      {loading === "list" ? (
        <p aria-live="polite" className="psl-admin-status" role="status">Loading website logs…</p>
      ) : null}
      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">Log feed</h3>
            <p className="subtitle is-6">Search website log entries.</p>
          </div>
          <ClipboardList aria-hidden="true" size={22} />
        </div>
        <form className="psl-admin-audit-toolbar" onSubmit={filterLogs}>
          <label className="field">
            <span className="label">Log search</span>
            <span className="control">
              <input
                className="input"
                onChange={(event) => setSearchQuery(event.target.value)}
                type="search"
                value={searchQuery}
              />
            </span>
          </label>
          <label className="field">
            <span className="label">Outcome</span>
            <span className="select is-fullwidth">
              <select
                onChange={(event) => setOutcome(event.target.value as AdminAuditOutcome | "")}
                value={outcome}
              >
                <option value="">All outcomes</option>
                <option value="succeeded">Succeeded</option>
                <option value="failed">Failed</option>
                <option value="denied">Denied</option>
              </select>
            </span>
          </label>
          <button className="button psl-vault-action-button" disabled={loading !== null} type="submit">
            Filter logs
          </button>
        </form>

        {loading === null && error === null && auditLogs.length === 0 ? (
          <p className="psl-admin-empty">
            {listed.query.trim() || listed.outcome ? "No log entries match these filters." : "No log entries yet."}
          </p>
        ) : null}
        <div className="psl-admin-audit-list">
          {auditLogs.map((auditLog) => (
            <div className="psl-admin-audit-row" key={auditLog.id}>
              <div>
                <strong>{auditLog.action}</strong>
                <span>{formatLogTime(auditLog.createdAt)}</span>
              </div>
              <span className={`psl-admin-status-badge ${AUDIT_OUTCOME_TONES[auditLog.outcome]}`}>
                {formatStatusLabel(auditLog.outcome)}
              </span>
              <div className="psl-admin-audit-metadata">
                {Object.entries(auditLog.metadata).map(([key, value]) => (
                  <span key={key}>{`${JSON.stringify(key)}: ${JSON.stringify(value)}`}</span>
                ))}
              </div>
            </div>
          ))}
        </div>
        {error?.from === "more" ? errorStrip : null}
        {auditLogs.length > 0 ? (
          <div className="psl-admin-list-foot">
            <p aria-live="polite" ref={countRef} tabIndex={-1}>
              {`Showing ${countLabel(auditLogs.length, "entry", "entries")}, newest first`}
            </p>
            {listed.hasMore && listed.nextOffset > MAX_AUDIT_LOG_OFFSET ? (
              <p>Older entries can't be shown here. Search or pick an outcome to narrow the list.</p>
            ) : listed.hasMore ? (
              <button
                className="button psl-vault-action-button"
                disabled={loading !== null}
                onClick={() =>
                  void loadAuditLogs(listed.query, listed.outcome, { logs: auditLogs, offset: listed.nextOffset })
                }
                ref={loadMoreRef}
                type="button"
              >
                Load more
              </button>
            ) : null}
          </div>
        ) : null}
      </article>
    </div>
  );
}

// The entries of a later page that go under the listed ones. New entries at the top push listed ones, and the new ones
// themselves, into later pages; a new one waits for the next Filter logs, so the list stays newest first.
function olderAuditLogs(listed: AdminAuditLog[], page: AdminAuditLog[]): AdminAuditLog[] {
  const listedIds = new Set(listed.map((log) => log.id));
  const oldestTime = Date.parse(listed[listed.length - 1].createdAt);
  return page.filter((log) => !listedIds.has(log.id) && Date.parse(log.createdAt) <= oldestTime);
}

function HealthMetric({ label, tone, value }: { label: string; tone: string; value: string }) {
  return (
    <div className="psl-admin-health-card">
      <span>{label}</span>
      <strong className={`psl-admin-status-badge ${tone === "healthy" || tone === "connected" || tone === "succeeded" ? "is-success" : "is-warning"}`}>
        {value}
      </strong>
    </div>
  );
}

function PermissionDeniedState({ sectionTitle }: { sectionTitle: string }) {
  return (
    <div className="notification is-warning is-light">
      You do not have permission to view {sectionTitle}.
    </div>
  );
}

function RoleFlagList({ role }: { role: AdminRole }) {
  const flags = [
    role.isAdminRole ? "Admin" : null,
    role.isProtected ? "Protected" : null,
    role.isDefault ? "Default" : null,
    role.isSystem ? "System" : null,
    role.deletedAt ? "Deleted" : null
  ].filter(Boolean);
  return (
    <span className="psl-admin-role-flags">
      {flags.length > 0 ? flags.map((flag) => <small key={flag}>{flag}</small>) : <small>Custom</small>}
    </span>
  );
}

function filterPermissions(
  permissions: AdminPermission[],
  query: string,
  moduleFilter: string
): AdminPermission[] {
  const normalizedQuery = query.trim().toLowerCase();
  return permissions.filter((permission) => {
    if (moduleFilter && permission.moduleName !== moduleFilter) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    return [
      permission.permissionKey,
      permission.displayName,
      permission.description ?? "",
      permission.action,
      permission.moduleName
    ]
      .join(" ")
      .toLowerCase()
      .includes(normalizedQuery);
  });
}

function groupPermissionsByModule(permissions: AdminPermission[]): Array<[string, AdminPermission[]]> {
  const grouped = new Map<string, AdminPermission[]>();
  for (const permission of permissions) {
    grouped.set(permission.moduleName, [...(grouped.get(permission.moduleName) ?? []), permission]);
  }
  return Array.from(grouped.entries()).sort(([first], [second]) => first.localeCompare(second));
}

function uniquePermissionModules(permissions: AdminPermission[]): string[] {
  return Array.from(new Set(permissions.map((permission) => permission.moduleName))).sort();
}

function sortedUnique(values: string[]): string[] {
  return Array.from(new Set(values)).sort();
}

function canDeleteRole(role: AdminRole): boolean {
  return !role.isAdminRole && !role.isProtected && !role.isDefault && !role.isSystem && role.deletedAt === null;
}

function formatStatusLabel(value: string): string {
  return value
    .split("_")
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function formatModuleName(moduleName: string): string {
  // The audit module is the Website logs section (#686).
  if (moduleName === "audit") {
    return "Website logs";
  }
  return moduleName
    .split("_")
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}
