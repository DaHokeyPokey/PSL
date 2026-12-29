import { Activity, ClipboardList, Database, RefreshCw, ShieldCheck, Users } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";

import {
  AdminHealthSummary,
  loadAdminHealth,
  loadAdminRbacRoles,
  loadAllAdminMembers,
  loadScryfallSyncStatus
} from "../../api/admin";
import { useAuthSession } from "../../app/AuthSessionContext";
import { countLabel } from "../../app/formatCount";
import { formatMatchMoment } from "../../app/formatTime";
import { type AdminSectionId, canAccessAdminSection } from "../../auth/permissions";
import { DisabledReason } from "../../components/DisabledReason";
import { ShortOnPhones } from "../../components/ShortOnPhones";
import { safeSeasonError } from "../seasons/seasonErrors";
import { type AdminTone, formatAdminDay, formatStatusLabel, statusTone } from "./adminFormat";
import { AdminLogsSection } from "./AdminLogsSection";
import { AdminMembersSection } from "./AdminMembersSection";
import { AdminRolesSection } from "./AdminRolesSection";
import { AdminSyncPanel, latestSyncDay } from "./AdminSyncPage";

interface AdminSectionConfig {
  id: AdminSectionId;
  title: string;
  // The rail's chip on a phone (#713).
  short: string | null;
  path: string;
  icon: typeof Users;
}

// The rail's small hints (#696): what each section would show first.
export interface AdminRailHints {
  health?: AdminTone;
  members?: number;
  roles?: number;
  syncDay?: string;
}

export type ReportAdminHint = (hint: AdminRailHints) => void;

const ADMIN_SECTIONS: AdminSectionConfig[] = [
  { id: "users", title: "Members", short: null, path: "/admin", icon: Users },
  { id: "roles-permissions", title: "Roles & Permissions", short: "Roles", path: "/admin/roles-permissions", icon: ShieldCheck },
  { id: "scryfall-sync", title: "Scryfall sync", short: "Sync", path: "/admin/scryfall-sync", icon: Database },
  { id: "health", title: "Database health", short: "Health", path: "/admin/health", icon: Activity },
  { id: "audit", title: "Website logs", short: "Logs", path: "/admin/audit", icon: ClipboardList }
];

export function AdminPortalPage() {
  const { section } = useParams();
  const session = useAuthSession();
  const user = session.status === "authenticated" ? session.user : null;
  const activeSection =
    ADMIN_SECTIONS.find((item) => item.id === section) ??
    ADMIN_SECTIONS.find((item) => canAccessAdminSection(user, item.id)) ??
    ADMIN_SECTIONS[0];
  const [hints, setHints] = useState<AdminRailHints>({});
  const reportHint = useCallback<ReportAdminHint>((hint) => setHints((current) => ({ ...current, ...hint })), []);
  // The section open at first reports its own hint from what it loads; Members reports the role count too.
  const firstSectionRef = useRef(activeSection.id);
  const isUnknownSection = section !== undefined && !ADMIN_SECTIONS.some((item) => item.id === section);

  useEffect(() => {
    if (isUnknownSection) {
      return undefined;
    }
    let isMounted = true;
    // A section's own report is the fresher one, so a background hint only fills a value not reported yet.
    const report = (hint: AdminRailHints) => {
      if (isMounted) {
        setHints((current) => ({ ...hint, ...current }));
      }
    };
    const hintLoads: Partial<Record<AdminSectionId, () => Promise<void>>> = {
      users: () => loadAllAdminMembers().then((members) => report({ members: members.length })),
      "roles-permissions": () => loadAdminRbacRoles().then((response) => report({ roles: response.roles.length })),
      "scryfall-sync": () => loadScryfallSyncStatus().then((status) => report({ syncDay: latestSyncDay(status) })),
      health: () => loadAdminHealth().then((health) => report({ health: statusTone(health.overallStatus) }))
    };
    for (const item of ADMIN_SECTIONS) {
      const load = hintLoads[item.id];
      const isReported =
        item.id === firstSectionRef.current || (item.id === "roles-permissions" && firstSectionRef.current === "users");
      if (load && !isReported && canAccessAdminSection(user, item.id)) {
        // A hint that doesn't load leaves the rail without it; the section says why when it is opened.
        load().catch(() => undefined);
      }
    }
    return () => {
      isMounted = false;
    };
  }, [isUnknownSection, user]);

  if (isUnknownSection) {
    return <Navigate replace to="/admin" />;
  }

  return (
    <section className="section psl-page-section psl-portal-page psl-admin-page">
      <div className="psl-portal-workspace psl-admin-workspace">
        <nav className="box psl-admin-sidebar" aria-label="Admin portal sections">
          {ADMIN_SECTIONS.map((item) => (
            <AdminSectionNavItem
              active={item.id === activeSection.id}
              canView={canAccessAdminSection(user, item.id)}
              hints={hints}
              item={item}
              key={item.id}
            />
          ))}
        </nav>

        <div className="psl-admin-content">
          {/* The rail names the section; this heading is for screen readers (#696). */}
          <h2 className="is-sr-only">{activeSection.title}</h2>
          {canAccessAdminSection(user, activeSection.id) ? (
            <AdminSectionContent
              canOpenSync={canAccessAdminSection(user, "scryfall-sync")}
              canWrite={canAccessAdminSection(user, activeSection.id, "write")}
              onHint={reportHint}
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
  hints,
  item
}: {
  active: boolean;
  canView: boolean;
  hints: AdminRailHints;
  item: AdminSectionConfig;
}) {
  const lockedReasonId = useId();
  const Icon = item.icon;
  const label = <ShortOnPhones short={item.short}>{item.title}</ShortOnPhones>;

  if (!canView) {
    return (
      <div className="psl-admin-sidebar-locked">
        <button aria-describedby={lockedReasonId} className="psl-rail-item psl-admin-sidebar-item" disabled type="button">
          <Icon aria-hidden="true" size={16} />
          <span>{label}</span>
        </button>
        <DisabledReason id={lockedReasonId} reason={`You need the ${item.title} permission.`} />
      </div>
    );
  }

  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={`psl-rail-item psl-admin-sidebar-item${active ? " is-active" : ""}`}
      to={item.path}
    >
      <Icon aria-hidden="true" size={16} />
      <span>{label}</span>
      <RailHint hints={hints} sectionId={item.id} />
    </Link>
  );
}

function RailHint({ hints, sectionId }: { hints: AdminRailHints; sectionId: AdminSectionId }) {
  if (sectionId === "health") {
    return hints.health ? <span aria-hidden="true" className={`psl-admin-dot is-${hints.health}`} /> : null;
  }
  const text =
    sectionId === "users" ? hints.members : sectionId === "roles-permissions" ? hints.roles : sectionId === "scryfall-sync" ? hints.syncDay : undefined;
  return text === undefined ? null : (
    <small aria-hidden="true">{text}</small>
  );
}

function AdminSectionContent({
  canOpenSync,
  canWrite,
  onHint,
  sectionId
}: {
  canOpenSync: boolean;
  canWrite: boolean;
  onHint: ReportAdminHint;
  sectionId: AdminSectionId;
}) {
  switch (sectionId) {
    case "users":
      return <AdminMembersSection canWrite={canWrite} onHint={onHint} />;
    case "roles-permissions":
      return <AdminRolesSection canWrite={canWrite} onHint={onHint} />;
    case "scryfall-sync":
      return <AdminSyncPanel onHint={onHint} />;
    case "health":
      return <HealthSection canOpenSync={canOpenSync} onHint={onHint} />;
    case "audit":
      return <AdminLogsSection />;
  }
}

interface HealthTile {
  dot: AdminTone | null;
  label: string;
  link?: boolean;
  value: string;
}

function HealthSection({ canOpenSync, onHint }: { canOpenSync: boolean; onHint: ReportAdminHint }) {
  const [health, setHealth] = useState<AdminHealthSummary | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checks, setChecks] = useState(0);

  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    setError(null);
    void loadAdminHealth()
      .then((response) => {
        if (isMounted) {
          setHealth(response);
          onHint({ health: statusTone(response.overallStatus) });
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
  }, [checks, onHint]);

  const tiles: HealthTile[] = health
    ? [
        { dot: statusTone(health.overallStatus), label: "Overall status", value: formatStatusLabel(health.overallStatus) },
        { dot: statusTone(health.databaseStatus), label: "Database", value: formatStatusLabel(health.databaseStatus) },
        { dot: statusTone(health.connectionStatus), label: "Connection", value: formatStatusLabel(health.connectionStatus) },
        { dot: health.recentErrorCount > 0 ? "bad" : null, label: "Recent errors", value: countLabel(health.recentErrorCount, "error") },
        // Drawn without a dot in the mockup, as warnings alone don't make the site unhealthy.
        { dot: null, label: "Recent warnings", value: countLabel(health.recentWarningCount, "warning") },
        {
          dot: health.latestSyncStatus === "failed" ? "bad" : null,
          label: "Latest sync",
          link: canOpenSync,
          value: health.latestSyncStatus
            ? [formatStatusLabel(health.latestSyncStatus), health.latestSyncFinishedAt ? formatAdminDay(health.latestSyncFinishedAt) : null]
                .filter(Boolean)
                .join(" · ")
            : "No sync run"
        }
      ]
    : [];
  // What isn't well comes first.
  const orderedTiles = [
    ...tiles.filter((tile) => tile.dot !== null && tile.dot !== "ok"),
    ...tiles.filter((tile) => tile.dot === null || tile.dot === "ok")
  ];

  return (
    <div className="psl-admin-section-stack">
      {isLoading ? (
        <p aria-live="polite" className="psl-admin-status" role="status">Loading database health…</p>
      ) : null}
      <article className="box psl-season-panel">
        <div className="psl-season-panel-head">
          <h3 className="psl-season-panel-title">Operational summary</h3>
          <p className="psl-season-panel-note">Safe status, no connection details</p>
          <span className="psl-admin-head-spacer" />
          {health?.lastCheckedAt ? (
            <p className="psl-season-panel-note">Checked {formatMatchMoment(health.lastCheckedAt, "time")}</p>
          ) : null}
          <button
            aria-label="Refresh database health"
            className="button psl-button-icon psl-button-head"
            disabled={isLoading}
            onClick={() => setChecks((current) => current + 1)}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={16} />
          </button>
        </div>

        {error ? <div className="notification is-warning is-light" role="alert">{error}</div> : null}
        {health ? (
          <div className="psl-admin-tiles">
            {orderedTiles.map((tile) => (
              <div className="psl-admin-tile" key={tile.label}>
                <small>{tile.label}</small>
                <b className={tile.label === "Latest sync" ? "is-small" : undefined}>
                  {tile.dot ? <span aria-hidden="true" className={`psl-admin-dot is-${tile.dot}`} /> : null}
                  {tile.value}
                </b>
                {tile.link ? (
                  <Link className="psl-admin-tile-link" to="/admin/scryfall-sync">
                    Scryfall sync ›
                  </Link>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </article>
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
