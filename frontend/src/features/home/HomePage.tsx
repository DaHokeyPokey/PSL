import { useEffect, useId, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import { loadProfile, type ProfileCurrentSeason } from "../../api/profile";
import {
  listNotifications,
  loadSeasonSchedule,
  type ScheduleMatch,
  type SeasonNotification,
  type SeasonSchedule
} from "../../api/seasons";
import { currentOrUpcomingSeason, useAuthSession } from "../../app/AuthSessionContext";
import { addDays, formatAgreedMatchTime, formatDate, formatLocalDate, formatShortDate } from "../../app/formatTime";
import { winnerFirstScore } from "../../app/matchScore";
import { slotPlayerName } from "../../app/playerName";
import { todayDateString } from "../../app/sandboxClock";
import {
  ADMIN_PORTAL_PERMISSIONS,
  COMMISSIONER_PORTAL_PERMISSIONS,
  hasAnyPermission
} from "../../auth/permissions";
import { MagicSymbol, type MagicSymbolClass, type MagicSymbolToneClass } from "../../components/MagicSymbol";
import { PlayerAvatar } from "../../components/PlayerAvatar";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { useWeeklyAdd } from "../decks/useWeeklyAdd";
import { formatLifecyclePhase } from "../seasons/seasonSettings";

interface HomeTile {
  description: string;
  manaIcon: MagicSymbolClass;
  manaClass: MagicSymbolToneClass;
  path: string;
  title: string;
  unreadBadge?: string;
}

type SeasonLoad = { status: "loading" } | { status: "error" } | { status: "loaded"; season: ProfileCurrentSeason };
// The current season's schedule; null when the season has none, or the viewer has no current season.
type ScheduleLoad = "loading" | "error" | SeasonSchedule | null;
type HomeWeek = { count: number; roundNumber: number; roundStartDate: string | null };

export function HomePage() {
  const session = useAuthSession();
  const [seasonLoad, setSeasonLoad] = useState<SeasonLoad>({ status: "loading" });
  // Bumped by Try again, so the profile loads again (#744).
  const [profileLoadKey, setProfileLoadKey] = useState(0);
  const [schedule, setSchedule] = useState<ScheduleLoad>("loading");
  const [notifications, setNotifications] = useState<{ items: SeasonNotification[]; hasMore: boolean } | null>(null);

  useEffect(() => {
    if (session.status !== "authenticated") {
      return;
    }

    let isMounted = true;
    setSeasonLoad({ status: "loading" });
    setSchedule("loading");

    void loadProfile()
      .then(async (profile) => {
        if (!isMounted) {
          return;
        }
        const { currentSeason } = profile;
        setSeasonLoad({ status: "loaded", season: currentSeason });
        if (currentSeason.state !== "current" || !currentSeason.seasonId) {
          setSchedule(null);
          return;
        }
        // Your match and the band's week read this week from the schedule, not the profile's next opponent (#708).
        const loaded = await loadSeasonSchedule(currentSeason.seasonId).catch((caught: unknown) =>
          caught instanceof ApiClientError && caught.code === "schedule_not_found" ? null : ("error" as const)
        );
        if (isMounted) {
          setSchedule(loaded);
        }
      })
      .catch(() => {
        if (isMounted) {
          setSeasonLoad({ status: "error" });
        }
      });

    return () => {
      isMounted = false;
    };
  }, [session.status, profileLoadKey]);

  useEffect(() => {
    if (session.status !== "authenticated") {
      return;
    }

    let isMounted = true;
    void listNotifications({ status: "unread" })
      .then(({ items, pagination }) => {
        if (isMounted) {
          setNotifications({ items, hasMore: pagination.hasMore });
        }
      })
      .catch(() => {
        if (isMounted) {
          setNotifications(null);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [session.status]);

  const season = seasonLoad.status === "loaded" ? seasonLoad.season : null;
  // Only a player in the season has a record; an admin viewing a season they aren't in has none ("Admin access.").
  const playingSeasonId =
    season?.state === "current" && season.currentRecord !== null ? (season.seasonId ?? undefined) : undefined;
  // The season workspace's Weekly Add: the same open rules, window and in-page fallback (#742).
  const weeklyAdd = useWeeklyAdd(playingSeasonId, season?.seasonName ?? null);
  const leaveWarning = useUnsavedChangesWarning(weeklyAdd.isDirty, "this Weekly Add");

  if (session.status !== "authenticated") {
    return null;
  }

  const userId = session.user.id;
  const week = schedule !== null && typeof schedule === "object" ? currentWeek(schedule) : null;
  // Only the first page is loaded, so more than that shows as "25+" (#641).
  const unreadBadge =
    notifications === null || notifications.items.length === 0
      ? ""
      : `${notifications.items.length}${notifications.hasMore ? "+" : ""}`;
  const canUseCommissionerPortal = hasAnyPermission(
    session.user.permissions,
    COMMISSIONER_PORTAL_PERMISSIONS
  ) || hasAnyPermission(session.user.permissions, ADMIN_PORTAL_PERMISSIONS);
  const canUseAdminPortal = hasAnyPermission(session.user.permissions, ADMIN_PORTAL_PERMISSIONS);
  const tiles: HomeTile[] = [
    {
      description: "Your stats, decks, notifications and settings.",
      manaIcon: "ms-w",
      manaClass: "mana-white",
      path: "/profile",
      title: "Profile",
      unreadBadge
    },
    {
      description: "Your card pool and decks.",
      manaIcon: "ms-r",
      manaClass: "mana-red",
      path: "/vault",
      title: "Vault / Deck Builder"
    }
  ];

  if (canUseCommissionerPortal) {
    tiles.push({
      description: "Seasons, schedules, rules and rulings.",
      manaIcon: "ms-c",
      manaClass: "mana-commander",
      path: "/commissioner",
      title: "Commissioner"
    });
  }

  if (canUseAdminPortal) {
    tiles.push({
      description: "Users, roles, settings and sync.",
      manaIcon: "ms-planeswalker",
      manaClass: "mana-planeswalker",
      path: "/admin",
      title: "Admin"
    });
  }

  return (
    // Not psl-page-section: its muted paragraph color would win over the band's and the cards' own colors.
    <section className="section psl-home-page">
      <header className="psl-home-hero">
        <img alt="PSL league symbol" className="psl-home-hero-logo" height="84" src="/psl-symbol.png" width="84" />
        <div>
          {/* The navbar's title is the page's one h1 (#684), so the name here is not a heading. */}
          <p className="psl-home-hero-name">Progressive Sealed League</p>
          <p className="league-subtitle psl-home-hero-tagline">Build your deck. Battle each season. Become a legend.</p>
        </div>
      </header>

      {seasonLoad.status === "loading" ? (
        <div className="psl-home-band psl-home-band-loading" role="status">
          <span className="is-sr-only">Loading your season…</span>
          <span aria-hidden="true" className="psl-home-skeleton" />
          <span aria-hidden="true" className="psl-home-skeleton psl-home-skeleton-long" />
        </div>
      ) : seasonLoad.status === "error" ? (
        <div className="psl-home-band psl-home-band-error" role="alert">
          <p>We couldn&apos;t load your season.</p>
          <button className="button is-small" onClick={() => setProfileLoadKey((key) => key + 1)} type="button">
            Try again
          </button>
        </div>
      ) : (
        <SeasonBand
          isAdmin={session.user.roles.includes("admin")}
          isPlaying={playingSeasonId !== undefined}
          season={seasonLoad.season}
          week={week}
        />
      )}

      {season && playingSeasonId ? (
        <YourWeek
          notifications={notifications?.items ?? null}
          season={season}
          schedule={schedule}
          seasonId={playingSeasonId}
          unreadBadge={unreadBadge}
          userId={userId}
          weeklyAddButton={weeklyAdd.renderButton("psl-home-week-go")}
          week={week}
        />
      ) : null}

      <nav aria-label="League destinations" className="psl-home-destinations">
        <h2 className="psl-home-section-label">Go to</h2>
        <div className="psl-home-tiles">
          {tiles.map((tile) => (
            <Link className={`psl-home-tile ${tile.manaClass}`} key={tile.title} to={tile.path}>
              <MagicSymbol className={`psl-home-tile-symbol ${tile.manaClass}`} symbolClass={tile.manaIcon} />
              <span className="psl-home-tile-heading">
                <span className="psl-home-tile-title">{tile.title}</span>
                <UnreadBadge count={tile.unreadBadge ?? ""} />
              </span>
              <span className="psl-home-tile-copy">{tile.description}</span>
            </Link>
          ))}
        </div>
      </nav>
      {weeklyAdd.dialogs}
      {leaveWarning}
    </section>
  );
}

function SeasonBand({
  isAdmin,
  isPlaying,
  season,
  week
}: {
  isAdmin: boolean;
  isPlaying: boolean;
  season: ProfileCurrentSeason;
  week: HomeWeek | null;
}) {
  const titleId = useId();
  // The top bar's helper, so the band, the Season link and the menu's Season entry open the same season (#470).
  const link = currentOrUpcomingSeason(season);
  const linkState = { seasonName: season.seasonName };

  if (season.state !== "current" && season.state !== "upcoming") {
    return (
      <section aria-labelledby={titleId} className="psl-home-season">
        <div className="psl-home-band psl-home-band-none">
          <span aria-hidden="true" className="psl-home-band-emblem">
            PSL
          </span>
          <div className="psl-home-band-copy">
            <p className="psl-home-band-eyebrow">Seasons</p>
            <h2 className="psl-home-band-title" id={titleId}>
              You&apos;re not in a season right now
            </h2>
            <p className="psl-home-band-detail">
              When a commissioner invites you, the invite shows in your notifications.
            </p>
          </div>
        </div>
      </section>
    );
  }

  const isUpcoming = season.state === "upcoming";
  // The profile gives a player an upcoming season only when they joined it; an admin gets the next one either way (#743).
  const eyebrow = !isUpcoming ? "Current season" : isAdmin ? "Upcoming season" : "Your next season";
  const weekLabel = week ? `Week ${week.roundNumber} of ${week.count}` : null;
  const weekDates = week?.roundStartDate
    ? `${formatShortDate(week.roundStartDate)} – ${formatShortDate(addDays(week.roundStartDate, 6))}`
    : null;
  const stage = season.seasonProgress?.matches.some((match) => match.isPlayoff) ? "Playoffs" : "Regular season";
  const detail = isUpcoming
    ? season.startDate
      ? `Starts ${formatDate(season.startDate)}`
      : null
    : isPlaying
      ? [stage, weekLabel, weekDates].filter(Boolean).join(" · ")
      : [weekLabel, "You're not playing; you can view it as an admin"].filter(Boolean).join(" · ");

  return (
    <section aria-labelledby={titleId} className="psl-home-season">
      <div className={`psl-home-band${isUpcoming ? " psl-home-band-upcoming" : ""}`}>
        <span aria-hidden="true" className="psl-home-band-emblem">
          {season.allowedSet?.code.toUpperCase() ?? "PSL"}
        </span>
        <div className="psl-home-band-copy">
          <p className="psl-home-band-eyebrow">{eyebrow}</p>
          <h2 className="psl-home-band-title" id={titleId}>
            {season.seasonName ?? (isUpcoming ? "Upcoming season" : "Current season")}
          </h2>
          {detail ? <p className="psl-home-band-detail">{detail}</p> : null}
        </div>
        {isPlaying ? <span className="psl-home-band-chip">Active</span> : null}
        {link ? (
          <Link
            className="button is-primary psl-home-band-action"
            state={linkState}
            to={`/seasons/${link.seasonId}`}
          >
            {isUpcoming ? "View season" : "Continue season"}
            <span aria-hidden="true"> ›</span>
          </Link>
        ) : null}
      </div>
      {isUpcoming ? (
        <dl className="psl-home-season-facts">
          <div>
            <dt>Set</dt>
            <dd>{season.allowedSetDisplay ?? season.allowedSet?.name ?? "Not set"}</dd>
          </div>
          <div>
            <dt>Deck size</dt>
            <dd>{season.deckSize ?? "Not set"}</dd>
          </div>
          <div>
            <dt>Player limit</dt>
            <dd>{season.participantLimit ?? "Not set"}</dd>
          </div>
        </dl>
      ) : null}
    </section>
  );
}

function YourWeek({
  notifications,
  season,
  schedule,
  seasonId,
  unreadBadge,
  userId,
  weeklyAddButton,
  week
}: {
  notifications: SeasonNotification[] | null;
  season: ProfileCurrentSeason;
  schedule: ScheduleLoad;
  seasonId: string;
  unreadBadge: string;
  userId: string;
  weeklyAddButton: ReactNode;
  week: HomeWeek | null;
}) {
  const headingId = useId();
  const linkState = { seasonName: season.seasonName };
  const [rank, field] = season.currentStanding?.split(" of ") ?? [];
  const record = [season.currentRecord, season.currentWinRate ? `${season.currentWinRate} win rate` : null]
    .filter(Boolean)
    .join(" · ");
  // The profile's Packs Remaining, "3 packs (42 cards) left of 16": the packs, as the mockup shows them.
  const packsLeft = season.packsRemaining ? `${season.packsRemaining.split(" (")[0]} left` : "Not available";

  return (
    <section aria-labelledby={headingId} className="psl-home-week-section">
      <h2 className="psl-home-section-label" id={headingId}>
        Your week
      </h2>
      <div className="psl-home-week">
        <MatchCard schedule={schedule} seasonId={seasonId} userId={userId} week={week} />
        <WeekCard title="Standing">
          <p className="psl-home-week-big">
            {rank ? (
              <>
                {rank} <small>{`of ${field}`}</small>
              </>
            ) : (
              "Not ranked yet"
            )}
          </p>
          {record ? <p className="psl-home-week-sub">{record}</p> : null}
          <Link className="psl-home-week-go" state={linkState} to={`/seasons/${seasonId}`}>
            League table<span aria-hidden="true"> ›</span>
          </Link>
        </WeekCard>
        <WeekCard title="Weekly Add">
          <p className="psl-home-week-big">{packsLeft}</p>
          <p className="psl-home-week-sub">For this season</p>
          <div className="psl-home-week-weekly-add">{weeklyAddButton}</div>
        </WeekCard>
        <WeekCard badge={<UnreadBadge count={unreadBadge} />} className="psl-home-week-card-wide" title="Notifications">
          {notifications === null ? null : notifications.length === 0 ? (
            <p className="psl-home-week-sub">No unread notifications.</p>
          ) : (
            <ul className="psl-home-notification-list">
              {notifications.slice(0, 3).map((notification) => (
                <li key={notification.id}>
                  <span className="psl-home-notification-title">{notification.title}</span>
                  {notification.createdAt ? (
                    <time dateTime={notification.createdAt}>{formatLocalDate(notification.createdAt)}</time>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <Link className="psl-home-week-go" to="/profile">
            All notifications<span aria-hidden="true"> ›</span>
          </Link>
        </WeekCard>
      </div>
    </section>
  );
}

function MatchCard({
  schedule,
  seasonId,
  userId,
  week
}: {
  schedule: ScheduleLoad;
  seasonId: string;
  userId: string;
  week: HomeWeek | null;
}) {
  if (schedule === "loading" || schedule === "error") {
    return (
      <WeekCard className="psl-home-week-card-wide" title="Your match">
        <p className="psl-home-week-sub">{schedule === "loading" ? "Loading…" : "Not available"}</p>
      </WeekCard>
    );
  }

  const match =
    schedule && week
      ? schedule.matches.find(
          (candidate) =>
            candidate.roundNumber === week.roundNumber &&
            [candidate.playerOne?.id, candidate.playerTwo?.id, candidate.byePlayer?.id].includes(userId)
        )
      : undefined;

  if (!match || !week) {
    return (
      <WeekCard className="psl-home-week-card-wide" title="Your match">
        <p className="psl-home-week-big">No match this week</p>
      </WeekCard>
    );
  }

  if (match.isBye) {
    return (
      <WeekCard className="psl-home-week-card-wide" title="Your match">
        <p className="psl-home-week-big">Bye this week</p>
        <p className="psl-home-week-sub">{`No match in Week ${week.roundNumber}`}</p>
      </WeekCard>
    );
  }

  const opponent = match.playerOne?.id === userId ? match.playerTwo : match.playerOne;
  const opponentName = slotPlayerName(opponent);
  const { isDue, status, step } = matchStep(match, userId, opponentName);

  return (
    <WeekCard className={`psl-home-week-card-wide${isDue ? " psl-home-week-card-hot" : ""}`} title="Your match">
      <p className="psl-home-week-big">
        <PlayerAvatar className="psl-home-week-avatar" name={opponentName} src={opponent?.avatarUrl ?? null} />
        <span>{`vs ${opponentName}`}</span>
      </p>
      <p className="psl-home-week-sub">
        <span>{`Week ${week.roundNumber}`}</span>
        <span aria-hidden="true"> · </span>
        <span className="psl-home-week-chip">{status}</span>
      </p>
      <Link
        className="psl-home-week-go"
        to={`/seasons/${encodeURIComponent(seasonId)}/matches/${encodeURIComponent(match.id)}`}
      >
        {step}
        <span aria-hidden="true"> ›</span>
      </Link>
    </WeekCard>
  );
}

// The match's state and the player's next step, in the match page's words.
function matchStep(
  match: ScheduleMatch,
  userId: string,
  opponentName: string
): { isDue: boolean; status: string; step: string } {
  const result = match.resultSummary;
  if (result?.status === "confirmed") {
    const score = winnerFirstScore(
      result.winnerUserId,
      match.playerTwo?.id,
      result.playerOneGameWins,
      result.playerTwoGameWins
    );
    return { isDue: false, status: `${result.winnerUserId === userId ? "You" : opponentName} won ${score}`, step: "Open match" };
  }
  if (result?.status === "dispute") {
    return { isDue: false, status: "Disputed", step: "Open match" };
  }
  // shortcut: the schedule doesn't say who entered the result, so Home can't tell "Waiting for {opponent}" from
  // "Confirm or dispute"; the match page says which. Upgrade if the schedule's result summary names the player.
  if (result?.status === "entered") {
    return { isDue: true, status: "Awaiting confirmation", step: "Open match" };
  }
  if (match.status === "forfeit" || match.status === "cancelled") {
    return { isDue: false, status: formatLifecyclePhase(match.status), step: "Open match" };
  }
  const agreedTime = formatAgreedMatchTime(match);
  return agreedTime
    ? { isDue: true, status: agreedTime, step: "Enter the result" }
    : { isDue: true, status: "Time not set", step: "Agree a time" };
}

function WeekCard({
  badge,
  children,
  className = "",
  title
}: {
  badge?: ReactNode;
  children: ReactNode;
  className?: string;
  title: string;
}) {
  const headingId = useId();
  return (
    <article aria-labelledby={headingId} className={`psl-home-week-card ${className}`.trim()}>
      <div className="psl-home-week-key">
        <h3 id={headingId}>{title}</h3>
        {badge}
      </div>
      {children}
    </article>
  );
}

function UnreadBadge({ count }: { count: string }) {
  if (!count) {
    return null;
  }
  // A screen reader skips a plain span's aria-label, so the count is read from hidden words (#684).
  return (
    <span className="psl-home-badge">
      <span aria-hidden="true">{count}</span>
      <span className="is-sr-only">{`${count} unread notification${count === "1" ? "" : "s"}`}</span>
    </span>
  );
}

// The latest week started by today's league date, else the first: the Season page's current week (#514).
function currentWeek(schedule: SeasonSchedule): HomeWeek | null {
  const today = todayDateString();
  const rounds = [...schedule.rounds].sort((first, second) => first.roundNumber - second.roundNumber);
  const round =
    rounds.filter((candidate) => candidate.roundStartDate !== null && candidate.roundStartDate <= today).at(-1) ??
    rounds[0];
  return round ? { count: rounds.length, roundNumber: round.roundNumber, roundStartDate: round.roundStartDate } : null;
}
