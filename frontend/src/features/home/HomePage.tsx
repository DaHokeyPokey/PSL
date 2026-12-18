import { AlertCircle, Bell, Flag, Layers, Trophy, type LucideIcon } from "lucide-react";
import { useEffect, useId, useReducer, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import { loadProfile, type ProfileCurrentSeason } from "../../api/profile";
import {
  listNotifications,
  loadMatchResult,
  loadPlayoffBracket,
  loadSeason,
  loadSeasonSchedule,
  type MatchResult,
  type PlayoffBracket,
  type PlayoffMatch,
  type ScheduleMatch,
  type SchedulePlayer,
  type ScheduleResultSummary,
  type SeasonNotification,
  type SeasonSchedule
} from "../../api/seasons";
import { currentOrUpcomingSeason, useAuthSession } from "../../app/AuthSessionContext";
import {
  addDays,
  agreedMatchStart,
  formatAgreedMatchTime,
  formatLogTime,
  formatMatchDate,
  formatNearbyDate,
  formatRelativeTime
} from "../../app/formatTime";
import { scoreText, winnerFirstScore } from "../../app/matchScore";
import { slotPlayerName } from "../../app/playerName";
import { appNow, todayDateString } from "../../app/sandboxClock";
import {
  ADMIN_PORTAL_PERMISSIONS,
  COMMISSIONER_PORTAL_PERMISSIONS,
  hasAnyPermission
} from "../../auth/permissions";
import { MagicSymbol, type MagicSymbolClass, type MagicSymbolToneClass } from "../../components/MagicSymbol";
import { PlayerAvatar } from "../../components/PlayerAvatar";
import { UnreadBadge, unreadBadgeCount } from "../../components/UnreadBadge";
import { useTimerAt } from "../../components/useTimerAt";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { useWeeklyAdd } from "../decks/useWeeklyAdd";
import { formatLifecyclePhase } from "../seasons/seasonSettings";

interface HomeTile {
  description: string;
  manaIcon: MagicSymbolClass;
  manaClass: MagicSymbolToneClass;
  path: string;
  // The name phones show in its place (frame 4).
  shortTitle?: string;
  title: string;
  unreadBadge?: string;
}

type SeasonLoad = { status: "loading" } | { status: "error" } | { status: "loaded"; season: ProfileCurrentSeason };
// The current season's phase, published schedule and published bracket (null when it has none).
type SeasonPlay = { bracket: PlayoffBracket | null; phase: string; schedule: SeasonSchedule | null };
// null when the viewer has no current season.
type PlayLoad = "loading" | "error" | SeasonPlay | null;
type HomeWeek = { count: number; roundNumber: number; roundStartDate: string | null };
type SeasonStage = "Playoffs" | "Regular season" | "Season over";
// The viewer's match this week, or a line saying why there is none.
type YourMatch =
  | { kind: "match"; label: string; match: ScheduleMatch }
  | { kind: "note"; label: string | null; text: string; detail: string | null };
type UnreadLoad = { items: SeasonNotification[]; hasMore: boolean } | "error" | null;

export function HomePage() {
  const session = useAuthSession();
  const [seasonLoad, setSeasonLoad] = useState<SeasonLoad>({ status: "loading" });
  // Bumped by Try again, so the profile loads again (#744).
  const [profileLoadKey, setProfileLoadKey] = useState(0);
  const [play, setPlay] = useState<PlayLoad>("loading");
  const [notifications, setNotifications] = useState<UnreadLoad>(null);

  useEffect(() => {
    if (session.status !== "authenticated") {
      return;
    }

    let isMounted = true;
    setSeasonLoad({ status: "loading" });
    setPlay("loading");

    void loadProfile()
      .then(async (profile) => {
        if (!isMounted) {
          return;
        }
        const { currentSeason } = profile;
        setSeasonLoad({ status: "loaded", season: currentSeason });
        const { seasonId } = currentSeason;
        if (currentSeason.state !== "current" || !seasonId) {
          setPlay(null);
          return;
        }
        // Your match and the band read this week from the schedule, not the profile's next opponent (#708), and
        // the playoffs from the season's phase and its published bracket, as the match page does.
        const loaded = await Promise.all([
          orNotFound(loadSeasonSchedule(seasonId), "schedule_not_found"),
          loadSeason(seasonId),
          orNotFound(loadPlayoffBracket(seasonId), "playoff_not_found")
        ]).then(
          ([schedule, season, bracket]): PlayLoad => ({ bracket, phase: season.lifecyclePhase, schedule }),
          (): PlayLoad => "error"
        );
        if (isMounted) {
          setPlay(loaded);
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
          setNotifications("error");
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
  const { poolReloadKey } = weeklyAdd;

  // A Weekly Add saved here or in its window changes the packs left: the profile loads again, and the page stays.
  useEffect(() => {
    if (poolReloadKey === 0) {
      return;
    }
    let isCurrent = true;
    void loadProfile().then(
      ({ currentSeason }) => {
        if (isCurrent) {
          setSeasonLoad((shown) =>
            shown.status === "loaded" && shown.season.seasonId === currentSeason.seasonId
              ? { status: "loaded", season: currentSeason }
              : shown
          );
        }
      },
      // The count shown stays; the next save or visit loads it again.
      () => undefined
    );
    return () => {
      isCurrent = false;
    };
  }, [poolReloadKey]);

  if (session.status !== "authenticated") {
    return null;
  }

  const userId = session.user.id;
  const seasonPlay = play !== null && typeof play === "object" ? play : null;
  const stage = seasonPlay ? seasonStage(seasonPlay) : null;
  const week = seasonPlay?.schedule && stage === "Regular season" ? currentWeek(seasonPlay.schedule) : null;
  const yourMatch = seasonPlay && stage ? findYourMatch(seasonPlay, stage, userId, week) : null;
  const unread = notifications !== null && notifications !== "error" ? notifications : null;
  const unreadBadge = unread === null ? "" : unreadBadgeCount(unread.items, unread.hasMore);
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
      shortTitle: "Vault",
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
          {/* Home's one h1, as the mockup's; the navbar's title is not a heading here (D-216, an exception to #684). */}
          <h1 className="psl-home-hero-name">Progressive Sealed League</h1>
          <p className="league-subtitle psl-home-hero-tagline">
            <ShortOnPhones short="Build your deck. Become a legend.">
              Build your deck. Battle each season. Become a legend.
            </ShortOnPhones>
          </p>
        </div>
      </header>

      {seasonLoad.status === "loading" ? (
        // Two bare placeholder lines, as the mockup's frame 3.
        <div className="psl-home-season" role="status">
          <span className="is-sr-only">Loading your season…</span>
          <span aria-hidden="true" className="psl-home-skeleton" />
          <span aria-hidden="true" className="psl-home-skeleton psl-home-skeleton-long" />
        </div>
      ) : seasonLoad.status === "error" ? (
        <div className="psl-match-inline is-error" role="alert">
          <AlertCircle aria-hidden="true" size={16} />
          <span>We couldn&apos;t load your season.</span>
          <button className="button is-small" onClick={() => setProfileLoadKey((key) => key + 1)} type="button">
            Try again
          </button>
        </div>
      ) : (
        <SeasonBand
          isPlaying={playingSeasonId !== undefined}
          playoffLabel={stage === "Playoffs" ? (yourMatch?.label ?? null) : null}
          season={seasonLoad.season}
          stage={stage}
          week={week}
        />
      )}

      {season && playingSeasonId ? (
        <YourWeek
          notifications={unread?.items ?? (notifications === "error" ? "error" : null)}
          season={season}
          seasonId={playingSeasonId}
          unreadBadge={unreadBadge}
          userId={userId}
          weeklyAddButton={weeklyAdd.renderButton(
            "psl-home-week-go",
            <>
              Open Weekly Add<span aria-hidden="true"> ›</span>
            </>
          )}
          yourMatch={play === "loading" || play === "error" ? play : yourMatch}
        />
      ) : null}

      <nav aria-label="League destinations" className="psl-home-destinations">
        <h2 className="psl-home-section-label">Go to</h2>
        <div className="psl-home-tiles">
          {tiles.map((tile) => (
            <Link className={`psl-home-tile ${tile.manaClass}`} key={tile.title} to={tile.path}>
              <MagicSymbol className={`psl-home-tile-symbol ${tile.manaClass}`} symbolClass={tile.manaIcon} />
              <span className="psl-home-tile-heading">
                <span className="psl-home-tile-title">
                  <ShortOnPhones short={tile.shortTitle ?? null}>{tile.title}</ShortOnPhones>
                </span>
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
  isPlaying,
  playoffLabel,
  season,
  stage,
  week
}: {
  isPlaying: boolean;
  playoffLabel: string | null;
  season: ProfileCurrentSeason;
  stage: SeasonStage | null;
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
  // A player who joined only the next season while another runs follows it (#743): frame 3 names the running one, and
  // shows the facts only for the Upcoming season (#791, D-228).
  const runningSeasonName = isUpcoming ? season.runningSeasonName : null;
  const eyebrow = !isUpcoming ? "Current season" : runningSeasonName ? "Your next season" : "Upcoming season";
  // Only the regular season has a current week; the playoffs name the viewer's playoff match instead.
  const isRegularSeason = stage === "Regular season";
  const weekLabel = week && isRegularSeason ? `Week ${week.roundNumber} of ${week.count}` : null;
  const weekDates =
    week?.roundStartDate && isRegularSeason
      ? `${formatMatchDate(week.roundStartDate)} – ${formatMatchDate(addDays(week.roundStartDate, 6))}`
      : null;
  const detail = isUpcoming
    ? [
        season.startDate ? `Starts ${formatNearbyDate(season.startDate, todayDateString())}` : null,
        runningSeasonName ? `${runningSeasonName} is running now` : null
      ]
        .filter(Boolean)
        .join(" · ")
    : isPlaying
      ? [stage, playoffLabel, weekLabel, weekDates].filter(Boolean).join(" · ")
      : [isRegularSeason ? weekLabel : stage, "You're not playing; you can view it as an admin"].filter(Boolean).join(" · ");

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
          {detail ? (
            <p className="psl-home-band-detail">
              {/* Phones show a player's week alone (frame 4). */}
              <ShortOnPhones short={isPlaying ? weekLabel : null}>{detail}</ShortOnPhones>
            </p>
          ) : null}
        </div>
        {/* The profile can still give a record once the playoff window is over; that season isn't Active. */}
        {isPlaying && stage !== "Season over" ? <span className="psl-home-band-chip">Active</span> : null}
        {link ? (
          <Link
            className="button is-primary is-medium psl-home-band-action"
            state={linkState}
            to={`/seasons/${link.seasonId}`}
          >
            {/* One flex item, so the arrow sits a plain space after the words, not the button's gap away (#791). */}
            <span>
              {isUpcoming ? "View season" : "Continue season"}
              <span aria-hidden="true"> ›</span>
            </span>
          </Link>
        ) : null}
      </div>
      {isUpcoming && !runningSeasonName ? (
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
  seasonId,
  unreadBadge,
  userId,
  weeklyAddButton,
  yourMatch
}: {
  notifications: SeasonNotification[] | "error" | null;
  season: ProfileCurrentSeason;
  seasonId: string;
  unreadBadge: string;
  userId: string;
  weeklyAddButton: ReactNode;
  yourMatch: YourMatch | "loading" | "error" | null;
}) {
  const headingId = useId();
  const linkState = { seasonName: season.seasonName };
  const [rank, field] = season.currentStanding?.split(" of ") ?? [];
  const score = season.currentRecord ? scoreText(season.currentRecord) : null;
  const record = [score, season.currentWinRate ? `${season.currentWinRate} win rate` : null]
    .filter(Boolean)
    .join(" · ");
  // The profile's Packs Remaining, "3 packs (42 cards) left of 16": the packs, as the mockup shows them.
  const packs = season.packsRemaining?.split(" (")[0] ?? null;

  return (
    <section aria-labelledby={headingId} className="psl-home-week-section">
      <h2 className="psl-home-section-label" id={headingId}>
        Your week
      </h2>
      <div className="psl-home-week">
        {yourMatch !== null && typeof yourMatch === "object" && yourMatch.kind === "match" ? (
          <MatchCard label={yourMatch.label} match={yourMatch.match} seasonId={seasonId} userId={userId} />
        ) : (
          <WeekCard className="psl-home-week-card-wide" icon={Flag} title="Your match">
            {yourMatch === "loading" || yourMatch === "error" || yourMatch === null ? (
              <p className="psl-home-week-sub">{yourMatch === "loading" ? "Loading…" : "Not available"}</p>
            ) : (
              <>
                <p className="psl-home-week-big">{yourMatch.text}</p>
                {yourMatch.detail ? <p className="psl-home-week-sub">{yourMatch.detail}</p> : null}
              </>
            )}
          </WeekCard>
        )}
        {/* Phones show Standing and Weekly Add compact, without their links (frame 4, D-216). */}
        <WeekCard className="psl-home-week-card-compact" icon={Trophy} title="Standing">
          <p className="psl-home-week-big">
            {rank ? (
              <>
                {rank} <small className="psl-home-long">{`of ${field}`}</small>
              </>
            ) : (
              "Not ranked yet"
            )}
          </p>
          {record ? (
            <p className="psl-home-week-sub">
              <ShortOnPhones short={score !== record ? score : null}>{record}</ShortOnPhones>
            </p>
          ) : null}
          <Link className="psl-home-week-go" state={linkState} to={`/seasons/${seasonId}`}>
            League table<span aria-hidden="true"> ›</span>
          </Link>
        </WeekCard>
        <WeekCard className="psl-home-week-card-compact" icon={Layers} title="Weekly Add">
          <p className="psl-home-week-big">
            {packs ? <ShortOnPhones short={packs}>{`${packs} left`}</ShortOnPhones> : "Not available"}
          </p>
          <p className="psl-home-week-sub">
            <ShortOnPhones short={packs ? "left" : null}>For this season</ShortOnPhones>
          </p>
          <div className="psl-home-week-weekly-add">{weeklyAddButton}</div>
        </WeekCard>
        <WeekCard
          badge={<UnreadBadge count={unreadBadge} />}
          className="psl-home-week-card-wide"
          icon={Bell}
          title="Notifications"
        >
          {notifications === null ? null : notifications === "error" ? (
            <p className="psl-home-week-sub">Not available</p>
          ) : notifications.length === 0 ? (
            <p className="psl-home-week-sub">No unread notifications.</p>
          ) : (
            <ul className="psl-home-notification-list">
              {notifications.slice(0, 3).map((notification) => (
                <li key={notification.id}>
                  <span className="psl-home-notification-title">{notification.title}</span>
                  {/* Short, as the mockup's "2h" and "Sat"; the full date and time in its title (AID-714). */}
                  {notification.createdAt ? (
                    <time dateTime={notification.createdAt} title={formatLogTime(notification.createdAt)}>
                      {formatRelativeTime(notification.createdAt, appNow())}
                    </time>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {/* Profile opens its Notifications view for this link; plain /profile starts on the dashboard. */}
          <Link className="psl-home-week-go" to="/profile?view=notifications">
            All notifications<span aria-hidden="true"> ›</span>
          </Link>
        </WeekCard>
      </div>
    </section>
  );
}

function MatchCard({
  label,
  match,
  seasonId,
  userId
}: {
  label: string;
  match: ScheduleMatch;
  seasonId: string;
  userId: string;
}) {
  // Shows the card again when the match starts, so Enter the result shows without a reload, as on the match page.
  const [, showAgain] = useReducer((count: number) => count + 1, 0);
  const start = agreedMatchStart(match);
  useTimerAt(start?.getTime() ?? null, showAgain);
  const hasStarted = start !== null && start.getTime() <= appNow();

  // The schedule doesn't say who entered a result; the result the match page reads does (#741 frame 3).
  const isEntered = match.resultSummary?.status === "entered";
  const [readResult, setReadResult] = useState<MatchResult | null>(null);
  useEffect(() => {
    if (!isEntered) {
      return;
    }
    let isCurrent = true;
    void loadMatchResult(seasonId, match.id).then(
      (result) => {
        // An answer for an earlier match, or one that lands after the card moved on, is dropped. No result (the
        // entry was withdrawn since the schedule loaded) keeps the neutral wording, as a failed read does (#740).
        if (isCurrent && (result === null || result.matchId === match.id)) {
          setReadResult(result);
        }
      },
      // The card keeps the schedule's neutral wording.
      () => undefined
    );
    return () => {
      isCurrent = false;
    };
  }, [isEntered, match.id, seasonId]);
  const result = isEntered && readResult?.matchId === match.id ? readResult : null;

  const opponent = match.playerOne?.id === userId ? match.playerTwo : match.playerOne;
  const opponentName = slotPlayerName(opponent);
  const { isDue, status, step } = matchStep(match, result, userId, opponentName, hasStarted);

  return (
    <WeekCard
      className={`psl-home-week-card-wide${isDue ? " psl-home-week-card-hot" : ""}`}
      icon={Flag}
      title="Your match"
    >
      <p className="psl-home-week-big">
        <PlayerAvatar className="psl-home-week-avatar" name={opponentName} src={opponent?.avatarUrl ?? null} />
        <span>{`vs ${opponentName}`}</span>
      </p>
      <p className="psl-home-week-sub">
        {/* Phones show the chip alone (frame 4). */}
        <span className="psl-home-long">
          {label}
          <span aria-hidden="true"> · </span>
        </span>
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

// The match's state and the player's next step, in the match page's words. A result read after the schedule is
// newer than its summary, so an entry settled meanwhile shows as settled.
function matchStep(
  match: ScheduleMatch,
  readResult: MatchResult | null,
  userId: string,
  opponentName: string,
  hasStarted: boolean
): { isDue: boolean; status: string; step: string } {
  const entrantId = readResult ? pendingEntrantId(readResult) : null;
  const result = readResult ? summaryOf(readResult, entrantId) : match.resultSummary;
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
  if (result?.status === "entered") {
    // Only the player who answers the entry has something to do.
    if (entrantId === userId) {
      return { isDue: false, status: `Waiting for ${opponentName}`, step: "Open match" };
    }
    return entrantId
      ? { isDue: true, status: `${opponentName} entered a result`, step: "Confirm or dispute" }
      : { isDue: false, status: "Awaiting confirmation", step: "Open match" };
  }
  const ended = [match.status, result?.status].find((status) => status === "forfeit" || status === "cancelled");
  if (ended) {
    return { isDue: false, status: formatLifecyclePhase(ended), step: "Open match" };
  }
  const agreedTime = formatAgreedMatchTime(match);
  if (!agreedTime) {
    return { isDue: true, status: "Time not set", step: "Agree a time" };
  }
  // The server takes a result only once the agreed start has passed.
  return hasStarted
    ? { isDue: true, status: agreedTime, step: "Enter the result" }
    : { isDue: false, status: agreedTime, step: "Open match" };
}

// Who entered the unanswered entry of a pending result, which the other player confirms or disputes (#498).
function pendingEntrantId(result: MatchResult): string | null {
  return result.status === "pending"
    ? (result.submissions.find((submission) => submission.kind === "entry")?.userId ?? null)
    : null;
}

// A read result in the schedule summary's terms.
function summaryOf(result: MatchResult, entrantId: string | null): ScheduleResultSummary {
  return {
    displayText: "",
    playerOneGameWins: result.playerOneGameWins,
    playerTwoGameWins: result.playerTwoGameWins,
    status:
      result.status === "pending" ? (entrantId ? "entered" : "tbd") : result.status === "disputed" ? "dispute" : result.status,
    winnerUserId: result.winnerUserId
  };
}

function WeekCard({
  badge,
  children,
  className = "",
  icon: Icon,
  title
}: {
  badge?: ReactNode;
  children: ReactNode;
  className?: string;
  icon: LucideIcon;
  title: string;
}) {
  const headingId = useId();
  return (
    <article aria-labelledby={headingId} className={`psl-home-week-card ${className}`.trim()}>
      <div className="psl-home-week-key">
        <Icon aria-hidden="true" size={16} />
        <h3 id={headingId}>{title}</h3>
        {badge}
      </div>
      {children}
    </article>
  );
}

// The full text, and the shorter one phones show in its place (frame 4); screen readers hear the full text everywhere.
function ShortOnPhones({ children, short }: { children: ReactNode; short: ReactNode | null }) {
  return short === null ? (
    children
  ) : (
    <>
      <span className="psl-home-long">{children}</span>
      <span aria-hidden="true" className="psl-home-short">
        {short}
      </span>
    </>
  );
}

// The season's lifecycle phases after the regular season (_lifecycle_state, seasons/shared.py).
const PLAYOFF_PHASES = ["pre_playoffs", "playoffs"];
const ENDED_PHASES = ["archive_ready", "archive_overdue", "archived"];

// A published bracket, or the playoff phases, mean the playoffs. Past the playoff window with no published bracket,
// the season has no match left to show. Only in the regular season (or before it starts) is a regular week current.
function seasonStage(play: SeasonPlay): SeasonStage {
  if (play.bracket !== null || PLAYOFF_PHASES.includes(play.phase)) {
    return "Playoffs";
  }
  return ENDED_PHASES.includes(play.phase) ? "Season over" : "Regular season";
}

function findYourMatch(play: SeasonPlay, stage: SeasonStage, userId: string, week: HomeWeek | null): YourMatch {
  if (stage === "Season over") {
    return { detail: null, kind: "note", label: null, text: "No match to play" };
  }
  if (stage === "Playoffs") {
    if (play.bracket === null) {
      return { detail: null, kind: "note", label: null, text: "Waiting for the playoff bracket" };
    }
    // The viewer's earliest undecided bracket match; none once they are out, or never seeded.
    const next = play.bracket.matches
      .filter((match) => !match.winnerUserId && [match.playerOneUserId, match.playerTwoUserId].includes(userId))
      .sort((first, second) => first.roundNumber - second.roundNumber || first.matchNumber - second.matchNumber)[0];
    if (!next) {
      return { detail: null, kind: "note", label: null, text: "No playoff match" };
    }
    if (!next.matchId || !next.playerOneUserId || !next.playerTwoUserId) {
      return { detail: next.label, kind: "note", label: next.label, text: "Waiting for your opponent" };
    }
    return { kind: "match", label: next.label, match: scheduleMatchOf(next, next.matchId, play.schedule) };
  }

  const match =
    play.schedule && week
      ? play.schedule.matches.find(
          (candidate) =>
            candidate.roundNumber === week.roundNumber &&
            [candidate.playerOne?.id, candidate.playerTwo?.id, candidate.byePlayer?.id].includes(userId)
        )
      : undefined;
  if (!match || !week) {
    return { detail: null, kind: "note", label: null, text: "No match this week" };
  }
  if (match.isBye) {
    return { detail: `No match in Week ${week.roundNumber}`, kind: "note", label: null, text: "Bye this week" };
  }
  return { kind: "match", label: `Week ${week.roundNumber}`, match };
}

// A bracket match as a schedule match, its players named from the season's schedule roster.
function scheduleMatchOf(match: PlayoffMatch, matchId: string, schedule: SeasonSchedule | null): ScheduleMatch {
  const player = (id: string | null): SchedulePlayer | null =>
    id === null
      ? null
      : (schedule?.participants.find((participant) => participant.id === id) ?? {
          avatarUrl: null,
          displayName: null,
          id,
          username: "player"
        });
  return {
    agreedMatchDate: match.agreedMatchDate,
    agreedMatchTimeAt: match.agreedMatchTimeAt,
    agreedMatchTimeSetByUserId: match.agreedMatchTimeSetByUserId,
    byePlayer: null,
    id: matchId,
    isBye: false,
    playerOne: player(match.playerOneUserId),
    playerTwo: player(match.playerTwoUserId),
    resultSummary: match.resultStatus
      ? {
          displayText: "",
          playerOneGameWins: null,
          playerTwoGameWins: null,
          status: match.resultStatus,
          winnerUserId: match.winnerUserId
        }
      : null,
    roundLabel: match.label,
    roundNumber: match.roundNumber,
    roundStartDate: null,
    status: "scheduled"
  };
}

// An answer, or null when the server says it has none (this not-found code).
async function orNotFound<T>(load: Promise<T>, notFoundCode: string): Promise<T | null> {
  try {
    return await load;
  } catch (caught) {
    if (caught instanceof ApiClientError && caught.code === notFoundCode) {
      return null;
    }
    throw caught;
  }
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
