import { Plus, Search, Trash2, Users } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";

import {
  deleteAdminAccountInvite,
  grantAdminMemberRole,
  loadAdminRbacRoles,
  loadAllAdminMembers,
  revokeAdminMemberRole,
  sendAdminAccountInvite,
  type AdminMemberSummary,
  type AdminRole
} from "../../api/admin";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { ToastNotification } from "../../components/ToastNotification";

type PermissionAction = "read" | "write";

type PendingMemberRoleAssignment =
  | { member: AdminMemberSummary; roleName: string; roleSlug: string }
  | null;
type PendingMemberRoleRemoval =
  | { member: AdminMemberSummary; roleSlug: string }
  | null;

interface PermissionTreeNode {
  actions: Partial<Record<PermissionAction, string>>;
  label: string;
}

interface PermissionTreeGroup {
  label: string;
  nodes: PermissionTreeNode[];
}

export interface AdminMembersSectionProps {
  formatError: (error: unknown) => string;
}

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

export function AdminMembersSection({ formatError }: AdminMembersSectionProps) {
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
  const [pendingInviteDeletion, setPendingInviteDeletion] = useState<AdminMemberSummary | null>(null);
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
    void Promise.all([loadAllAdminMembers(), loadAdminRbacRoles()])
      .then(([allMembers, roleResponse]) => {
        if (!isMounted) {
          return;
        }
        setMembers(allMembers);
        setRoles(roleResponse.roles);
        setSelectedRoleByUserId(defaultRoleSelections(allMembers));
      })
      .catch((caught) => {
        if (isMounted) {
          setError(formatError(caught));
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
  }, [formatError]);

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
      setError(formatError(caught));
    } finally {
      setIsMutating(false);
    }
  }

  async function searchMembers(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      const allMembers = await loadAllAdminMembers(searchQuery);
      setMembers(allMembers);
      setCurrentMemberPage(1);
      setSelectedRoleByUserId(defaultRoleSelections(allMembers));
    } catch (caught) {
      setError(formatError(caught));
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
      const allMembers = await loadAllAdminMembers(searchQuery);
      setMembers(allMembers);
      setCurrentMemberPage(1);
      setSelectedRoleByUserId(defaultRoleSelections(allMembers));
      setSelectedRoleByUserId((current) => ({ ...current, [pendingRoleAssignment.member.id]: "" }));
      setNotice(`Role assigned to ${pendingRoleAssignment.member.username}.`);
      setPendingRoleAssignment(null);
    } catch (caught) {
      setError(formatError(caught));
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
      const allMembers = await loadAllAdminMembers(searchQuery);
      setMembers(allMembers);
      setCurrentMemberPage(1);
      setSelectedRoleByUserId(defaultRoleSelections(allMembers));
      setNotice(`Role removed from ${pendingRoleRemoval.member.username}.`);
      setPendingRoleRemoval(null);
      queueMicrotask(() => memberDirectoryHeadingRef.current?.focus());
    } catch (caught) {
      setError(formatError(caught));
    } finally {
      setIsMutating(false);
    }
  }

  async function confirmDeleteInvite() {
    if (!pendingInviteDeletion) {
      return;
    }
    setIsMutating(true);
    setNotice(null);
    setError(null);
    try {
      await deleteAdminAccountInvite(pendingInviteDeletion.id);
      const allMembers = await loadAllAdminMembers(searchQuery);
      setMembers(allMembers);
      setSelectedRoleByUserId(defaultRoleSelections(allMembers));
      setNotice("Signup invite deleted.");
      setPendingInviteDeletion(null);
      // The row and its button are gone, so move focus somewhere stable.
      queueMicrotask(() => memberDirectoryHeadingRef.current?.focus());
    } catch (caught) {
      setError(formatError(caught));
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
                    const permissionTree = buildMemberPermissionTree(member);
                    const isPermissionTreeOpen = Boolean(openPermissionTreeByUserId[member.id]);
                    return (
                      <tr key={member.id}>
                        <td>
                          <div className="psl-admin-member-identity">
                            <strong>{member.username}</strong>
                            {/* A pending invite has a random username, so its email is what identifies it. */}
                            <span>{member.inviteEmail ?? (member.displayName || "No display name")}</span>
                            <span className={`psl-admin-status-badge ${member.status === "active" ? "is-success" : "is-warning"}`}>
                              {formatStatusLabel(member.status)}
                            </span>
                            {member.pendingInvite ? (
                              <button
                                aria-label={`Delete signup invite for ${member.inviteEmail ?? member.username}`}
                                className="button is-small is-danger is-light"
                                disabled={isMutating}
                                onClick={() => setPendingInviteDeletion(member)}
                                type="button"
                              >
                                <Trash2 aria-hidden="true" size={14} />
                                <span>Delete invite</span>
                              </button>
                            ) : null}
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
      <InviteDeletionDialog
        isMutating={isMutating}
        member={pendingInviteDeletion}
        onCancel={() => setPendingInviteDeletion(null)}
        onConfirm={() => void confirmDeleteInvite()}
      />
    </div>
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


function InviteDeletionDialog({
  isMutating,
  member,
  onCancel,
  onConfirm
}: {
  isMutating: boolean;
  member: AdminMemberSummary | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!member) {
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
            <span>{isMutating ? "Deleting" : "Delete invite"}</span>
          </button>
        </>
      }
      closeAriaLabel="Close signup invite deletion confirmation"
      headingId="admin-invite-deletion-heading"
      isOpen
      isPending={isMutating}
      onClose={onCancel}
      title="Delete signup invite"
    >
      <p>Delete the signup invite for {member.inviteEmail ?? member.username}?</p>
      <p>The invite link stops working. You can send a new invite to the same email later.</p>
    </ConfirmationDialog>
  );
}

export function buildMemberPermissionTree(
  member: Pick<AdminMemberSummary, "effectivePermissions">
): PermissionTreeGroup[] {
  const groupsByLabel = new Map<string, Map<string, PermissionTreeNode>>();

  sortedUnique(member.effectivePermissions).forEach((permission) => {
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

export function formatStatusLabel(value: string): string {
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

function sortedUnique(values: string[]): string[] {
  return Array.from(new Set(values)).sort();
}
