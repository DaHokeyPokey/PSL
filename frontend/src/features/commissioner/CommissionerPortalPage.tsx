import {
  AlertTriangle,
  Archive,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  Gauge,
  History,
  Settings,
  Trophy,
  Users,
  XCircle
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, NavLink, useParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import {
  SeasonDetail,
  SeasonInvite,
  SeasonJoinRequest,
  SeasonParticipant,
  SeasonParticipantsResponse,
  loadCommissionerSeasonFocus,
  loadSeason,
  loadSeasonParticipants
} from "../../api/seasons";
import { CommissionerPlayoffSection } from "../playoffs/PlayoffViews";
import { CommissionerDisputesSection } from "../results/ResultsViews";
import { CommissionerScheduleSection } from "../schedule/ScheduleViews";

type CommissionerSection =
  | "archives"
  | "disputes"
  | "overview"
  | "participants"
  | "playoffs"
  | "schedule"
  | "settings";

const PORTAL_SECTIONS: Array<{
  key: CommissionerSection;
  label: string;
  icon: typeof Gauge;
}> = [
  { icon: Gauge, key: "overview", label: "Overview" },
  { icon: Settings, key: "settings", label: "Season Settings" },
  { icon: Users, key: "participants", label: "Participants" },
  { icon: CalendarDays, key: "schedule", label: "Schedule" },
  { icon: ClipboardList, key: "disputes", label: "Disputes" },
  { icon: Trophy, key: "playoffs", label: "Playoffs" },
  { icon: Archive, key: "archives", label: "Archives" }
];

const LAST_COMMISSIONER_PORTAL_PATH_STORAGE_KEY = "psl-last-commissioner-portal-path";
const COMMISSIONER_PORTAL_PATH_PATTERN =
  /^\/commissioner\/seasons\/[^/]+(?:\/(?:archives|disputes|participants|playoffs|schedule|settings))?$/;

export function CommissionerPortalPage() {
  const { seasonId, section } = useParams();
  const activeSection = normalizeSection(section);
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [participants, setParticipants] = useState<SeasonParticipantsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (!seasonId && readStoredCommissionerPortalPath()) {
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    setError(null);
    const loadPortal = async () => {
      if (seasonId) {
        const [loadedSeason, loadedParticipants] = await Promise.all([
          loadSeason(seasonId),
          loadSeasonParticipants(seasonId)
        ]);
        return { participants: loadedParticipants, season: loadedSeason };
      }

      const focus = await loadCommissionerSeasonFocus();
      if (focus.season === null) {
        return { participants: null, season: null };
      }
      const loadedParticipants = await loadSeasonParticipants(focus.season.id);
      return { participants: loadedParticipants, season: focus.season };
    };

    void loadPortal()
      .then((loaded) => {
        if (isMounted) {
          setSeason(loaded.season);
          setParticipants(loaded.participants);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setSeason(null);
          setParticipants(null);
          setError(safePortalError(caught, "We could not load this Commissioner portal."));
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
  }, [seasonId]);

  useEffect(() => {
    if (seasonId && season) {
      storeCommissionerPortalPath(seasonId, activeSection);
    } else if (season) {
      storeCommissionerPortalPath(season.id, activeSection);
    }
  }, [activeSection, season, seasonId]);

  const context = useMemo(
    () => ({
      participants,
      season
    }),
    [participants, season]
  );
  const storedCommissionerPath = seasonId ? null : readStoredCommissionerPortalPath();
  const focusedSeasonId = seasonId ?? season?.id;

  if (storedCommissionerPath) {
    return <Navigate replace to={storedCommissionerPath} />;
  }

  return (
    <section className="section psl-page-section psl-commissioner-page">
      <div className="psl-commissioner-header">
        <div>
          <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Commissioner</p>
          <h1>Commissioner portal</h1>
        </div>
      </div>

      {error ? <div className="notification is-warning is-light">{error}</div> : null}

      <div className="psl-commissioner-workspace">
        <PortalSidePanel
          activeSection={activeSection}
          hasSeason={Boolean(focusedSeasonId)}
          seasonId={focusedSeasonId}
        />
        <main className="psl-commissioner-content">
          {isLoading ? (
            <div className="notification is-info is-light" role="status">
              Loading Commissioner portal...
            </div>
          ) : (
            <PortalSection
              activeSection={activeSection}
              context={context}
              seasonId={focusedSeasonId}
            />
          )}
        </main>
      </div>
    </section>
  );
}

function PortalSidePanel({
  activeSection,
  hasSeason,
  seasonId
}: {
  activeSection: CommissionerSection;
  hasSeason: boolean;
  seasonId?: string;
}) {
  return (
    <aside className="psl-commissioner-sidebar" aria-label="Commissioner portal sections">
      {PORTAL_SECTIONS.map((item) => {
        const Icon = item.icon;
        const isActive = activeSection === item.key;
        const path = seasonId
          ? `/commissioner/seasons/${encodeURIComponent(seasonId)}${
              item.key === "overview" ? "" : `/${item.key}`
            }`
          : "/commissioner";

        if (!hasSeason && item.key !== "overview") {
          return (
            <button
              aria-disabled="true"
              className="psl-commissioner-sidebar-item"
              disabled
              key={item.key}
              type="button"
            >
              <Icon aria-hidden="true" size={17} />
              <span>{item.label}</span>
            </button>
          );
        }

        return (
          <NavLink
            aria-current={isActive ? "page" : undefined}
            className={`psl-commissioner-sidebar-item ${isActive ? "is-active" : ""}`}
            key={item.key}
            to={path}
          >
            <Icon aria-hidden="true" size={17} />
            <span>{item.label}</span>
          </NavLink>
        );
      })}
    </aside>
  );
}

function PortalSection({
  activeSection,
  context,
  seasonId
}: {
  activeSection: CommissionerSection;
  context: { participants: SeasonParticipantsResponse | null; season: SeasonDetail | null };
  seasonId?: string;
}) {
  if (!seasonId) {
    return <NoSeasonSelected />;
  }

  if (!context.season) {
    return (
      <div className="notification is-warning is-light">
        We could not load this season workspace.
      </div>
    );
  }

  if (activeSection === "settings") {
    return <SeasonSettingsSection season={context.season} />;
  }

  if (activeSection === "participants") {
    return (
      <ParticipantsSection
        invites={context.participants?.pendingInvites ?? []}
        joinRequests={context.participants?.pendingJoinRequests ?? []}
        participants={context.participants?.items ?? []}
        season={context.season}
      />
    );
  }

  if (activeSection === "schedule") {
    return (
      <CommissionerScheduleSection
        participants={context.participants?.items ?? []}
        season={context.season}
      />
    );
  }

  if (activeSection === "disputes") {
    return <CommissionerDisputesSection season={context.season} />;
  }

  if (activeSection === "playoffs") {
    return (
      <CommissionerPlayoffSection
        participants={context.participants?.items ?? []}
        season={context.season}
      />
    );
  }

  if (activeSection === "archives") {
    return <ArchivesSection season={context.season} />;
  }

  return (
    <OverviewSection
      participants={context.participants}
      season={context.season}
    />
  );
}

function NoSeasonSelected() {
  return (
    <div className="psl-commissioner-section-stack">
      <section
        className="notification is-info is-light psl-commissioner-empty-state"
        aria-labelledby="commissioner-no-current-season-heading"
      >
        <div>
          <h2 className="title is-4" id="commissioner-no-current-season-heading">
            No current season
          </h2>
          <p>
            No active, upcoming, or archived Commissioner season is available for this workspace.
          </p>
        </div>
      </section>
    </div>
  );
}

function OverviewSection({
  participants,
  season
}: {
  participants: SeasonParticipantsResponse | null;
  season: SeasonDetail;
}) {
  const readiness = readinessItems(season);
  const alerts = seasonAlerts(season);
  return (
    <div className="psl-commissioner-section-stack">
      <SeasonFocusHeader season={season} />
      <section className="psl-commissioner-panel" aria-labelledby="commissioner-overview-heading">
        <div className="psl-section-header">
          <div>
            <h2 className="title is-4" id="commissioner-overview-heading">
              Overview
            </h2>
            <p className="subtitle is-6">{formatLifecyclePhase(season.lifecyclePhase)}</p>
          </div>
          <Link className="button is-light" to={`/seasons/${encodeURIComponent(season.id)}`}>
            <ExternalLink aria-hidden="true" size={18} />
            <span>Open season page</span>
          </Link>
        </div>

        <div className="psl-commissioner-metrics">
          <Metric label="Selected set" value={selectedSetLabel(season)} />
          <Metric
            label="Regular season"
            value={`${formatDateValue(season.seasonStartDate)} to ${formatDateValue(
              season.seasonEndDate
            )}`}
          />
          <Metric
            label="Playoffs"
            value={`${formatDateValue(season.playoffStartDate)} to ${formatDateValue(
              season.playoffEndDate
            )}`}
          />
          <Metric
            label="Participants"
            value={`${season.activeParticipantCount}/${season.participantLimit} active`}
          />
          <Metric label="Pending invites" value={String(season.pendingInviteCount)} />
          <Metric label="Pending requests" value={String(season.pendingJoinRequestCount)} />
        </div>
      </section>

      <section className="psl-commissioner-panel" aria-labelledby="commissioner-readiness-heading">
        <h2 className="title is-5" id="commissioner-readiness-heading">
          Publish readiness
        </h2>
        <div className="psl-commissioner-checklist">
          {readiness.map((item) => (
            <ChecklistItem key={item.label} complete={item.complete} label={item.label} />
          ))}
        </div>
      </section>

      <section className="psl-commissioner-panel" aria-labelledby="commissioner-alerts-heading">
        <h2 className="title is-5" id="commissioner-alerts-heading">
          Alerts
        </h2>
        {alerts.length === 0 ? (
          <div className="notification is-success is-light">No blocking season alerts.</div>
        ) : (
          <div className="psl-commissioner-alert-list">
            {alerts.map((alert) => (
              <AlertItem key={alert} message={alert} />
            ))}
          </div>
        )}
      </section>

      <section className="psl-commissioner-panel" aria-labelledby="commissioner-quick-links-heading">
        <h2 className="title is-5" id="commissioner-quick-links-heading">
          Quick links
        </h2>
        <div className="psl-commissioner-quick-links">
          <QuickLink section="settings" season={season} title="Season Settings" />
          <QuickLink section="participants" season={season} title="Participants" />
          <QuickLink section="archives" season={season} title="Archives" />
          <QuickLink section="schedule" season={season} title="Schedule" />
          <QuickLink section="disputes" season={season} title="Disputes" />
          <QuickLink section="playoffs" season={season} title="Playoffs" />
        </div>
      </section>

      {participants ? (
        <p className="psl-commissioner-footnote">
          Participation cutoff: {formatDateValue(participants.capabilities.joinRequestCutoffDate)}
        </p>
      ) : null}
    </div>
  );
}

function SeasonSettingsSection({ season }: { season: SeasonDetail }) {
  return (
    <div className="psl-commissioner-section-stack">
      <SeasonFocusHeader season={season} />
      <section className="psl-commissioner-panel" aria-labelledby="commissioner-settings-heading">
        <div className="psl-section-header">
          <div>
            <h2 className="title is-4" id="commissioner-settings-heading">
              Season Settings
            </h2>
            <p className="subtitle is-6">Lifecycle, dates, policy, and playoff setup.</p>
          </div>
          <Link className="button is-primary" to={`/seasons/${encodeURIComponent(season.id)}`}>
            <Settings aria-hidden="true" size={18} />
            <span>Edit settings</span>
          </Link>
        </div>

        <div className="psl-commissioner-settings-grid">
          <SettingGroup
            title="Lifecycle and archive"
            rows={[
              ["Status", season.status],
              ["Phase", formatLifecyclePhase(season.lifecyclePhase)],
              ["Publish", season.canPublish ? "Ready" : "Blocked"],
              ["Archive", season.canArchive ? "Ready" : "Not ready"],
              ["Auto-archive due", formatDateValue(season.autoArchiveDueAt)]
            ]}
          />
          <SettingGroup
            title="Selected set"
            rows={[
              ["Set", selectedSetLabel(season)],
              ["Locked after publish", season.status === "draft" ? "No" : "Yes"]
            ]}
          />
          <SettingGroup
            title="Dates and weeks"
            rows={[
              ["Start", formatDateValue(season.seasonStartDate)],
              ["Regular season end", formatDateValue(season.seasonEndDate)],
              ["Week start", formatLifecyclePhase(season.weekStartDay)],
              ["Rules timezone", season.businessTimezone]
            ]}
          />
          <SettingGroup
            title="Invite and join policy"
            rows={[
              ["Policy", formatJoinPolicy(season.joinPolicy)],
              ["Participant limit", String(season.participantLimit)],
              ["Active participants", String(season.activeParticipantCount)]
            ]}
          />
          <SettingGroup
            title="Playoff settings"
            rows={[
              ["Format", "Single elimination"],
              ["Slots", String(season.playoffSlots)],
              ["Start", formatDateValue(season.playoffStartDate)],
              ["End", formatDateValue(season.playoffEndDate)]
            ]}
          />
        </div>
      </section>
    </div>
  );
}

function ParticipantsSection({
  invites,
  joinRequests,
  participants,
  season
}: {
  invites: SeasonInvite[];
  joinRequests: SeasonJoinRequest[];
  participants: SeasonParticipant[];
  season: SeasonDetail;
}) {
  return (
    <div className="psl-commissioner-section-stack">
      <SeasonFocusHeader season={season} />
      <section className="psl-commissioner-panel" aria-labelledby="commissioner-participants-heading">
        <div className="psl-section-header">
          <div>
            <h2 className="title is-4" id="commissioner-participants-heading">
              Participants
            </h2>
            <p className="subtitle is-6">
              {season.activeParticipantCount}/{season.participantLimit} active,{" "}
              {season.pendingInviteCount} invites, {season.pendingJoinRequestCount} requests
            </p>
          </div>
          <Link className="button is-primary" to={`/seasons/${encodeURIComponent(season.id)}`}>
            <Users aria-hidden="true" size={18} />
            <span>Manage participants</span>
          </Link>
        </div>

        <ParticipantList participants={participants} />
        <PendingInviteList invites={invites} />
        <PendingJoinRequestList joinRequests={joinRequests} />
      </section>
    </div>
  );
}

function ArchivesSection({ season }: { season: SeasonDetail }) {
  return (
    <div className="psl-commissioner-section-stack">
      <SeasonFocusHeader season={season} />
      <section className="psl-commissioner-panel" aria-labelledby="commissioner-archives-heading">
        <div className="psl-section-header">
          <div>
            <h2 className="title is-4" id="commissioner-archives-heading">
              Archives
            </h2>
            <p className="subtitle is-6">Prior seasons and snapshot states.</p>
          </div>
        </div>

        {season.status === "archived" ? (
          <article className="psl-commissioner-archive-item">
            <div>
              <h3 className="title is-5">{season.name}</h3>
              <p>{selectedSetLabel(season)}</p>
            </div>
            <SnapshotStatusList season={season} />
            <Link className="button is-light" to={`/seasons/${encodeURIComponent(season.id)}`}>
              <History aria-hidden="true" size={18} />
              <span>Open archive details</span>
            </Link>
          </article>
        ) : (
          <div className="notification is-light">
            No archived seasons are available in this portal view.
          </div>
        )}
      </section>
    </div>
  );
}

function PlaceholderSection({
  icon: Icon,
  summary,
  title
}: {
  icon: typeof Gauge;
  summary: string;
  title: string;
}) {
  return (
    <section className="psl-commissioner-panel" aria-labelledby={`commissioner-${title}-heading`}>
      <div className="psl-commissioner-placeholder">
        <Icon aria-hidden="true" size={28} />
        <div>
          <h2 className="title is-4" id={`commissioner-${title}-heading`}>
            {title}
          </h2>
          <p>{summary}</p>
        </div>
      </div>
    </section>
  );
}

function SeasonFocusHeader({ season }: { season: SeasonDetail }) {
  return (
    <section className="psl-commissioner-focus" aria-label="Focused season">
      <div>
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Season focus</p>
        <h2 className="title is-3">{season.name}</h2>
      </div>
      <div className="tags">
        <span className="tag is-info is-light">{formatLifecyclePhase(season.lifecyclePhase)}</span>
        <span className="tag is-light">{season.status}</span>
      </div>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="psl-commissioner-metric">
      <p className="heading">{label}</p>
      <p>{value}</p>
    </div>
  );
}

function ChecklistItem({ complete, label }: { complete: boolean; label: string }) {
  const Icon = complete ? CheckCircle2 : XCircle;
  return (
    <div className={`psl-commissioner-check ${complete ? "is-complete" : "is-incomplete"}`}>
      <Icon aria-hidden="true" size={18} />
      <span>{label}</span>
    </div>
  );
}

function AlertItem({ message }: { message: string }) {
  return (
    <div className="psl-commissioner-alert">
      <AlertTriangle aria-hidden="true" size={18} />
      <span>{message}</span>
    </div>
  );
}

function QuickLink({
  season,
  section,
  title
}: {
  season: SeasonDetail;
  section: CommissionerSection;
  title: string;
}) {
  const href = `/commissioner/seasons/${encodeURIComponent(season.id)}${
    section === "overview" ? "" : `/${section}`
  }`;
  return (
    <Link className="button is-light" to={href}>
      <span>{title}</span>
    </Link>
  );
}

function SettingGroup({ rows, title }: { rows: string[][]; title: string }) {
  return (
    <article className="psl-commissioner-setting-group">
      <h3 className="title is-6">{title}</h3>
      <dl>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </article>
  );
}

function ParticipantList({ participants }: { participants: SeasonParticipant[] }) {
  return (
    <section className="psl-commissioner-subsection" aria-labelledby="active-participants-heading">
      <h3 className="title is-5" id="active-participants-heading">
        Active participants
      </h3>
      {participants.length === 0 ? (
        <div className="notification is-light">No active season participants found.</div>
      ) : (
        <div className="psl-commissioner-person-list">
          {participants.map((participant) => (
            <article className="psl-commissioner-person" key={participant.id}>
              <div>
                <h4>{participant.user.displayName ?? participant.user.username}</h4>
                <p>{participant.role}</p>
              </div>
              <span className="tag is-light">{participant.status}</span>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function PendingInviteList({ invites }: { invites: SeasonInvite[] }) {
  return (
    <section className="psl-commissioner-subsection" aria-labelledby="pending-invites-heading">
      <h3 className="title is-5" id="pending-invites-heading">
        Pending invitations
      </h3>
      {invites.length === 0 ? (
        <div className="notification is-light">No pending invitations.</div>
      ) : (
        <div className="psl-commissioner-person-list">
          {invites.map((invite) => (
            <article className="psl-commissioner-person" key={invite.id}>
              <div>
                <h4>{invite.invitee.displayName ?? invite.invitee.username}</h4>
                <p>Expires {formatDateTime(invite.expiresAt)}</p>
              </div>
              <span className="tag is-warning is-light">{invite.status}</span>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function PendingJoinRequestList({ joinRequests }: { joinRequests: SeasonJoinRequest[] }) {
  return (
    <section className="psl-commissioner-subsection" aria-labelledby="pending-requests-heading">
      <h3 className="title is-5" id="pending-requests-heading">
        Pending join requests
      </h3>
      {joinRequests.length === 0 ? (
        <div className="notification is-light">No pending join requests.</div>
      ) : (
        <div className="psl-commissioner-person-list">
          {joinRequests.map((joinRequest) => (
            <article className="psl-commissioner-person" key={joinRequest.id}>
              <div>
                <h4>{joinRequest.requester?.displayName ?? joinRequest.requester?.username ?? "Requester"}</h4>
                <p>{joinRequest.requestNote ?? "No note provided."}</p>
              </div>
              <span className="tag is-info is-light">{joinRequest.status}</span>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function SnapshotStatusList({ season }: { season: SeasonDetail }) {
  return (
    <div className="psl-commissioner-snapshot-list">
      <ChecklistItem
        complete={season.status === "archived"}
        label="Regular-season snapshot"
      />
      <ChecklistItem complete={season.status === "archived"} label="Playoff snapshot" />
    </div>
  );
}

function readinessItems(season: SeasonDetail): Array<{ complete: boolean; label: string }> {
  return [
    { complete: season.name.trim().length > 0, label: "Season name" },
    { complete: season.selectedSet !== null, label: "Selected set" },
    { complete: Boolean(season.seasonStartDate), label: "Start date" },
    { complete: Boolean(season.seasonEndDate), label: "Regular season end date" },
    { complete: Boolean(season.weekStartDay), label: "Week start day" },
    { complete: Boolean(season.joinPolicy), label: "Invite and join policy" },
    { complete: Boolean(season.playoffStartDate), label: "Playoff start date" },
    { complete: isPowerOfTwo(season.playoffSlots), label: "Power-of-two playoff slots" }
  ];
}

function seasonAlerts(season: SeasonDetail): string[] {
  const alerts = season.publishBlockers.map((blocker) => `${formatPublishBlocker(blocker)} required.`);

  if (
    season.seasonStartDate &&
    season.seasonEndDate &&
    season.seasonEndDate < season.seasonStartDate
  ) {
    alerts.push("Regular season end date is before the start date.");
  }

  if (
    season.playoffStartDate &&
    season.seasonEndDate &&
    season.playoffStartDate < season.seasonEndDate
  ) {
    alerts.push("Playoff start date is before the regular season end date.");
  }

  if (season.canArchive) {
    alerts.push("Season is ready to archive.");
  }

  if (season.autoArchiveDueAt) {
    alerts.push(`Auto-archive is due ${formatDateValue(season.autoArchiveDueAt)}.`);
  }

  return alerts;
}

function normalizeSection(value: string | undefined): CommissionerSection {
  if (
    value === "archives" ||
    value === "disputes" ||
    value === "participants" ||
    value === "playoffs" ||
    value === "schedule" ||
    value === "settings"
  ) {
    return value;
  }
  return "overview";
}

function buildCommissionerPortalPath(seasonId: string, section: CommissionerSection): string {
  const seasonPath = `/commissioner/seasons/${encodeURIComponent(seasonId)}`;
  return section === "overview" ? seasonPath : `${seasonPath}/${section}`;
}

function storeCommissionerPortalPath(seasonId: string, section: CommissionerSection) {
  try {
    window.localStorage.setItem(
      LAST_COMMISSIONER_PORTAL_PATH_STORAGE_KEY,
      buildCommissionerPortalPath(seasonId, section)
    );
  } catch {
    // Restoring the last workspace is a navigation convenience.
  }
}

function readStoredCommissionerPortalPath(): string | null {
  try {
    const storedPath = window.localStorage.getItem(LAST_COMMISSIONER_PORTAL_PATH_STORAGE_KEY);
    return storedPath && COMMISSIONER_PORTAL_PATH_PATTERN.test(storedPath) ? storedPath : null;
  } catch {
    return null;
  }
}

function selectedSetLabel(season: SeasonDetail): string {
  return season.selectedSet
    ? `${season.selectedSet.name} (${season.selectedSet.code.toUpperCase()})`
    : "Not selected";
}

function formatDateValue(value: string | null): string {
  return value ?? "Not set";
}

function formatDateTime(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleString();
}

function formatJoinPolicy(value: string): string {
  return {
    invite_only: "Invite only",
    open: "Open",
    request_to_join: "Request to join"
  }[value] ?? formatLifecyclePhase(value);
}

function formatLifecyclePhase(value: string): string {
  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function formatPublishBlocker(value: string): string {
  return formatLifecyclePhase(value.replace(/_required$/, ""));
}

function isPowerOfTwo(value: number): boolean {
  return value > 1 && (value & (value - 1)) === 0;
}

function safePortalError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}
