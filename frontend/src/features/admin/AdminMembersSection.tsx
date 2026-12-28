import { Plus, Search, Trash2, Users } from "lucide-react";
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";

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
import { countLabel } from "../../app/formatCount";
import { DisabledReason } from "../../components/DisabledReason";
import { useConfirmAction } from "../../components/useConfirmAction";
import { safeSeasonError } from "../seasons/seasonErrors";

type PermissionAction = "read" | "write";

interface PermissionTreeNode {
  actions: Partial<Record<PermissionAction, string>>;
  label: string;
  // Set when the module is split by action across groups (PERMISSION_ACTION_DISPLAY): the node covers only this action.
  onlyAction?: PermissionAction;
}

interface PermissionTreeGroup {
  label: string;
  nodes: PermissionTreeNode[];
}

export interface AdminMembersSectionProps {
  canWrite: boolean;
}

export const ADMIN_LOAD_ERROR = "We could not load Admin portal data.";
const ROLE_CHANGE_ERROR = "We could not save this role change. Try again.";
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
// Per-action overrides of PERMISSION_MODULE_DISPLAY: every member reads their own season invites,
// only sending them is a commissioner power (#689).
const PERMISSION_ACTION_DISPLAY: Record<string, { group: string; label: string }> = {
  "season_invites.read": { group: "Season", label: "Invites" }
};
const PERMISSION_GROUP_ORDER = ["Admin", "Commissioner", "Profile", "Season", "Vault", "History"];

export function AdminMembersSection({ canWrite }: AdminMembersSectionProps) {
  const readOnlyReasonId = useId();
  // Spread after a control's own disabled.
  const readOnlyProps = canWrite ? {} : { "aria-describedby": readOnlyReasonId, disabled: true };
  const [members, setMembers] = useState<AdminMemberSummary[]>([]);
  const [roles, setRoles] = useState<AdminRole[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedRoleByUserId, setSelectedRoleByUserId] = useState<Record<string, string>>({});
  const [openPermissionTreeByUserId, setOpenPermissionTreeByUserId] = useState<Record<string, boolean>>({});
  const [currentMemberPage, setCurrentMemberPage] = useState(1);
  const [isLoading, setIsLoading] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();
  // Only a failed load's error hides the empty text, not a line about what the admin entered.
  const [error, setError] = useState<{ from: "form" | "load"; message: string } | null>(null);
  // What an empty list says. Null while a list loads and after a failed load, even once its error is gone.
  const [emptyText, setEmptyText] = useState<string | null>(null);
  const memberDirectoryHeadingRef = useRef<HTMLHeadingElement>(null);
  // The search whose results are listed. A ref, because it can change while a confirm step is open.
  const listedSearchRef = useRef("");
  const runningSearchRef = useRef<Promise<void> | null>(null);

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
        setEmptyText("No members yet.");
      })
      .catch((caught) => {
        if (isMounted) {
          setError({ from: "load", message: safeSeasonError(caught, ADMIN_LOAD_ERROR) });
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

  function sendInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite) {
      return;
    }
    const normalizedEmail = inviteEmail.trim();
    if (!normalizedEmail) {
      setError({ from: "form", message: "Enter an email address before sending an invite." });
      return;
    }
    setError(null);
    confirmAction({
      confirmLabel: "Send invite",
      message: `Send a signup invite to ${normalizedEmail}?`,
      run: () =>
        mutate(
          "We could not send this signup invite. Try again.",
          () => sendAdminAccountInvite(normalizedEmail),
          (response) => {
            setInviteEmail("");
            return `Signup invite sent to ${response.email}.`;
          }
        ),
      title: "Send signup invite"
    });
  }

  async function searchMembers(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      await listMembers(searchQuery);
      setCurrentMemberPage(1);
    } catch (caught) {
      setError({ from: "load", message: safeSeasonError(caught, ADMIN_LOAD_ERROR) });
    } finally {
      setIsLoading(false);
    }
  }

  async function listMembers(search: string) {
    setEmptyText(null);
    const allMembers = await loadAllAdminMembers(search);
    listedSearchRef.current = search;
    setMembers(allMembers);
    setSelectedRoleByUserId(defaultRoleSelections(allMembers));
    setEmptyText(search.trim() ? "No members match this search." : "No members yet.");
  }

  async function reloadMembers() {
    // A search still running decides what is listed. It handles its own error, so this never throws.
    await runningSearchRef.current;
    await listMembers(listedSearchRef.current);
  }

  // Runs a confirmed change; a failure stays in the confirm step with the safe error. `changeError` is only for the
  // change itself: once it is saved, what can still fail is the reload in `finish`.
  async function mutate<T>(
    changeError: string,
    change: () => Promise<T>,
    finish: (result: T) => Promise<string> | string
  ): Promise<string> {
    setIsMutating(true);
    setError(null);
    let fallback = changeError;
    try {
      const result = await change();
      fallback = ADMIN_LOAD_ERROR;
      return await finish(result);
    } catch (caught) {
      throw new Error(safeSeasonError(caught, fallback));
    } finally {
      setIsMutating(false);
    }
  }

  function assignRole(member: AdminMemberSummary) {
    const roleSlug = selectedRoleByUserId[member.id] || "";
    const role = assignableRoles.find((item) => item.slug === roleSlug) ?? null;
    if (!role) {
      setError({ from: "form", message: "Select a role before assigning access." });
      return;
    }
    setError(null);
    confirmAction({
      confirmLabel: "Assign role",
      message: `Assign ${role.displayName} to ${member.username}? This may immediately change which Admin or Commissioner surfaces this member can access.`,
      run: () =>
        mutate(ROLE_CHANGE_ERROR, () => grantAdminMemberRole(member.id, role.slug), async () => {
          await reloadMembers();
          return `Role assigned to ${member.username}.`;
        }),
      title: "Assign member role"
    });
  }

  function removeRole(member: AdminMemberSummary, roleSlug: string) {
    setError(null);
    confirmAction({
      confirmLabel: "Remove role",
      danger: true,
      message: `Remove ${roleSlug} from ${member.username}? Their access may change immediately.`,
      run: () =>
        mutate(ROLE_CHANGE_ERROR, () => revokeAdminMemberRole(member.id, roleSlug), async () => {
          await reloadMembers();
          queueMicrotask(() => memberDirectoryHeadingRef.current?.focus());
          return `Role removed from ${member.username}.`;
        }),
      title: "Remove member role"
    });
  }

  function deleteInvite(member: AdminMemberSummary) {
    setError(null);
    confirmAction({
      confirmLabel: "Delete invite",
      danger: true,
      message: `Delete the signup invite for ${member.inviteEmail ?? member.username}? The invite link stops working. You can send a new invite to the same email later.`,
      run: () =>
        mutate(
          "We could not delete this signup invite. Try again.",
          () => deleteAdminAccountInvite(member.id),
          async () => {
            await reloadMembers();
            // The row and its button are gone, so move focus somewhere stable.
            queueMicrotask(() => memberDirectoryHeadingRef.current?.focus());
            return "Signup invite deleted.";
          }
        ),
      title: "Delete signup invite"
    });
  }

  return (
    <div className="psl-admin-section-stack">
      {confirmElements}
      {error ? <div className="notification is-warning is-light">{error.message}</div> : null}
      {canWrite ? null : (
        <DisabledReason id={readOnlyReasonId} reason="You can view members but not change them." />
      )}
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
                {...readOnlyProps}
              />
            </span>
          </label>
          <button className="button psl-vault-action-button" disabled={isMutating} type="submit" {...readOnlyProps}>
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

        <form
          className="psl-admin-member-toolbar"
          onSubmit={(event) => {
            runningSearchRef.current = searchMembers(event);
          }}
        >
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

        {emptyText && members.length === 0 && error?.from !== "load" ? (
          <p className="psl-admin-empty">{emptyText}</p>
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
                                onClick={() => deleteInvite(member)}
                                type="button"
                                {...readOnlyProps}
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
                                    onClick={() => removeRole(member, roleSlug)}
                                    type="button"
                                    {...readOnlyProps}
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
                            memberName={member.username}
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
                                  {...readOnlyProps}
                                >
                                  <option value="">--</option>
                                  {assignableRoles
                                    .filter((role) => !member.roles.includes(role.slug))
                                    .map((role) => (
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
                              {...readOnlyProps}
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
                Page {currentMemberPage} of {totalMemberPages} · {countLabel(members.length, "member")}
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
    </div>
  );
}

function applicablePermissionActions(node: PermissionTreeNode): PermissionAction[] {
  return node.onlyAction ? [node.onlyAction] : ["read", "write"];
}

function isPermissionNodeChecked(node: PermissionTreeNode): boolean {
  return applicablePermissionActions(node).every((action) => Boolean(node.actions[action]));
}

function MemberPermissionTree({
  groups,
  isOpen,
  memberName,
  onToggle
}: {
  groups: PermissionTreeGroup[];
  isOpen: boolean;
  memberName: string;
  onToggle: () => void;
}) {
  const visibleGroups = groups.filter((group) => group.nodes.length > 0);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [collapsedNodes, setCollapsedNodes] = useState<Record<string, boolean>>({});
  if (visibleGroups.length === 0) {
    return <p className="psl-admin-empty">No effective permissions.</p>;
  }
  const toggleLabel = isOpen ? "Hide access" : "Show access";

  return (
    <div className="psl-admin-permission-tree-shell">
      <div className="psl-admin-permission-tree-summary">
        {visibleGroups.map((group) => (
          <span key={group.label}>{group.label}</span>
        ))}
      </div>
      <button
        aria-expanded={isOpen}
        aria-label={`${toggleLabel} for ${memberName}`}
        className="button is-small psl-button-wrap psl-admin-permission-tree-toggle"
        onClick={onToggle}
        type="button"
      >
        {toggleLabel}
      </button>
      {isOpen ? (
        <div className="psl-admin-permission-tree-menu">
          {visibleGroups.map((group) => {
            const groupChecked = group.nodes.every(isPermissionNodeChecked);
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
                      const nodeChecked = isPermissionNodeChecked(node);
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
                              {applicablePermissionActions(node).map((action) => (
                                <label key={action}>
                                  <input checked={Boolean(node.actions[action])} readOnly type="checkbox" />
                                  <span>{action === "read" ? "Read" : "Write"}</span>
                                </label>
                              ))}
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

export function buildMemberPermissionTree(
  member: Pick<AdminMemberSummary, "effectivePermissions">
): PermissionTreeGroup[] {
  const groupsByLabel = new Map<string, Map<string, PermissionTreeNode>>();

  sortedUnique(member.effectivePermissions).forEach((permission) => {
    const [moduleName, action] = permission.split(".");
    if (!moduleName || (action !== "read" && action !== "write" && action !== "*")) {
      return;
    }
    const nodeActions: PermissionAction[] = action === "*" ? ["read", "write"] : [action];
    const isSplitModule = Object.keys(PERMISSION_ACTION_DISPLAY).some((key) => key.startsWith(`${moduleName}.`));
    nodeActions.forEach((nodeAction) => {
      const display = PERMISSION_ACTION_DISPLAY[`${moduleName}.${nodeAction}`] ??
        PERMISSION_MODULE_DISPLAY[moduleName] ?? {
          group: "Admin",
          label: formatModuleName(moduleName)
        };
      const groupNodes = groupsByLabel.get(display.group) ?? new Map<string, PermissionTreeNode>();
      const node: PermissionTreeNode = groupNodes.get(display.label) ?? { actions: {}, label: display.label };
      if (isSplitModule) {
        node.onlyAction = nodeAction;
      }
      node.actions[nodeAction] = permission;
      groupNodes.set(display.label, node);
      groupsByLabel.set(display.group, groupNodes);
    });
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
