import { Search } from "lucide-react";
import { type FormEvent, Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { AdminAuditLog, AdminAuditOutcome, listAdminAuditLogs } from "../../api/admin";
import { countLabel } from "../../app/formatCount";
import { formatLogTime, formatMatchMoment } from "../../app/formatTime";
import { safeSeasonError } from "../seasons/seasonErrors";
import { formatStatusLabel } from "./adminFormat";
import { ADMIN_LOAD_ERROR } from "./AdminMembersSection";

// The server refuses a larger offset.
const MAX_AUDIT_LOG_OFFSET = 10_000;

const OUTCOME_TONES: Record<AdminAuditOutcome, string> = {
  denied: "is-wait",
  failed: "is-bad",
  succeeded: "is-done"
};

// Each logged action's plain name; the code stays under it. An action missing here shows its code alone.
const ACTION_NAMES: Record<string, string> = {
  "admin.account_invite": "Send signup invite",
  "admin.account_invite_delete": "Delete signup invite",
  "admin.bootstrap_role_grant": "Grant the first Admin role",
  "admin.login_rate_limit_clear": "Clear a sign-in limit",
  "admin.sandbox_clock_set": "Sandbox: set the clock",
  "auth.email_verification": "Verify email",
  "auth.login": "Sign in",
  "auth.logout": "Sign out",
  "auth.password_change": "Change password",
  "auth.password_reset": "Reset password",
  "auth.password_reset.email_failed": "Password reset email failed",
  "auth.password_reset_request": "Ask for a password reset",
  "auth.register": "Sign up",
  "auth.sandbox_switch_user": "Sandbox: switch user",
  "card_pool.change_finish": "Change a card's finish",
  "card_pool.export": "Export card pool",
  "card_pool.update_quantity": "Change a card's quantity",
  "card_pool.weekly_intake": "Weekly Add pick",
  "deck.copy": "Copy deck",
  "deck.create": "Create deck",
  "deck.delete": "Delete deck",
  "deck.export": "Export deck",
  "deck.reorder": "Reorder decks",
  "deck.save": "Save deck",
  "dispute.create": "Dispute match result",
  "dispute.reset": "Reset dispute",
  "dispute.resolve": "Resolve dispute",
  "invite.accept": "Accept season invite",
  "invite.cancel": "Cancel season invite",
  "invite.decline": "Decline season invite",
  "invite.send": "Send season invite",
  "match.cancel": "Cancel match",
  "match.playoff_advance": "Advance playoff winner",
  "match.result_auto_confirm": "Confirm match result automatically",
  "match.result_confirm": "Confirm match result",
  "match.result_correct": "Correct match result",
  "match.result_edit": "Edit match result",
  "match.result_forfeit": "Record a forfeit",
  "match.result_submit": "Submit match result",
  "match.result_withdraw": "Withdraw match result",
  "participant.remove": "Remove season player",
  "profile.timezone_update": "Change time zone",
  "profile.vault_export": "Export profile vault",
  "profile_deck.cover": "Change deck cover",
  "profile_deck.export": "Export profile deck",
  "profile_deck.rename": "Rename profile deck",
  "role.create": "Create role",
  "role.delete": "Delete role",
  "role.permission_grant": "Grant role permission",
  "role.permission_revoke": "Remove role permission",
  "role.user_role_grant": "Assign member role",
  "role.user_role_revoke": "Remove member role",
  "sandbox.week_completed": "Sandbox: finish the week",
  "schedule.agreed_time_change": "Change agreed match time",
  "schedule.draft_create": "Create draft schedule",
  "schedule.draft_replace": "Replace draft schedule",
  "schedule.generate": "Generate schedule",
  "schedule.main_table_change": "Change main table",
  "schedule.manual_edit": "Edit schedule",
  "schedule.publish": "Publish schedule",
  "schedule.published_match_edit": "Edit published match",
  "schedule.shuffle": "Shuffle schedule",
  "season.archive": "Archive season",
  "season.cancel": "Cancel season",
  "season.catch_up_finish": "Finish catch-up",
  "season.create": "Create season",
  "season.delete_draft": "Delete draft season",
  "season.playoff_adjust": "Adjust playoffs",
  "season.playoff_finalize": "Finalize playoffs",
  "season.playoff_generate": "Generate playoffs",
  "season.playoff_publish": "Publish playoffs",
  "season.playoff_reopen": "Reopen playoffs",
  "season.publish": "Publish season",
  "season.rules_update": "Update season rules",
  "season.update_settings": "Update season settings",
  "season_deck.cards_replaced": "Replace season deck cards",
  "season_deck.cover": "Change season deck cover",
  "season_deck.export": "Export season deck",
  "season_deck.rename": "Rename season deck",
  "season_deck.unowned_cards_removed": "Remove unowned deck cards",
  "user.avatar_remove": "Remove profile picture",
  "user.avatar_upload": "Upload profile picture",
  "user.profile_update": "Update profile",
  "user.profile_vault_import": "Import profile vault",
  "user.profile_vault_save": "Save profile vault"
};

// An entry's details shown inline while they fit on its row; more open under it.
const INLINE_DETAILS = 2;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LogDetail {
  isId: boolean;
  label: string;
  value: string;
}

export function AdminLogsSection() {
  const [auditLogs, setAuditLogs] = useState<AdminAuditLog[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [outcome, setOutcome] = useState<AdminAuditOutcome | "">("");
  const [openLogIds, setOpenLogIds] = useState<Set<string>>(new Set());
  // The list from the first render: the load starts in an effect, and a first frame without it would say there are
  // no log entries yet.
  const [loading, setLoading] = useState<"list" | "more" | null>("list");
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

  function toggleDetails(id: string) {
    setOpenLogIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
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
      <article className="box psl-season-panel psl-admin-logs">
        <div className="psl-season-panel-head">
          <h3 className="psl-season-panel-title">Log feed</h3>
          {/* Not the mockup's "Safe audit entries for operational debugging": #686 took that wording out. */}
          <p className="psl-season-panel-note">Search website log entries.</p>
        </div>
        <form className="psl-admin-toolbar" onSubmit={filterLogs}>
          <label className="psl-admin-toolbar-field is-wide">
            <span>Log search</span>
            <span className="control has-icons-left">
              <input
                className="input"
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Action, detail or ID"
                type="search"
                value={searchQuery}
              />
              <span className="icon is-left">
                <Search aria-hidden="true" size={16} />
              </span>
            </span>
          </label>
          <label className="psl-admin-toolbar-field psl-admin-outcome-field">
            <span>Outcome</span>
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
          <button className="button" disabled={loading !== null} type="submit">
            Filter logs
          </button>
        </form>

        {loading === null && error === null && auditLogs.length === 0 ? (
          <p className="psl-season-empty">
            {listed.query.trim() || listed.outcome ? "No log entries match these filters." : "No log entries yet."}
          </p>
        ) : null}
        {auditLogs.length > 0 ? (
          <div className="table-container">
            <table className="table is-fullwidth psl-season-table psl-admin-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Action</th>
                  <th>Who</th>
                  <th>Outcome</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map((auditLog) => {
                  const details = logDetails(auditLog);
                  const isOpen = openLogIds.has(auditLog.id);
                  return (
                    <Fragment key={auditLog.id}>
                      <tr className="psl-admin-log-row">
                        <td className="psl-admin-muted" title={formatLogTime(auditLog.createdAt)}>
                          {formatMatchMoment(auditLog.createdAt, "dateTime")}
                        </td>
                        <td>
                          {ACTION_NAMES[auditLog.action] ? <b>{ACTION_NAMES[auditLog.action]}</b> : null}
                          <code>{auditLog.action}</code>
                        </td>
                        <td className={auditLog.actorUsername ? undefined : "psl-admin-muted"}>
                          {auditLog.actorUsername ?? "Unknown account"}
                        </td>
                        <td>
                          <span className={`psl-season-status is-flat ${OUTCOME_TONES[auditLog.outcome]}`}>
                            {formatStatusLabel(auditLog.outcome)}
                          </span>
                        </td>
                        <td>
                          {details.length === 0 ? (
                            <span className="psl-admin-muted">—</span>
                          ) : details.length <= INLINE_DETAILS ? (
                            <LogDetailLine details={details} />
                          ) : (
                            <button
                              aria-expanded={isOpen}
                              aria-label={isOpen ? "Hide details" : "Show details"}
                              className="psl-match-link"
                              onClick={() => toggleDetails(auditLog.id)}
                              type="button"
                            >
                              {isOpen ? "Hide" : "Show"} <span aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
                            </button>
                          )}
                        </td>
                      </tr>
                      {isOpen && details.length > INLINE_DETAILS ? (
                        <tr className="psl-admin-tree-row">
                          <td colSpan={5}>
                            <div className="psl-admin-tree">
                              {[
                                { label: "Details", items: details.filter((detail) => !detail.isId) },
                                { label: "IDs", items: details.filter((detail) => detail.isId) }
                              ]
                                .filter((group) => group.items.length > 0)
                                .map((group) => {
                                  const text = group.items.map((detail) => `${detail.label} ${detail.value}`).join(" · ");
                                  return (
                                    <div key={group.label}>
                                      <b>{group.label}</b>
                                      {group.label === "IDs" ? <code>{text}</code> : text}
                                    </div>
                                  );
                                })}
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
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
                className="button"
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

function LogDetailLine({ details }: { details: LogDetail[] }) {
  return (
    <div className="psl-admin-kvline">
      {details.map((detail) => (
        <span key={detail.label}>
          {detail.label} {detail.isId ? <code>{detail.value}</code> : <b>{detail.value}</b>}
        </span>
      ))}
    </div>
  );
}

// The entry's metadata, then the resource, season and request it names, with IDs cut to their first 8 characters.
function logDetails(auditLog: AdminAuditLog): LogDetail[] {
  const metadata = Object.entries(auditLog.metadata).map(([key, value]) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    const isId = UUID.test(text);
    return {
      isId,
      label: (isId ? key.replace(/_id$/, "") : key).replaceAll("_", " "),
      value: isId ? shortId(text) : text
    };
  });
  const ids: [string, string | null][] = [
    [auditLog.resourceType ?? "resource", auditLog.resourceId],
    ["season", auditLog.seasonId],
    ["request", auditLog.requestId]
  ];
  return [
    ...metadata,
    ...ids.flatMap(([label, value]) => (value ? [{ isId: true, label, value: shortId(value) }] : []))
  ];
}

function shortId(value: string): string {
  return value.length > 8 ? `${value.slice(0, 8)}…` : value;
}

// The entries of a later page that go under the listed ones. New entries at the top push listed ones, and the new ones
// themselves, into later pages; a new one waits for the next Filter logs, so the list stays newest first.
function olderAuditLogs(listed: AdminAuditLog[], page: AdminAuditLog[]): AdminAuditLog[] {
  const listedIds = new Set(listed.map((log) => log.id));
  const oldestTime = Date.parse(listed[listed.length - 1].createdAt);
  return page.filter((log) => !listedIds.has(log.id) && Date.parse(log.createdAt) <= oldestTime);
}
