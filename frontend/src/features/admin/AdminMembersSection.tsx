import { Check, Lock, Search, X } from "lucide-react";
import { type FormEvent, type ReactNode, type RefObject, useEffect, useId, useMemo, useRef, useState } from "react";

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
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { useConfirmAction } from "../../components/useConfirmAction";
import { useDialogFocus } from "../../components/useDialogFocus";
import { useIsPhone } from "../../components/useIsPhone";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { PlayerPicture } from "../seasons/PlayerPicture";
import { safeSeasonError } from "../seasons/seasonErrors";
import { formatAdminDay, formatStatusLabel } from "./adminFormat";
import type { ReportAdminHint } from "./AdminPortalPage";

export { formatStatusLabel } from "./adminFormat";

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

type RoleChange = { kind: "assign"; role: AdminRole } | { kind: "remove"; roleSlug: string };

export interface AdminMembersSectionProps {
  canWrite: boolean;
  onHint: ReportAdminHint;
}

interface ReadOnlyProps {
  "aria-describedby"?: string;
  disabled?: boolean;
}

export const ADMIN_LOAD_ERROR = "We could not load Admin portal data.";
const ROLE_CHANGE_ERROR = "We could not save this role change. Try again.";
const MEMBERS_PER_PAGE = 10;
// In the order the access tree lists them (the mockup's: a season's pages, then its vault, then the profile).
const PERMISSION_MODULE_DISPLAY: Record<string, { group: string; label: string }> = {
  season_overview: { group: "Season", label: "Overview" },
  standings: { group: "Season", label: "Standings" },
  schedule: { group: "Season", label: "Schedule" },
  matches: { group: "Season", label: "Matches" },
  results: { group: "Season", label: "Results" },
  playoffs: { group: "Season", label: "Playoffs" },
  season_invites: { group: "Commissioner", label: "Invites" },
  season_vault: { group: "Vault", label: "Season Vault" },
  season_decks: { group: "Vault", label: "Season Decks" },
  user_dashboard: { group: "Profile", label: "Dashboard" },
  profile_vault: { group: "Profile", label: "Profile Vault" },
  profile_decks: { group: "Profile", label: "Profile Decks" },
  season_lifecycle: { group: "Commissioner", label: "Lifecycle" },
  season_settings: { group: "Commissioner", label: "Settings" },
  audit: { group: "Admin", label: "Website logs" },
  role_management: { group: "Admin", label: "Roles" },
  scryfall_sync: { group: "Admin", label: "Scryfall sync" },
  site_health: { group: "Admin", label: "Database health" },
  user_management: { group: "Admin", label: "Members" }
};
const MODULE_ORDER = Object.keys(PERMISSION_MODULE_DISPLAY);
// Per-action overrides of PERMISSION_MODULE_DISPLAY: every member reads their own season invites,
// only sending them is a commissioner power (#689).
const PERMISSION_ACTION_DISPLAY: Record<string, { group: string; label: string }> = {
  "season_invites.read": { group: "Season", label: "Invites" }
};
// A player's groups first: Access counts them as one Player tier.
const PLAYER_GROUPS = ["Season", "Vault", "Profile"];
const PERMISSION_GROUP_ORDER = [...PLAYER_GROUPS, "Commissioner", "Admin"];

export function AdminMembersSection({ canWrite, onHint }: AdminMembersSectionProps) {
  const readOnlyReasonId = useId();
  // Spread after a control's own disabled.
  const readOnlyProps: ReadOnlyProps = canWrite ? {} : { "aria-describedby": readOnlyReasonId, disabled: true };
  const isPhone = useIsPhone();
  const [members, setMembers] = useState<AdminMemberSummary[]>([]);
  const [roles, setRoles] = useState<AdminRole[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [openAccessIds, setOpenAccessIds] = useState<Set<string>>(new Set());
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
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
  const leaveWarning = useUnsavedChangesWarning(inviteEmail.trim() !== "", "the invite email");

  const assignableRoles = useMemo(() => roles.filter(canAssignRole), [roles]);
  const roleNames = useMemo(() => new Map(roles.map((role) => [role.slug, role.displayName])), [roles]);
  const totalMemberPages = Math.max(1, Math.ceil(members.length / MEMBERS_PER_PAGE));
  const visibleMembers = useMemo(() => {
    const startIndex = (currentMemberPage - 1) * MEMBERS_PER_PAGE;
    return members.slice(startIndex, startIndex + MEMBERS_PER_PAGE);
  }, [currentMemberPage, members]);
  const inviteCount = members.filter((member) => member.pendingInvite).length;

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
        setEmptyText("No members yet.");
        onHint({ members: allMembers.length, roles: roleResponse.roles.length });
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
  }, [onHint]);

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
    setEmptyText(search.trim() ? "No members match this search." : "No members yet.");
    if (!search.trim()) {
      onHint({ members: allMembers.length });
    }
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

  // Each change from Edit roles gets today's Assign or Remove confirm, one after the other (#696).
  function confirmRoleChanges(member: AdminMemberSummary, changes: RoleChange[]) {
    const [change, ...rest] = changes;
    const next = rest.length > 0 ? () => confirmRoleChanges(member, rest) : undefined;
    if (change?.kind === "assign") {
      assignRole(member, change.role, next);
    } else if (change?.kind === "remove") {
      removeRole(member, change.roleSlug, next);
    }
  }

  function assignRole(member: AdminMemberSummary, role: AdminRole, next?: () => void) {
    setError(null);
    confirmAction({
      confirmLabel: "Assign role",
      message: `Assign ${role.displayName} to ${memberName(member)}? This may immediately change which Admin or Commissioner surfaces this member can access.`,
      run: () =>
        mutate(ROLE_CHANGE_ERROR, () => grantAdminMemberRole(member.id, role.slug), async () => {
          await reloadMembers();
          next?.();
          return `Role assigned to ${memberName(member)}.`;
        }),
      title: "Assign member role"
    });
  }

  function removeRole(member: AdminMemberSummary, roleSlug: string, next?: () => void) {
    setError(null);
    confirmAction({
      confirmLabel: "Remove role",
      danger: true,
      message: `Remove ${roleSlug} from ${memberName(member)}? Their access may change immediately.`,
      run: () =>
        mutate(ROLE_CHANGE_ERROR, () => revokeAdminMemberRole(member.id, roleSlug), async () => {
          await reloadMembers();
          if (next) {
            next();
          } else {
            queueMicrotask(() => memberDirectoryHeadingRef.current?.focus());
          }
          return `Role removed from ${memberName(member)}.`;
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

  function saveRoles(member: AdminMemberSummary, checked: Set<string>) {
    setEditingMemberId(null);
    confirmRoleChanges(member, [
      ...assignableRoles
        .filter((role) => checked.has(role.slug) && !member.roles.includes(role.slug))
        .map((role): RoleChange => ({ kind: "assign", role })),
      ...member.roles
        .filter((roleSlug) => canRemoveMemberRole(roleSlug) && !checked.has(roleSlug))
        .map((roleSlug): RoleChange => ({ kind: "remove", roleSlug }))
    ]);
  }

  function toggleAccess(memberId: string) {
    setOpenAccessIds((current) => {
      const next = new Set(current);
      if (!next.delete(memberId)) {
        next.add(memberId);
      }
      return next;
    });
  }

  function memberParts(member: AdminMemberSummary) {
    const isOpen = openAccessIds.has(member.id);
    const isEditing = editingMemberId === member.id;
    const name = memberName(member);
    return {
      accessToggle: (className: string) => (
        <button
          aria-expanded={isOpen}
          aria-label={`${isOpen ? "Hide" : "Show"} access for ${name}`}
          className={className}
          onClick={() => toggleAccess(member.id)}
          type="button"
        >
          Access <span aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
        </button>
      ),
      // The row reads the name already. An empty display name falls back to the username, as the name beside it does.
      avatar: (
        <PlayerPicture
          isHidden
          player={
            member.pendingInvite
              ? null
              : { avatarUrl: null, displayName: member.displayName || null, username: member.username }
          }
        />
      ),
      deleteInvite: (
        <button
          aria-label={`Delete signup invite for ${member.inviteEmail ?? member.username}`}
          className="button is-danger is-outlined"
          disabled={isMutating}
          onClick={() => deleteInvite(member)}
          type="button"
          {...readOnlyProps}
        >
          Delete invite
        </button>
      ),
      editRoles: (
        <>
          <button
            aria-expanded={isEditing}
            aria-haspopup="dialog"
            aria-label={`Edit roles for ${name}`}
            className={`button${isEditing ? " is-primary" : ""}`}
            disabled={isMutating}
            onClick={() => setEditingMemberId(isEditing ? null : member.id)}
            type="button"
            {...readOnlyProps}
          >
            Edit roles
          </button>
          {isEditing ? (
            <EditRolesPopover
              member={member}
              name={name}
              onCancel={() => setEditingMemberId(null)}
              onSave={(checked) => saveRoles(member, checked)}
              roles={roles}
            />
          ) : null}
        </>
      ),
      isEditing,
      isOpen,
      lastSignIn: member.lastLoginAt ? formatAdminDay(member.lastLoginAt, true) : "Never",
      name,
      roleChips: (
        <span className="psl-admin-chips">
          {member.roles.map((roleSlug) => {
            const roleName = roleNames.get(roleSlug) ?? roleSlug;
            return canRemoveMemberRole(roleSlug) ? (
              <button
                aria-label={`Remove ${roleName} from ${name}`}
                className="psl-vault-filter-chip psl-admin-chip is-removable"
                disabled={isMutating}
                key={roleSlug}
                onClick={() => removeRole(member, roleSlug)}
                type="button"
                {...readOnlyProps}
              >
                <span className="psl-admin-chip-name">{roleName}</span>
                <X aria-hidden="true" size={11} />
              </button>
            ) : (
              <span className={`psl-admin-chip${roleSlug === "admin" ? " is-admin" : ""}`} key={roleSlug}>
                {roleName}
              </span>
            );
          })}
        </span>
      ),
      status: member.pendingInvite ? (
        <span className="psl-season-status is-flat is-wait">
          <ShortOnPhones short="Pending">Invite pending</ShortOnPhones>
        </span>
      ) : (
        <span className={`psl-season-status is-flat ${memberStatusTone(member.status)}`.trim()}>
          {formatStatusLabel(member.status)}
        </span>
      ),
      sub: member.pendingInvite
        ? member.createdAt
          ? `Invite sent ${formatAdminDay(member.createdAt)}`
          : null
        : member.displayName || null
    };
  }

  return (
    <div className="psl-admin-section-stack">
      {confirmElements}
      {leaveWarning}
      {error ? <div className="notification is-warning is-light">{error.message}</div> : null}
      {canWrite ? null : (
        <DisabledReason id={readOnlyReasonId} reason="You can view members but not change them." />
      )}
      {isLoading ? (
        <p aria-label="Loading Admin members" aria-live="polite" className="psl-admin-status" role="status">
          Loading Admin members…
        </p>
      ) : null}

      <article className="box psl-season-panel">
        <div className="psl-season-panel-head">
          <h3 className="psl-season-panel-title">Invite a beta member</h3>
          <p className="psl-season-panel-note">Sends an invite-only signup link that verifies their email</p>
        </div>
        <form className="psl-admin-toolbar is-open" onSubmit={sendInvite}>
          <label className="psl-admin-toolbar-field is-wide">
            <span>Invite email</span>
            <input
              autoComplete="email"
              className="input"
              onChange={(event) => setInviteEmail(event.target.value)}
              placeholder="name@example.com"
              type="email"
              value={inviteEmail}
              {...readOnlyProps}
            />
          </label>
          <button className="button" disabled={isMutating} type="submit" {...readOnlyProps}>
            Send signup invite
          </button>
        </form>
      </article>

      <article className="box psl-season-panel psl-admin-members">
        <div className="psl-season-panel-head">
          <h3 className="psl-season-panel-title" ref={memberDirectoryHeadingRef} tabIndex={-1}>
            Member directory
          </h3>
          {members.length > 0 ? (
            <p className="psl-season-panel-note">
              {countLabel(members.length, "member")}
              {inviteCount > 0 ? ` · ${countLabel(inviteCount, "pending invite")}` : ""}
            </p>
          ) : null}
          <span className="psl-admin-head-spacer" />
          <p className="psl-season-panel-note psl-admin-wide-only">Review roles and access before changing them</p>
        </div>

        <form
          className="psl-admin-toolbar"
          onSubmit={(event) => {
            runningSearchRef.current = searchMembers(event);
          }}
        >
          <span className="control has-icons-left psl-admin-toolbar-search">
            <input
              aria-label="Search members"
              className="input"
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={isPhone ? "Search members" : "Search members by name or email"}
              type="search"
              value={searchQuery}
            />
            <span className="icon is-left">
              <Search aria-hidden="true" size={16} />
            </span>
          </span>
          {/* A phone shows the button's icon only, in the mockup's square icon button. */}
          <button className={isPhone ? "button psl-button-icon" : "button"} disabled={isLoading} type="submit">
            <ShortOnPhones short={<Search aria-hidden="true" size={16} />}>Search members</ShortOnPhones>
          </button>
        </form>

        {emptyText && members.length === 0 && error?.from !== "load" ? (
          <p className="psl-season-empty">{emptyText}</p>
        ) : null}
        {members.length > 0 && isPhone ? (
          <div className="psl-admin-member-cards">
            {visibleMembers.map((member) => {
              const parts = memberParts(member);
              return (
                <div className="psl-admin-member-card" key={member.id}>
                  <div className="psl-admin-member-card-top">
                    {parts.avatar}
                    <div className="psl-admin-member-name">
                      <b>{parts.name}</b>
                      <small>{member.pendingInvite ? parts.sub : parts.lastSignIn}</small>
                    </div>
                    <span className="psl-admin-head-spacer" />
                    {parts.status}
                  </div>
                  {parts.roleChips}
                  <div className="psl-admin-member-card-actions">
                    {parts.accessToggle("button")}
                    {parts.editRoles}
                  </div>
                  {member.pendingInvite ? parts.deleteInvite : null}
                  {parts.isOpen ? <AccessTree member={member} /> : null}
                </div>
              );
            })}
          </div>
        ) : null}
        {members.length > 0 && !isPhone ? (
          <table className="table is-fullwidth psl-season-table psl-admin-table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Status</th>
                <th>Roles</th>
                <th>Access</th>
                <th>Last sign-in</th>
                <th>
                  <span className="is-sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleMembers.map((member) => {
                const parts = memberParts(member);
                return (
                  <MemberRows isEditing={parts.isEditing} isOpen={parts.isOpen} key={member.id} member={member}>
                    <td>
                      <div className="psl-admin-member-cell">
                        {parts.avatar}
                        <div className="psl-admin-member-name">
                          <b>{parts.name}</b>
                          {parts.sub ? <small>{parts.sub}</small> : null}
                        </div>
                      </div>
                    </td>
                    <td>{parts.status}</td>
                    <td>
                      {member.roles.length > 0 ? parts.roleChips : <span className="psl-admin-muted">—</span>}
                    </td>
                    <td>
                      <AccessChips member={member} />
                    </td>
                    <td className="psl-admin-muted">{parts.lastSignIn}</td>
                    {/* An invite keeps today's role changes beside Delete invite. */}
                    <td className="psl-admin-actions-cell">
                      {parts.accessToggle("psl-match-link psl-admin-access-toggle")}
                      {parts.editRoles}
                      {member.pendingInvite ? parts.deleteInvite : null}
                    </td>
                  </MemberRows>
                );
              })}
            </tbody>
          </table>
        ) : null}
        {members.length > 0 ? (
          <div className="psl-admin-list-foot">
            <p>
              Page {currentMemberPage} of {totalMemberPages} · {countLabel(members.length, "member")}
            </p>
            <div className="psl-admin-pager">
              <button
                className="button"
                disabled={currentMemberPage === 1}
                onClick={() => setCurrentMemberPage((current) => Math.max(1, current - 1))}
                type="button"
              >
                Previous
              </button>
              <button
                className="button"
                disabled={currentMemberPage === totalMemberPages}
                onClick={() => setCurrentMemberPage((current) => Math.min(totalMemberPages, current + 1))}
                type="button"
              >
                Next
              </button>
            </div>
          </div>
        ) : null}
      </article>
    </div>
  );
}

// A member's row, and under it the access tree while it is open. The row being edited takes the Season table's own-row
// mark, as the mockup's tr.me.
function MemberRows({
  children,
  isEditing,
  isOpen,
  member
}: {
  children: ReactNode;
  isEditing: boolean;
  isOpen: boolean;
  member: AdminMemberSummary;
}) {
  return (
    <>
      <tr className={isEditing ? "is-viewer" : undefined}>{children}</tr>
      {isOpen ? (
        <tr className="psl-admin-tree-row">
          <td colSpan={6}>
            <AccessTree member={member} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function EditRolesPopover({
  member,
  name,
  onCancel,
  onSave,
  roles
}: {
  member: AdminMemberSummary;
  name: string;
  onCancel: () => void;
  onSave: (checked: Set<string>) => void;
  roles: AdminRole[];
}) {
  const headingId = useId();
  const [checked, setChecked] = useState(() => new Set(member.roles));
  const { dialogRef, handleKeyDown } = useDialogFocus({ isOpen: true, onClose: onCancel });

  return (
    <div
      aria-labelledby={headingId}
      className="psl-admin-popover"
      onKeyDown={handleKeyDown}
      ref={dialogRef as RefObject<HTMLDivElement>}
      role="dialog"
    >
      <h5 id={headingId}>Roles for {name}</h5>
      {roles.map((role) => {
        const isHeld = member.roles.includes(role.slug);
        const isEditable = canAssignRole(role) || (isHeld && canRemoveMemberRole(role.slug));
        const description =
          role.slug === "admin" || role.isAdminRole
            ? "Protected. Assigned outside this page."
            : role.slug === "member"
              ? "Default for every verified account. Can't be removed."
              : role.description || (role.isSystem ? "System role" : "Custom role");
        return isEditable ? (
          <label className="psl-admin-check" key={role.slug}>
            <input
              checked={checked.has(role.slug)}
              className="psl-checkbox"
              onChange={(event) =>
                setChecked((current) => {
                  const next = new Set(current);
                  if (event.target.checked) {
                    next.add(role.slug);
                  } else {
                    next.delete(role.slug);
                  }
                  return next;
                })
              }
              type="checkbox"
            />
            <span>
              {role.displayName}
              <small>{description}</small>
            </span>
          </label>
        ) : (
          <div className="psl-admin-check is-locked" key={role.slug}>
            <span aria-hidden="true" className="psl-admin-check-lock">
              {isHeld ? <Check size={11} /> : <Lock size={10} />}
            </span>
            <span>
              {role.displayName}
              {isHeld ? <span className="is-sr-only"> (has this role)</span> : null}
              <small>{description}</small>
            </span>
          </div>
        );
      })}
      <div className="psl-admin-popover-actions">
        <button className="button is-ghost" onClick={onCancel} type="button">
          Cancel
        </button>
        <button className="button is-primary" onClick={() => onSave(checked)} type="button">
          Save
        </button>
      </div>
    </div>
  );
}

function AccessChips({ member }: { member: AdminMemberSummary }) {
  const tiers = accessTiers(buildMemberPermissionTree(member));
  return tiers.length === 0 ? (
    <span className="psl-admin-muted">None</span>
  ) : (
    <span className="psl-admin-chips psl-admin-access-chips">
      {tiers.map((tier) => (
        <span className="psl-admin-chip" key={tier}>
          {tier}
        </span>
      ))}
    </span>
  );
}

// The open Access tree: a tile per group with each module's Read / Write; empty staff groups share one "None" tile.
function AccessTree({ member }: { member: AdminMemberSummary }) {
  const groups = buildMemberPermissionTree(member);
  const tiles = groups
    .filter((group) => group.nodes.length > 0)
    .map((group) => ({
      label: PLAYER_GROUPS.includes(group.label) ? `Player · ${group.label}` : group.label,
      text: group.nodes.map(describeNode).join(" · ")
    }));
  const emptyStaff = groups
    .filter((group) => !PLAYER_GROUPS.includes(group.label) && group.nodes.length === 0)
    .map((group) => group.label);
  return (
    <div className="psl-admin-tree">
      {tiles.map((tile) => (
        <div key={tile.label}>
          <b>{tile.label}</b>
          {tile.text}
        </div>
      ))}
      {emptyStaff.length > 0 ? (
        <div>
          <b>{emptyStaff.join(" · ")}</b>
          <span className="psl-admin-muted">None</span>
        </div>
      ) : null}
    </div>
  );
}

function describeNode(node: PermissionTreeNode): string {
  const actions = (node.onlyAction ? [node.onlyAction] : (["read", "write"] as const)).filter(
    (action) => node.actions[action]
  );
  return `${node.label}: ${actions.map((action) => (action === "read" ? "Read" : "Write")).join(", ")}`;
}

// Access's tiers, highest first: Admin, Commissioner, then Player for the season, vault and profile groups.
function accessTiers(groups: PermissionTreeGroup[]): string[] {
  const has = (label: string) => groups.some((group) => group.label === label && group.nodes.length > 0);
  return [
    has("Admin") ? "Admin" : null,
    has("Commissioner") ? "Commissioner" : null,
    PLAYER_GROUPS.some(has) ? "Player" : null
  ].filter((tier): tier is string => tier !== null);
}

export function buildMemberPermissionTree(
  member: Pick<AdminMemberSummary, "effectivePermissions">
): PermissionTreeGroup[] {
  const groupsByLabel = new Map<string, Map<string, PermissionTreeNode>>();
  const nodeOrder = new Map<PermissionTreeNode, number>();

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
          label: formatStatusLabel(moduleName)
        };
      const groupNodes = groupsByLabel.get(display.group) ?? new Map<string, PermissionTreeNode>();
      const node: PermissionTreeNode = groupNodes.get(display.label) ?? { actions: {}, label: display.label };
      if (isSplitModule) {
        node.onlyAction = nodeAction;
      }
      node.actions[nodeAction] = permission;
      // Unknown modules go after the known ones.
      nodeOrder.set(node, MODULE_ORDER.includes(moduleName) ? MODULE_ORDER.indexOf(moduleName) : MODULE_ORDER.length);
      groupNodes.set(display.label, node);
      groupsByLabel.set(display.group, groupNodes);
    });
  });

  return PERMISSION_GROUP_ORDER.map((label) => ({
    label,
    nodes: Array.from(groupsByLabel.get(label)?.values() ?? []).sort(
      (first, second) =>
        (nodeOrder.get(first) ?? 0) - (nodeOrder.get(second) ?? 0) || first.label.localeCompare(second.label)
    )
  }));
}

// A pending invite has a random username, so its email is what identifies it.
function memberName(member: AdminMemberSummary): string {
  return member.pendingInvite ? member.inviteEmail ?? member.username : member.username;
}

function memberStatusTone(status: string): string {
  if (status === "active") {
    return "is-done";
  }
  return status === "disabled" ? "is-bad" : "is-wait";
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

function sortedUnique(values: string[]): string[] {
  return Array.from(new Set(values)).sort();
}
