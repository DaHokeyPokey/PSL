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
import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useParams } from "react-router-dom";

import {
  AdminAuditLog,
  AdminAuditOutcome,
  AdminHealthSummary,
  AdminMemberSummary,
  AdminPermission,
  AdminRole,
  createAdminRbacRole,
  deleteAdminRbacRole,
  grantAdminMemberRole,
  grantAdminRbacRolePermission,
  listAdminAuditLogs,
  listAdminMembers,
  loadAdminHealth,
  loadAdminRbacPermissions,
  loadAdminRbacRoles,
  revokeAdminMemberRole,
  revokeAdminRbacRolePermission,
  sendAdminAccountInvite
} from "../../api/admin";
import { ApiClientError } from "../../api/client";
import { useAuthSession } from "../../app/AuthSessionContext";
import { hasPermission } from "../../auth/permissions";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { ToastNotification } from "../../components/ToastNotification";
import { MidseasonImportSection } from "./MidseasonImportSection";
import { AdminSyncPanel } from "./AdminSyncPage";

type AdminSectionId = "users" | "roles-permissions" | "scryfall-sync" | "health" | "audit" | "midseason-import";
type PendingMemberRoleAssignment =
  | { member: AdminMemberSummary; roleName: string; roleSlug: string }
  | null;
type PendingMemberRoleRemoval =
  | { member: AdminMemberSummary; roleSlug: string }
  | null;
type PendingRoleAction =
  | { kind: "delete-role"; role: AdminRole }
  | { kind: "revoke-permission"; permissionKey: string; role: AdminRole }
  | null;

type PermissionAction = "read" | "write";

interface PermissionTreeNode {
  actions: Partial<Record<PermissionAction, string>>;
  label: string;
}

interface PermissionTreeGroup {
  label: string;
  nodes: PermissionTreeNode[];
}

interface AdminSectionConfig {
  adminOnly?: boolean;
  id: AdminSectionId;
  title: string;
  permission: string;
  path: string;
  icon: typeof Users;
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
    title: "Database health",
    permission: "site_health.read",
    path: "/admin/health",
    icon: Activity
  },
  {
    id: "audit",
    title: "Website logs",
    permission: "audit.read",
    path: "/admin/audit",
    icon: ClipboardList
  },
  {
    adminOnly: true,
    id: "midseason-import",
    title: "Midseason import",
    permission: "",
    path: "/admin/midseason-import",
    icon: Database
  }
];

const EMPTY_CREATE_ROLE_FORM: CreateRoleFormState = {
  description: "",
  displayName: "",
  slug: ""
};

const MEMBERS_PER_PAGE = 10;

const PERMISSION_MODULE_DISPLAY: Record<string, { group: string; label: string }> = {
  audit: { group: "Admin", label: "Website logs" },
  matches: { group: "Season", label: "Matches" },
  playoffs: { group: "Season", label: "Playoffs" },
  profile_decks: { group: "Profile", label: "Decks" },
  profile_vault: { group: "Vault", label: "Profile vault" },
  results: { group: "Season", label: "Results" },
  role_management: { group: "Admin", label: "Roles" },
  schedule: { group: "Season", label: "Schedule" },
  scryfall_sync: { group: "Admin", label: "Scryfall sync" },
  season_decks: { group: "Season", label: "Season decks" },
  season_invites: { group: "Commissioner", label: "Invites" },
  season_lifecycle: { group: "Commissioner", label: "Lifecycle" },
  season_overview: { group: "Season", label: "Overview" },
  season_settings: { group: "Commissioner", label: "Settings" },
  season_vault: { group: "Vault", label: "Season vault" },
  site_health: { group: "Admin", label: "Database health" },
  standings: { group: "Season", label: "Standings" },
  user_dashboard: { group: "Profile", label: "Dashboard" },
  user_management: { group: "Admin", label: "Members" }
};

const PERMISSION_GROUP_ORDER = ["Admin", "Commissioner", "Profile", "Season", "Vault", "History"];

export function AdminPortalPage() {
  const { section } = useParams();
  const session = useAuthSession();
  const permissions = session.status === "authenticated" ? session.user.permissions : [];
  const isAdmin = session.status === "authenticated" && session.user.roles.includes("admin");
  const activeSection = resolveActiveSection(section, permissions, isAdmin);
  const canViewActiveSection =
    session.status === "authenticated" && canAccessAdminSection(permissions, activeSection, isAdmin);
  const ActiveSectionIcon = activeSection.icon;

  return (
    <section className="section psl-page-section psl-admin-page">
      <div className="psl-admin-workspace">
        <nav className="psl-admin-sidebar" aria-label="Admin portal sections">
          <div className="psl-admin-sidebar-title">
            <p className="heading">Admin</p>
            <p className="title is-5">{activeSection.title}</p>
          </div>
          {ADMIN_SECTIONS.map((item) => (
            <AdminSectionNavItem
              active={item.id === activeSection.id}
              canView={canAccessAdminSection(permissions, item, isAdmin)}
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
    case "midseason-import":
      return <MidseasonImportSection />;
  }
}

function UsersSection() {
  const [members, setMembers] = useState<AdminMemberSummary[]>([]);
  const [roles, setRoles] = useState<AdminRole[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedRoleByUserId, setSelectedRoleByUserId] = useState<Record<string, string>>({});
  const [openPermissionTreeByUserId, setOpenPermissionTreeByUserId] = useState<Record<string, boolean>>({});
  const [currentMemberPage, setCurrentMemberPage] = useState(1);
  const [isLoading, setIsLoading] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [pendingRoleAssignment, setPendingRoleAssignment] = useState<PendingMemberRoleAssignment>(null);
  const [pendingRoleRemoval, setPendingRoleRemoval] = useState<PendingMemberRoleRemoval>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const memberDirectoryHeadingRef = useRef<HTMLHeadingElement>(null);

  const assignableRoles = useMemo(() => roles.filter(canAssignRole), [roles]);
  const totalMemberPages = Math.max(1, Math.ceil(members.length / MEMBERS_PER_PAGE));
  const visibleMembers = useMemo(() => {
    const startIndex = (currentMemberPage - 1) * MEMBERS_PER_PAGE;
    return members.slice(startIndex, startIndex + MEMBERS_PER_PAGE);
  }, [currentMemberPage, members]);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void Promise.all([listAdminMembers(), loadAdminRbacRoles()])
      .then(([memberResponse, roleResponse]) => {
        if (!isMounted) {
          return;
        }
        setMembers(memberResponse.items);
        setRoles(roleResponse.roles);
        setSelectedRoleByUserId(defaultRoleSelections(memberResponse.items));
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

  useEffect(() => {
    setCurrentMemberPage((current) => Math.min(current, totalMemberPages));
  }, [totalMemberPages]);

  async function sendInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedEmail = inviteEmail.trim();
    if (!normalizedEmail) {
      setError("Enter an email address before sending an invite.");
      return;
    }
    setIsMutating(true);
    setNotice(null);
    setError(null);
    try {
      const response = await sendAdminAccountInvite(normalizedEmail);
      setInviteEmail("");
      setNotice(`Signup invite sent to ${response.email}.`);
    } catch (caught) {
      setError(safeAdminPortalError(caught));
    } finally {
      setIsMutating(false);
    }
  }

  async function searchMembers(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      const response = await listAdminMembers({ query: searchQuery });
      setMembers(response.items);
      setCurrentMemberPage(1);
      setSelectedRoleByUserId(defaultRoleSelections(response.items));
    } catch (caught) {
      setError(safeAdminPortalError(caught));
    } finally {
      setIsLoading(false);
    }
  }

  function assignRole(member: AdminMemberSummary) {
    const roleSlug = selectedRoleByUserId[member.id] || "";
    const role = assignableRoles.find((item) => item.slug === roleSlug) ?? null;
    if (!role) {
      setError("Select a role before assigning access.");
      return;
    }
    setNotice(null);
    setError(null);
    setPendingRoleAssignment({ member, roleName: role.displayName, roleSlug: role.slug });
  }

  async function confirmAssignRole() {
    if (!pendingRoleAssignment) {
      return;
    }
    setIsMutating(true);
    setNotice(null);
    setError(null);
    try {
      await grantAdminMemberRole(
        pendingRoleAssignment.member.id,
        pendingRoleAssignment.roleSlug
      );
      const response = await listAdminMembers({ query: searchQuery });
      setMembers(response.items);
      setCurrentMemberPage(1);
      setSelectedRoleByUserId(defaultRoleSelections(response.items));
      setSelectedRoleByUserId((current) => ({ ...current, [pendingRoleAssignment.member.id]: "" }));
      setNotice(`Role assigned to ${pendingRoleAssignment.member.username}.`);
      setPendingRoleAssignment(null);
    } catch (caught) {
      setError(safeAdminPortalError(caught));
    } finally {
      setIsMutating(false);
    }
  }

  async function confirmRemoveRole() {
    if (!pendingRoleRemoval) {
      return;
    }
    setIsMutating(true);
    setNotice(null);
    setError(null);
    try {
      await revokeAdminMemberRole(pendingRoleRemoval.member.id, pendingRoleRemoval.roleSlug);
      const response = await listAdminMembers({ query: searchQuery });
      setMembers(response.items);
      setCurrentMemberPage(1);
      setSelectedRoleByUserId(defaultRoleSelections(response.items));
      setNotice(`Role removed from ${pendingRoleRemoval.member.username}.`);
      setPendingRoleRemoval(null);
      queueMicrotask(() => memberDirectoryHeadingRef.current?.focus());
    } catch (caught) {
      setError(safeAdminPortalError(caught));
    } finally {
      setIsMutating(false);
    }
  }

  return (
    <div className="psl-admin-section-stack">
      {notice ? (
        <ToastNotification onDismiss={() => setNotice(null)} tone="success">
          {notice}
        </ToastNotification>
      ) : null}
      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      {isLoading ? (
        <p aria-label="Loading Admin members" aria-live="polite" className="psl-admin-status" role="status">
          Loading Admin members…
        </p>
      ) : null}

      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">Invite beta member</h3>
            <p className="subtitle is-6">Send an invite-only signup link that verifies the member email.</p>
          </div>
          <Plus aria-hidden="true" size={22} />
        </div>
        <form className="psl-admin-member-toolbar" onSubmit={sendInvite}>
          <label className="field">
            <span className="label">Invite email</span>
            <span className="control">
              <input
                autoComplete="email"
                className="input"
                onChange={(event) => setInviteEmail(event.target.value)}
                type="email"
                value={inviteEmail}
              />
            </span>
          </label>
          <button className="button psl-vault-action-button" disabled={isMutating} type="submit">
            Send signup invite
          </button>
        </form>
      </article>

      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5" ref={memberDirectoryHeadingRef} tabIndex={-1}>Member directory</h3>
            <p className="subtitle is-6">Review roles and effective access before changing assignments.</p>
          </div>
          <Users aria-hidden="true" size={22} />
        </div>

        <form className="psl-admin-member-toolbar" onSubmit={searchMembers}>
          <label className="field">
            <span className="label">Search members</span>
            <span className="control has-icons-left">
              <input
                className="input"
                onChange={(event) => setSearchQuery(event.target.value)}
                type="search"
                value={searchQuery}
              />
              <span className="icon is-left">
                <Search aria-hidden="true" size={15} />
              </span>
            </span>
          </label>
          <button className="button psl-vault-action-button" disabled={isLoading} type="submit">
            Search members
          </button>
        </form>

        {!isLoading && members.length === 0 ? (
          <p className="psl-admin-empty">No members match the current filters.</p>
        ) : null}
        {members.length > 0 ? (
          <>
            <div className="psl-admin-member-table-wrap">
              <table className="table is-fullwidth psl-admin-member-table">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Roles</th>
                    <th>Effective permissions</th>
                    <th>Assign role</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleMembers.map((member) => {
                    const permissionTree = buildMemberPermissionTree(member, roles);
                    const isPermissionTreeOpen = Boolean(openPermissionTreeByUserId[member.id]);
                    return (
                      <tr key={member.id}>
                        <td>
                          <div className="psl-admin-member-identity">
                            <strong>{member.username}</strong>
                            <span>{member.displayName || "No display name"}</span>
                            <span className={`psl-admin-status-badge ${member.status === "active" ? "is-success" : "is-warning"}`}>
                              {formatStatusLabel(member.status)}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="psl-admin-role-pill-list">
                            {member.roles.map((roleSlug) => (
                              <span className="psl-admin-status-badge" key={roleSlug}>
                                {roleSlug}
                                {canRemoveMemberRole(roleSlug) ? (
                                  <button
                                    aria-label={`Remove ${roleSlug} from ${member.username}`}
                                    disabled={isMutating}
                                    onClick={() => setPendingRoleRemoval({ member, roleSlug })}
                                    type="button"
                                  >
                                    <Trash2 aria-hidden="true" size={12} />
                                  </button>
                                ) : null}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td>
                          <MemberPermissionTree
                            groups={permissionTree}
                            isOpen={isPermissionTreeOpen}
                            onToggle={() =>
                              setOpenPermissionTreeByUserId((current) => ({
                                ...current,
                                [member.id]: !current[member.id]
                              }))
                            }
                          />
                        </td>
                        <td>
                          <div className="psl-admin-member-role-control">
                            <label className="field">
                              <span className="label">Role to assign</span>
                              <span className="select is-fullwidth">
                                <select
                                  onChange={(event) =>
                                    setSelectedRoleByUserId((current) => ({
                                      ...current,
                                      [member.id]: event.target.value
                                    }))
                                  }
                                  value={selectedRoleByUserId[member.id] || ""}
                                >
                                  <option value="">--</option>
                                  {assignableRoles.map((role) => (
                                    <option key={role.slug} value={role.slug}>
                                      {role.displayName}
                                    </option>
                                  ))}
                                </select>
                              </span>
                            </label>
                            <button
                              className="button psl-admin-assign-role-button"
                              disabled={isMutating || !selectedRoleByUserId[member.id]}
                              onClick={() => assignRole(member)}
                              type="button"
                            >
                              Assign Role
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="psl-admin-member-pagination" aria-label="Member table pagination">
              <button
                className="button"
                disabled={currentMemberPage === 1}
                onClick={() => setCurrentMemberPage((current) => Math.max(1, current - 1))}
                type="button"
              >
                Previous
              </button>
              <span>
                Page {currentMemberPage} of {totalMemberPages} · {members.length} members
              </span>
              <button
                className="button"
                disabled={currentMemberPage === totalMemberPages}
                onClick={() => setCurrentMemberPage((current) => Math.min(totalMemberPages, current + 1))}
                type="button"
              >
                Next
              </button>
            </div>
          </>
        ) : null}
      </article>
      <MemberRoleAssignmentDialog
        action={pendingRoleAssignment}
        isMutating={isMutating}
        onCancel={() => setPendingRoleAssignment(null)}
        onConfirm={() => void confirmAssignRole()}
      />
      <MemberRoleRemovalDialog
        action={pendingRoleRemoval}
        isMutating={isMutating}
        onCancel={() => setPendingRoleRemoval(null)}
        onConfirm={() => void confirmRemoveRole()}
      />
    </div>
  );
}

function RolesPermissionsSection() {
  const [roles, setRoles] = useState<AdminRole[]>([]);
  const [permissions, setPermissions] = useState<AdminPermission[]>([]);
  const [selectedRoleSlug, setSelectedRoleSlug] = useState("");
  const [permissionQuery, setPermissionQuery] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [createRoleForm, setCreateRoleForm] = useState<CreateRoleFormState>(
    EMPTY_CREATE_ROLE_FORM
  );
  const [isCreatingRole, setIsCreatingRole] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingRoleAction>(null);
  const [notice, setNotice] = useState<string | null>(null);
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

  async function handleCreateRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!createRoleForm.slug.trim() || !createRoleForm.displayName.trim()) {
      setError("Role slug and display name are required.");
      return;
    }

    setIsCreatingRole(true);
    setError(null);
    setNotice(null);
    try {
      const role = await createAdminRbacRole({
        description: createRoleForm.description,
        displayName: createRoleForm.displayName,
        slug: createRoleForm.slug
      });
      setRoles((current) => [role, ...current.filter((item) => item.slug !== role.slug)]);
      setSelectedRoleSlug(role.slug);
      setCreateRoleForm(EMPTY_CREATE_ROLE_FORM);
      setNotice(`Role ${role.displayName} created.`);
    } catch (caught) {
      setError(safeAdminPortalError(caught));
    } finally {
      setIsCreatingRole(false);
    }
  }

  async function grantPermission(role: AdminRole, permissionKey: string) {
    setIsMutating(true);
    setError(null);
    setNotice(null);
    try {
      await grantAdminRbacRolePermission(role.slug, permissionKey);
      setRoles((current) =>
        current.map((item) =>
          item.slug === role.slug
            ? { ...item, permissions: sortedUnique([...item.permissions, permissionKey]) }
            : item
        )
      );
      setNotice(`${permissionKey} granted to ${role.displayName}.`);
    } catch (caught) {
      setError(safeAdminPortalError(caught));
    } finally {
      setIsMutating(false);
    }
  }

  async function confirmPendingAction() {
    if (pendingAction === null) {
      return;
    }

    setIsMutating(true);
    setError(null);
    setNotice(null);
    try {
      if (pendingAction.kind === "delete-role") {
        await deleteAdminRbacRole(pendingAction.role.slug);
        setRoles((current) => current.filter((role) => role.slug !== pendingAction.role.slug));
        setSelectedRoleSlug((current) =>
          current === pendingAction.role.slug
            ? roles.find((role) => role.slug !== pendingAction.role.slug)?.slug ?? ""
            : current
        );
        setNotice(`Role ${pendingAction.role.displayName} deleted.`);
      } else {
        await revokeAdminRbacRolePermission(
          pendingAction.role.slug,
          pendingAction.permissionKey
        );
        setRoles((current) =>
          current.map((role) =>
            role.slug === pendingAction.role.slug
              ? {
                  ...role,
                  permissions: role.permissions.filter(
                    (permissionKey) => permissionKey !== pendingAction.permissionKey
                  )
                }
              : role
          )
        );
        setNotice(`${pendingAction.permissionKey} removed from ${pendingAction.role.displayName}.`);
      }
      setPendingAction(null);
    } catch (caught) {
      setError(safeAdminPortalError(caught));
    } finally {
      setIsMutating(false);
    }
  }

  return (
    <div className="psl-admin-section-stack">
      {notice ? (
        <ToastNotification onDismiss={() => setNotice(null)} tone="success">
          {notice}
        </ToastNotification>
      ) : null}

      {error ? <div className="notification is-warning is-light">{error}</div> : null}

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
              />
            </span>
          </label>
          <button className="button is-primary" disabled={isCreatingRole} type="submit">
            <Plus aria-hidden="true" size={16} />
            <span>{isCreatingRole ? "Creating" : "Create role"}</span>
          </button>
        </form>
      </article>

      {isLoading ? (
        <p aria-label="Loading roles and permissions" aria-live="polite" className="psl-admin-status" role="status">
          Loading roles and permissions…
        </p>
      ) : (
      <div className="psl-admin-rbac-workbench">
        <RoleList
          onDelete={(role) => setPendingAction({ kind: "delete-role", role })}
          onSelect={setSelectedRoleSlug}
          roles={roles}
          selectedRoleSlug={selectedRole?.slug ?? ""}
        />
        <RoleDetail
          groupedPermissions={groupedPermissions}
          isMutating={isMutating}
          moduleFilter={moduleFilter}
          modules={modules}
          onGrantPermission={(role, permissionKey) => void grantPermission(role, permissionKey)}
          onModuleFilterChange={setModuleFilter}
          onPermissionQueryChange={setPermissionQuery}
          onRevokePermission={(role, permissionKey) =>
            setPendingAction({ kind: "revoke-permission", permissionKey, role })
          }
          permissionQuery={permissionQuery}
          role={selectedRole}
        />
      </div>
      )}

      <RoleActionDialog
        action={pendingAction}
        isMutating={isMutating}
        onCancel={() => setPendingAction(null)}
        onConfirm={() => void confirmPendingAction()}
      />
    </div>
  );
}

function RoleList({
  onDelete,
  onSelect,
  roles,
  selectedRoleSlug
}: {
  onDelete: (role: AdminRole) => void;
  onSelect: (slug: string) => void;
  roles: AdminRole[];
  selectedRoleSlug: string;
}) {
  return (
    <article className="psl-admin-panel psl-admin-role-list-panel">
      <div className="psl-admin-panel-header">
        <div>
          <h3 className="title is-5">Roles</h3>
          <p className="subtitle is-6">{roles.length} roles</p>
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
  role: AdminRole | null;
}) {
  if (role === null) {
    return (
      <article className="psl-admin-panel">
        <p className="psl-admin-empty">Select or create a role to manage permissions.</p>
      </article>
    );
  }

  const roleIsLocked = role.isProtected || role.isAdminRole || role.deletedAt !== null;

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
            Protected
          </span>
        ) : (
          <span className="psl-admin-status-badge is-success">Editable</span>
        )}
      </div>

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
          <dd>{role.isAdminRole ? "Admin" : role.isDefault ? "Default" : "Custom"}</dd>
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
        {groupedPermissions.length === 0 ? (
          <p className="psl-admin-empty">No permissions match the current filters.</p>
        ) : null}
        {groupedPermissions.map(([moduleName, modulePermissions]) => (
          <section className="psl-admin-permission-module" key={moduleName}>
            <div className="psl-admin-permission-module-heading">
              <h4>{formatModuleName(moduleName)}</h4>
              <span>{modulePermissions.length} permissions</span>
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
                          className="button psl-vault-action-button"
                          disabled={!canChange || isMutating}
                          onClick={() => onRevokePermission(role, permission.permissionKey)}
                          type="button"
                        >
                          Remove
                        </button>
                      ) : (
                        <button
                          className="button psl-vault-action-button"
                          disabled={!canChange || isMutating}
                          onClick={() => onGrantPermission(role, permission.permissionKey)}
                          type="button"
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

  return (
    <div className="psl-admin-section-stack">
      {error ? <div className="notification is-warning is-light">{error}</div> : null}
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

        {health ? (
          <div className="psl-admin-health-grid">
            <HealthMetric label="Overall status" value={formatStatusLabel(health.overallStatus)} tone={health.overallStatus} />
            <HealthMetric label="Database" value={formatStatusLabel(health.databaseStatus)} tone={health.databaseStatus} />
            <HealthMetric label="Connection" value={formatStatusLabel(health.connectionStatus)} tone={health.connectionStatus} />
            <HealthMetric label="Recent errors" value={`${health.recentErrorCount} errors`} tone={health.recentErrorCount > 0 ? "degraded" : "healthy"} />
            <HealthMetric label="Recent warnings" value={`${health.recentWarningCount} warning${health.recentWarningCount === 1 ? "" : "s"}`} tone={health.recentWarningCount > 0 ? "degraded" : "healthy"} />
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
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadAuditLogs();
  }, []);

  async function loadAuditLogs(requestedQuery = searchQuery, requestedOutcome = outcome) {
    setIsLoading(true);
    setError(null);
    try {
      const response = await listAdminAuditLogs({
        outcome: requestedOutcome,
        query: requestedQuery
      });
      setAuditLogs(response.items);
    } catch (caught) {
      setError(safeAdminPortalError(caught));
    } finally {
      setIsLoading(false);
    }
  }

  function filterLogs(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void loadAuditLogs();
  }

  return (
    <div className="psl-admin-section-stack">
      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      {isLoading ? (
        <p aria-live="polite" className="psl-admin-status" role="status">Loading website logs…</p>
      ) : null}
      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">Log feed</h3>
            <p className="subtitle is-6">Search safe audit entries for operational debugging.</p>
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
          <button className="button psl-vault-action-button" disabled={isLoading} type="submit">
            Filter logs
          </button>
        </form>

        {!isLoading && auditLogs.length === 0 ? (
          <p className="psl-admin-empty">No log entries match the current filters.</p>
        ) : null}
        <div className="psl-admin-audit-list">
          {auditLogs.map((auditLog) => (
            <div className="psl-admin-audit-row" key={auditLog.id}>
              <div>
                <strong>{auditLog.action}</strong>
                <span>{auditLog.createdAt}</span>
              </div>
              <span className={`psl-admin-status-badge ${auditLog.outcome === "succeeded" ? "is-success" : "is-warning"}`}>
                {auditLog.outcome}
              </span>
              <div className="psl-admin-audit-metadata">
                {Object.entries(auditLog.metadata).map(([key, value]) => (
                  <span key={key}>{`${JSON.stringify(key)}: ${JSON.stringify(value)}`}</span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </article>
    </div>
  );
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

function MemberPermissionTree({
  groups,
  isOpen,
  onToggle
}: {
  groups: PermissionTreeGroup[];
  isOpen: boolean;
  onToggle: () => void;
}) {
  const visibleGroups = groups.filter((group) => group.nodes.length > 0);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [collapsedNodes, setCollapsedNodes] = useState<Record<string, boolean>>({});
  if (visibleGroups.length === 0) {
    return <p className="psl-admin-empty">No effective permissions.</p>;
  }

  return (
    <div className="psl-admin-permission-tree-shell">
      <div className="psl-admin-permission-tree-summary">
        {visibleGroups.map((group) => (
          <span key={group.label}>{group.label}</span>
        ))}
      </div>
      <button
        aria-expanded={isOpen}
        aria-label="Show permission tree"
        className="button psl-admin-permission-tree-toggle"
        onClick={onToggle}
        type="button"
      >
        {isOpen ? "-" : "+"}
      </button>
      {isOpen ? (
        <div className="psl-admin-permission-tree-menu">
          {visibleGroups.map((group) => {
            const groupChecked = group.nodes.every((node) => node.actions.read && node.actions.write);
            const groupCollapsed = Boolean(collapsedGroups[group.label]);
            return (
              <div className="psl-admin-permission-tree-group" key={group.label}>
                <div className="psl-admin-permission-tree-row psl-admin-permission-tree-row-main">
                  <button
                    aria-expanded={!groupCollapsed}
                    aria-label={`${groupCollapsed ? "Expand" : "Collapse"} ${group.label}`}
                    className="psl-admin-permission-tree-expander"
                    onClick={() =>
                      setCollapsedGroups((current) => ({
                        ...current,
                        [group.label]: !current[group.label]
                      }))
                    }
                    type="button"
                  >
                    {groupCollapsed ? "+" : "-"}
                  </button>
                  <label>
                    <input checked={groupChecked} readOnly type="checkbox" />
                    <strong>{group.label}</strong>
                  </label>
                </div>
                {!groupCollapsed ? (
                  <div className="psl-admin-permission-tree-children">
                    {group.nodes.map((node) => {
                      const nodeChecked = Boolean(node.actions.read && node.actions.write);
                      const nodeKey = `${group.label}-${node.label}`;
                      const nodeCollapsed = Boolean(collapsedNodes[nodeKey]);
                      return (
                        <div className="psl-admin-permission-tree-node" key={nodeKey}>
                          <div className="psl-admin-permission-tree-row psl-admin-permission-tree-row-sub">
                            <button
                              aria-expanded={!nodeCollapsed}
                              aria-label={`${nodeCollapsed ? "Expand" : "Collapse"} ${node.label}`}
                              className="psl-admin-permission-tree-expander"
                              onClick={() =>
                                setCollapsedNodes((current) => ({
                                  ...current,
                                  [nodeKey]: !current[nodeKey]
                                }))
                              }
                              type="button"
                            >
                              {nodeCollapsed ? "+" : "-"}
                            </button>
                            <label>
                              <input checked={nodeChecked} readOnly type="checkbox" />
                              <span>{node.label}</span>
                            </label>
                          </div>
                          {!nodeCollapsed ? (
                            <div className="psl-admin-permission-tree-actions">
                              <label>
                                <input checked={Boolean(node.actions.read)} readOnly type="checkbox" />
                                <span>Read</span>
                              </label>
                              <label>
                                <input checked={Boolean(node.actions.write)} readOnly type="checkbox" />
                                <span>Write</span>
                              </label>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function MemberRoleAssignmentDialog({
  action,
  isMutating,
  onCancel,
  onConfirm
}: {
  action: PendingMemberRoleAssignment;
  isMutating: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!action) {
    return null;
  }

  return (
    <ConfirmationDialog
      actions={
        <>
          <button className="button" disabled={isMutating} onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="button psl-admin-assign-role-button" disabled={isMutating} onClick={onConfirm} type="button">
            <span>{isMutating ? "Assigning" : "Confirm assignment"}</span>
          </button>
        </>
      }
      closeAriaLabel="Close role assignment confirmation"
      headingId="admin-member-role-confirmation-heading"
      isOpen={action !== null}
      isPending={isMutating}
      onClose={onCancel}
      title="Assign member role"
    >
      <p>
        Assign {action.roleName} to {action.member.username}?
      </p>
      <p>This may immediately change which Admin or Commissioner surfaces this member can access.</p>
    </ConfirmationDialog>
  );
}

function MemberRoleRemovalDialog({
  action,
  isMutating,
  onCancel,
  onConfirm
}: {
  action: PendingMemberRoleRemoval;
  isMutating: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!action) {
    return null;
  }

  return (
    <ConfirmationDialog
      actions={
        <>
          <button className="button" disabled={isMutating} onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="button is-danger" disabled={isMutating} onClick={onConfirm} type="button">
            <Trash2 aria-hidden="true" size={16} />
            <span>{isMutating ? "Removing" : "Remove role"}</span>
          </button>
        </>
      }
      closeAriaLabel="Close role removal confirmation"
      headingId="admin-member-role-removal-heading"
      isOpen={action !== null}
      isPending={isMutating}
      onClose={onCancel}
      title="Remove member role"
    >
      <p>Remove {action.roleSlug} from {action.member.username}?</p>
      <p>Their access may change immediately.</p>
    </ConfirmationDialog>
  );
}

function RoleActionDialog({
  action,
  isMutating,
  onCancel,
  onConfirm
}: {
  action: PendingRoleAction;
  isMutating: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (action === null) {
    return null;
  }

  const isDelete = action.kind === "delete-role";
  const title = isDelete ? `Delete ${action.role.displayName}` : "Remove role permission";

  return (
    <ConfirmationDialog
      actions={
        <>
          <button className="button" disabled={isMutating} onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="button is-danger" disabled={isMutating} onClick={onConfirm} type="button">
            <Trash2 aria-hidden="true" size={16} />
            <span>{isMutating ? "Working" : isDelete ? "Delete role" : "Remove permission"}</span>
          </button>
        </>
      }
      closeAriaLabel="Close Admin confirmation"
      headingId="admin-rbac-confirmation-heading"
      isOpen={action !== null}
      isPending={isMutating}
      onClose={onCancel}
      title={title}
    >
      {isDelete ? (
        <>
          <p>Delete the custom role {action.role.displayName}?</p>
          <p>This removes the role from future assignment and is recorded by the backend audit flow.</p>
        </>
      ) : (
        <>
          <p>
            Remove {action.permissionKey} from {action.role.displayName}?
          </p>
          <p>Members with this role may immediately lose access tied to that permission.</p>
        </>
      )}
    </ConfirmationDialog>
  );
}

function canAccessAdminSection(
  permissions: readonly string[],
  section: AdminSectionConfig,
  isAdmin: boolean
): boolean {
  return isAdmin || (!section.adminOnly && hasPermission(permissions, section.permission));
}

function resolveActiveSection(
  section: string | undefined,
  permissions: readonly string[],
  isAdmin: boolean
): AdminSectionConfig {
  const explicitSection = ADMIN_SECTIONS.find((item) => item.id === section);
  if (explicitSection) {
    return explicitSection;
  }

  return (
    ADMIN_SECTIONS.find((item) => canAccessAdminSection(permissions, item, isAdmin)) ??
    ADMIN_SECTIONS[0]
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

function buildMemberPermissionTree(member: AdminMemberSummary, roleCatalog: AdminRole[]): PermissionTreeGroup[] {
  void roleCatalog;
  const permissions = member.effectivePermissions;
  const groupsByLabel = new Map<string, Map<string, PermissionTreeNode>>();

  sortedUnique(permissions).forEach((permission) => {
    const [moduleName, action] = permission.split(".");
    if (!moduleName || (action !== "read" && action !== "write" && action !== "*")) {
      return;
    }
    const display = PERMISSION_MODULE_DISPLAY[moduleName] ?? {
      group: "Admin",
      label: formatModuleName(moduleName)
    };
    const groupNodes = groupsByLabel.get(display.group) ?? new Map<string, PermissionTreeNode>();
    const node = groupNodes.get(display.label) ?? { actions: {}, label: display.label };
    if (action === "*") {
      node.actions.read = permission;
      node.actions.write = permission;
    } else {
      node.actions[action] = permission;
    }
    groupNodes.set(display.label, node);
    groupsByLabel.set(display.group, groupNodes);
  });

  return PERMISSION_GROUP_ORDER.map((label) => ({
    label,
    nodes: Array.from(groupsByLabel.get(label)?.values() ?? []).sort((first, second) =>
      first.label.localeCompare(second.label)
    )
  }));
}

function defaultRoleSelections(members: AdminMemberSummary[]): Record<string, string> {
  return Object.fromEntries(members.map((member) => [member.id, ""]));
}

function canAssignRole(role: AdminRole): boolean {
  return (
    !role.isAdminRole &&
    !role.isProtected &&
    role.slug !== "admin" &&
    role.slug !== "member" &&
    role.deletedAt === null
  );
}

function canRemoveMemberRole(roleSlug: string): boolean {
  return roleSlug !== "admin" && roleSlug !== "member";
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
