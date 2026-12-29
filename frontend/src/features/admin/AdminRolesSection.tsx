import { Plus, Search, Trash2 } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useState } from "react";

import {
  AdminPermission,
  AdminRole,
  createAdminRbacRole,
  deleteAdminRbacRole,
  grantAdminRbacRolePermission,
  loadAdminRbacPermissions,
  loadAdminRbacRoles,
  revokeAdminRbacRolePermission
} from "../../api/admin";
import { countLabel } from "../../app/formatCount";
import { DisabledReason } from "../../components/DisabledReason";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { useIsPhone } from "../../components/useIsPhone";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { safeSeasonError } from "../seasons/seasonErrors";
import { formatModuleName } from "./adminFormat";
import { ADMIN_LOAD_ERROR } from "./AdminMembersSection";
import type { ReportAdminHint } from "./AdminPortalPage";

interface ReadOnlyProps {
  "aria-describedby"?: string;
  disabled?: boolean;
}

interface CreateRoleFormState {
  description: string;
  displayName: string;
  slug: string;
}

// The grid's columns (#695): a module's read, write and wildcard permissions.
const GRID_ACTIONS = [
  { action: "read", short: "R", title: "Read" },
  { action: "write", short: "W", title: "Write" },
  { action: "*", short: null, title: "All" }
] as const;

const PERMISSION_CHANGE_ERROR = "We could not save this permission change. Try again.";

const EMPTY_CREATE_ROLE_FORM: CreateRoleFormState = {
  description: "",
  displayName: "",
  slug: ""
};

export function AdminRolesSection({ canWrite, onHint }: { canWrite: boolean; onHint: ReportAdminHint }) {
  const readOnlyReasonId = useId();
  // Spread after a control's own disabled.
  const readOnlyProps: ReadOnlyProps = canWrite ? {} : { "aria-describedby": readOnlyReasonId, disabled: true };
  const isPhone = useIsPhone();
  const [roles, setRoles] = useState<AdminRole[]>([]);
  const [permissions, setPermissions] = useState<AdminPermission[]>([]);
  const [selectedRoleSlug, setSelectedRoleSlug] = useState("");
  const [permissionQuery, setPermissionQuery] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [grantedOnly, setGrantedOnly] = useState(false);
  const [createRoleForm, setCreateRoleForm] = useState<CreateRoleFormState>(EMPTY_CREATE_ROLE_FORM);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isCreatingRole, setIsCreatingRole] = useState(false);
  // Roles that never loaded aren't "0 roles", even once the load error is gone.
  const [hasLoaded, setHasLoaded] = useState(false);
  // Loading from the first render: the load starts in an effect, and a first frame with the list would offer
  // New role, whose form the loading text then hides.
  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();
  const [error, setError] = useState<string | null>(null);
  const isFormTyped = isCreateOpen && Object.values(createRoleForm).some((value) => value.trim() !== "");
  const leaveWarning = useUnsavedChangesWarning(isFormTyped, "the new role");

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

  useEffect(() => {
    if (hasLoaded) {
      onHint({ roles: roles.length });
    }
  }, [hasLoaded, onHint, roles.length]);

  const selectedRole = roles.find((role) => role.slug === selectedRoleSlug) ?? roles[0] ?? null;

  function closeCreateForm() {
    setIsCreateOpen(false);
    setCreateRoleForm(EMPTY_CREATE_ROLE_FORM);
  }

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
          closeCreateForm();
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

  const newRoleButton = (
    <button
      aria-label={isPhone ? "New role" : undefined}
      className={`button is-primary ${isPhone ? "psl-button-icon" : "psl-button-head"}`}
      onClick={() => setIsCreateOpen(true)}
      type="button"
      {...readOnlyProps}
    >
      {isPhone ? <Plus aria-hidden="true" size={16} /> : "+ New role"}
    </button>
  );
  const roleList = (
    <RoleList
      hasLoaded={hasLoaded}
      newRoleButton={newRoleButton}
      onDelete={deleteRole}
      onSelect={setSelectedRoleSlug}
      readOnlyProps={readOnlyProps}
      roles={roles}
      selectedRoleSlug={selectedRole?.slug ?? ""}
    />
  );

  return (
    <div className="psl-admin-section-stack">
      {confirmElements}
      {leaveWarning}

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      {canWrite ? null : (
        <DisabledReason id={readOnlyReasonId} reason="You can view roles but not change them." />
      )}

      {isLoading ? (
        <p aria-label="Loading roles and permissions" aria-live="polite" className="psl-admin-status" role="status">
          Loading roles and permissions…
        </p>
      ) : (
        // After a failed load too, so a role can still be created; only a loaded list says it is empty.
        <div className="psl-admin-roles">
          {isPhone && !isCreateOpen ? null : (
            <div className="psl-admin-column">
              {isPhone ? null : roleList}
              {isCreateOpen ? (
                <article className="box psl-season-panel psl-admin-sheet">
                  <div className="psl-season-panel-head">
                    <h3 className="psl-season-panel-title">New role</h3>
                  </div>
                  <form className="psl-admin-form" onSubmit={handleCreateRole}>
                    {(
                      [
                        ["slug", "Role slug", "e.g. scorekeeper"],
                        ["displayName", "Display name", "e.g. Scorekeeper"],
                        ["description", "Description", "e.g. Can help record league operations"]
                      ] as const
                    ).map(([field, label, placeholder]) => (
                      <label className="psl-admin-form-field" key={field}>
                        <span>{label}</span>
                        <input
                          className="input"
                          onChange={(event) =>
                            setCreateRoleForm((current) => ({ ...current, [field]: event.target.value }))
                          }
                          placeholder={placeholder}
                          value={createRoleForm[field]}
                        />
                      </label>
                    ))}
                    <div className="psl-admin-form-actions">
                      <button className="button is-ghost" onClick={closeCreateForm} type="button">
                        Cancel
                      </button>
                      <button className="button is-primary" disabled={isCreatingRole} type="submit" {...readOnlyProps}>
                        {isCreatingRole ? "Creating" : "Create role"}
                      </button>
                    </div>
                  </form>
                </article>
              ) : null}
            </div>
          )}
          {selectedRole === null ? (
            // A phone keeps New role in the detail's head; with no role to show, the list holds it.
            isPhone && !isCreateOpen ? (
              roleList
            ) : hasLoaded ? (
              <article className="box psl-season-panel">
                <p className="psl-season-empty">
                  {roles.length === 0 ? "No roles returned." : "Select or create a role to manage permissions."}
                </p>
              </article>
            ) : null
          ) : (
            <RoleDetail
              grantedOnly={grantedOnly}
              isMutating={isMutating}
              isPhone={isPhone}
              moduleFilter={moduleFilter}
              newRoleButton={newRoleButton}
              onDelete={deleteRole}
              onGrantedOnlyChange={setGrantedOnly}
              onGrantPermission={grantPermission}
              onModuleFilterChange={setModuleFilter}
              onPermissionQueryChange={setPermissionQuery}
              onRevokePermission={revokePermission}
              onSelect={setSelectedRoleSlug}
              permissionQuery={permissionQuery}
              permissions={permissions}
              readOnlyProps={readOnlyProps}
              role={selectedRole}
              roles={roles}
            />
          )}
        </div>
      )}
    </div>
  );
}

function RoleList({
  hasLoaded,
  newRoleButton,
  onDelete,
  onSelect,
  readOnlyProps,
  roles,
  selectedRoleSlug
}: {
  hasLoaded: boolean;
  newRoleButton: ReactNode;
  onDelete: (role: AdminRole) => void;
  onSelect: (slug: string) => void;
  readOnlyProps: ReadOnlyProps;
  roles: AdminRole[];
  selectedRoleSlug: string;
}) {
  return (
    <article className="box psl-season-panel">
      <div className="psl-season-panel-head">
        <h3 className="psl-season-panel-title">Roles</h3>
        {hasLoaded ? <p className="psl-season-panel-note">{countLabel(roles.length, "role")}</p> : null}
        <span className="psl-admin-head-spacer" />
        {newRoleButton}
      </div>
      {roles.length === 0 ? (
        hasLoaded ? <p className="psl-season-empty">No roles returned.</p> : null
      ) : (
        <div className="psl-admin-role-list">
          {roles.map((role) => (
            <div className={`psl-admin-role-card${role.slug === selectedRoleSlug ? " is-active" : ""}`} key={role.id}>
              <button
                aria-current={role.slug === selectedRoleSlug ? "true" : undefined}
                className="psl-admin-role-select"
                onClick={() => onSelect(role.slug)}
                type="button"
              >
                <b>{role.displayName}</b>
                <small>{`${role.slug} · ${countLabel(role.permissions.length, "permission")}`}</small>
                <RoleFlagList role={role} />
              </button>
              {canDeleteRole(role) ? (
                <button
                  aria-label={`Delete ${role.displayName}`}
                  className="psl-admin-role-delete"
                  onClick={() => onDelete(role)}
                  type="button"
                  {...readOnlyProps}
                >
                  <Trash2 aria-hidden="true" size={14} />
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
  grantedOnly,
  isMutating,
  isPhone,
  moduleFilter,
  newRoleButton,
  onDelete,
  onGrantedOnlyChange,
  onGrantPermission,
  onModuleFilterChange,
  onPermissionQueryChange,
  onRevokePermission,
  onSelect,
  permissionQuery,
  permissions,
  readOnlyProps,
  role,
  roles
}: {
  grantedOnly: boolean;
  isMutating: boolean;
  isPhone: boolean;
  moduleFilter: string;
  newRoleButton: ReactNode;
  onDelete: (role: AdminRole) => void;
  onGrantedOnlyChange: (grantedOnly: boolean) => void;
  onGrantPermission: (role: AdminRole, permissionKey: string) => void;
  onModuleFilterChange: (moduleName: string) => void;
  onPermissionQueryChange: (query: string) => void;
  onRevokePermission: (role: AdminRole, permissionKey: string) => void;
  onSelect: (slug: string) => void;
  permissionQuery: string;
  permissions: AdminPermission[];
  readOnlyProps: ReadOnlyProps;
  role: AdminRole;
  roles: AdminRole[];
}) {
  const lockedReasonId = useId();
  const roleIsLocked = role.isProtected || role.isAdminRole || role.deletedAt !== null;
  // Without write access, the section's read-only reason is the one that counts.
  const lockedReason =
    roleIsLocked && !readOnlyProps.disabled
      ? `This role is ${role.deletedAt === null ? "protected" : "deleted"} and can't be changed.`
      : null;
  const held = new Set(role.permissions);
  const modules = useMemo(() => groupPermissionsByModule(permissions), [permissions]);
  const query = permissionQuery.trim().toLowerCase();
  const holdsAny = (modulePermissions: AdminPermission[]) =>
    modulePermissions.some((permission) => held.has(permission.permissionKey));
  // Modules only the Admin role can hold go on one line, unless this role holds one of them.
  const isAdminOnly = (modulePermissions: AdminPermission[]) =>
    modulePermissions.every((permission) => permission.isAdminOnly) && !holdsAny(modulePermissions);
  const isShown = ([moduleName, modulePermissions]: [string, AdminPermission[]]) =>
    (!moduleFilter || moduleName === moduleFilter) &&
    (!grantedOnly || holdsAny(modulePermissions)) &&
    // The module's shown name too ("Website logs" for audit), not only the permissions' own fields.
    (!query ||
      formatModuleName(moduleName).toLowerCase().includes(query) ||
      modulePermissions.some((permission) => permissionMatches(permission, query)));
  const rows = modules.filter((entry) => !isAdminOnly(entry[1]) && isShown(entry));
  // The same filters pick the admin-only line's modules, so a filter that finds one says why it can't be granted.
  const adminOnlyModules = modules.filter((entry) => isAdminOnly(entry[1]) && isShown(entry));
  const roleState = role.deletedAt !== null ? "Deleted" : roleIsLocked ? "Protected" : "Editable";
  const canChange = !roleIsLocked && !readOnlyProps.disabled && !isMutating;
  const boxReason = lockedReason ? lockedReasonId : readOnlyProps["aria-describedby"];

  return (
    <article className="box psl-season-panel psl-admin-role-detail">
      <div className="psl-season-panel-head psl-admin-role-head">
        {isPhone ? (
          <>
            <span className="select psl-admin-role-picker">
              <select aria-label="Role" onChange={(event) => onSelect(event.target.value)} value={role.slug}>
                {roles.map((item) => (
                  <option key={item.slug} value={item.slug}>
                    {`${item.displayName} · ${item.permissions.length}`}
                  </option>
                ))}
              </select>
            </span>
            {canDeleteRole(role) ? (
              <button
                aria-label={`Delete ${role.displayName}`}
                className="button psl-button-icon"
                onClick={() => onDelete(role)}
                type="button"
                {...readOnlyProps}
              >
                <Trash2 aria-hidden="true" size={16} />
              </button>
            ) : null}
            {newRoleButton}
          </>
        ) : (
          <>
            <div>
              <h3 className="psl-season-panel-title">{role.displayName}</h3>
              {role.description ? <p className="psl-admin-role-description">{role.description}</p> : null}
            </div>
            <span className="psl-admin-head-spacer" />
            <span className="psl-season-status is-flat">{`${role.isSystem ? "System" : "Custom"} · ${roleState}`}</span>
          </>
        )}
      </div>
      {lockedReason ? <DisabledReason id={lockedReasonId} reason={lockedReason} /> : null}

      <dl className="psl-stat-strip">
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

      <div className="psl-admin-toolbar">
        <span className="control has-icons-left psl-admin-toolbar-search">
          <input
            aria-label="Search permissions"
            className="input"
            onChange={(event) => onPermissionQueryChange(event.target.value)}
            placeholder="Search permissions"
            type="search"
            value={permissionQuery}
          />
          <span className="icon is-left">
            <Search aria-hidden="true" size={16} />
          </span>
        </span>
        <span className="select psl-admin-module-field">
          <select aria-label="Module" onChange={(event) => onModuleFilterChange(event.target.value)} value={moduleFilter}>
            <option value="">All modules</option>
            {modules.map(([moduleName]) => (
              <option key={moduleName} value={moduleName}>
                {formatModuleName(moduleName)}
              </option>
            ))}
          </select>
        </span>
        <div aria-label="Show permissions" className="psl-season-toggle" role="group">
          {[false, true].map((value) => (
            <button
              aria-pressed={grantedOnly === value}
              className="psl-season-toggle-button"
              key={String(value)}
              onClick={() => onGrantedOnlyChange(value)}
              type="button"
            >
              {value ? "Granted" : "All"}
            </button>
          ))}
        </div>
      </div>

      {/* No modules at all means the permissions never loaded, not that the filters hide them. */}
      {modules.length > 0 && rows.length === 0 && adminOnlyModules.length === 0 ? (
        <p className="psl-season-empty">No permissions match the current filters.</p>
      ) : null}
      {rows.length > 0 || adminOnlyModules.length > 0 ? (
        <table className="psl-admin-grid">
          <thead>
            <tr>
              <th className="is-left">Module</th>
              {GRID_ACTIONS.map((column) => (
                <th key={column.action}>
                  <ShortOnPhones short={column.short}>{column.title}</ShortOnPhones>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([moduleName, modulePermissions]) => (
              <tr key={moduleName}>
                <td className="is-left">
                  <b>{formatModuleName(moduleName)}</b>
                  <small>{moduleName}</small>
                </td>
                {GRID_ACTIONS.map((column) => {
                  const permission = modulePermissions.find((item) => item.action === column.action);
                  const name = `${formatModuleName(moduleName)} ${column.title}`;
                  if (permission && held.has(permission.permissionKey)) {
                    return (
                      <td key={column.action}>
                        <button
                          aria-describedby={boxReason}
                          aria-label={name}
                          aria-pressed="true"
                          className="psl-admin-grid-target"
                          disabled={!canChange || !permission.isAssignable}
                          onClick={() => onRevokePermission(role, permission.permissionKey)}
                          type="button"
                        >
                          <span aria-hidden="true" className="psl-admin-grid-box is-on">
                            ✓
                          </span>
                        </button>
                      </td>
                    );
                  }
                  const source = includedBy(held, moduleName, column.action);
                  if (source) {
                    return (
                      <td key={column.action}>
                        <span aria-label={`${name}: included by ${source}`} className="psl-admin-grid-box is-included" role="img">
                          <span aria-hidden="true">✓</span>
                        </span>
                      </td>
                    );
                  }
                  // The server grants only an assignable, single-action permission that isn't the Admin role's own.
                  if (permission && permission.isAssignable && !permission.isWildcard && !permission.isAdminOnly) {
                    return (
                      <td key={column.action}>
                        <button
                          aria-describedby={boxReason}
                          aria-label={name}
                          aria-pressed="false"
                          className="psl-admin-grid-target"
                          disabled={!canChange}
                          onClick={() => onGrantPermission(role, permission.permissionKey)}
                          type="button"
                        >
                          <span aria-hidden="true" className="psl-admin-grid-box" />
                        </button>
                      </td>
                    );
                  }
                  return (
                    <td key={column.action}>
                      <span aria-label={`${name}: can't be granted`} className="psl-admin-grid-box is-none" role="img">
                        <span aria-hidden="true">—</span>
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
            {adminOnlyModules.length > 0 ? (
              <tr>
                <td className="is-left psl-admin-grid-note" colSpan={4}>
                  <b>Admin only:</b>{" "}
                  {`${adminOnlyModules.map(([moduleName]) => formatModuleName(moduleName)).join(", ")}. Only the Admin role holds these; they can't be granted.`}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      ) : null}
      <div className="psl-season-panel-foot psl-admin-grid-legend" aria-hidden="true">
        <span className="psl-admin-grid-box is-on">✓</span>
        <span>granted</span>
        <span className="psl-admin-grid-box is-included">✓</span>
        <span>included by Write or All</span>
        <span className="psl-admin-grid-box" />
        <span>not granted: click to grant</span>
        <span className="psl-admin-grid-box is-none">—</span>
        <span>can't be granted</span>
      </div>
    </article>
  );
}

function RoleFlagList({ role }: { role: AdminRole }) {
  const flags = [
    role.isAdminRole ? "Admin" : null,
    role.isProtected ? "Protected" : null,
    role.isDefault ? "Default" : null,
    role.isSystem ? "System" : null,
    role.deletedAt ? "Deleted" : null
  ].filter((flag): flag is string => flag !== null);
  return (
    <span className="psl-admin-chips">
      {(flags.length > 0 ? flags : ["Custom"]).map((flag) => (
        <span className={`psl-admin-chip is-small${flag === "Admin" ? " is-admin" : ""}`} key={flag}>
          {flag}
        </span>
      ))}
    </span>
  );
}

// What includes a box the role doesn't hold itself: a module's wildcard (All) includes Read and Write, and Write
// includes Read, as the server counts them.
function includedBy(held: Set<string>, moduleName: string, action: string): "All" | "Write" | null {
  if (action !== "*" && held.has(`${moduleName}.*`)) {
    return "All";
  }
  return action === "read" && held.has(`${moduleName}.write`) ? "Write" : null;
}

function permissionMatches(permission: AdminPermission, query: string): boolean {
  return [permission.permissionKey, permission.displayName, permission.description ?? "", permission.action, permission.moduleName]
    .join(" ")
    .toLowerCase()
    .includes(query);
}

function groupPermissionsByModule(permissions: AdminPermission[]): Array<[string, AdminPermission[]]> {
  const grouped = new Map<string, AdminPermission[]>();
  for (const permission of permissions) {
    grouped.set(permission.moduleName, [...(grouped.get(permission.moduleName) ?? []), permission]);
  }
  return Array.from(grouped.entries()).sort(([first], [second]) => first.localeCompare(second));
}

function sortedUnique(values: string[]): string[] {
  return Array.from(new Set(values)).sort();
}

function canDeleteRole(role: AdminRole): boolean {
  return !role.isAdminRole && !role.isProtected && !role.isDefault && !role.isSystem && role.deletedAt === null;
}
